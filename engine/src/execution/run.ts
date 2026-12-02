/**
 * Starting and supervising tasks.
 *
 * `startTask` claims the task under the state lock (so it cannot be started
 * twice, not even from two processes) and then runs the pipeline in the
 * background: worktree -> agent -> verification -> summary -> commit, push,
 * pull request. The pipeline never decides success from what the agent says.
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildAgentPrompt } from '../agentPrompt.ts';
import { apiKeySecretName, buildChildEnv } from '../billing.ts';
import { findModel } from '../config.ts';
import { GitError, UserError, errorMessage } from '../errors.ts';
import {
  assertWorktreeOnBranch,
  diffAgainstBase,
  fetchOrigin,
  headSha,
  listTrackedFiles,
  prepareTaskWorktree,
  removeTaskWorktree,
  taskBranchName,
  taskWorktreePath,
} from '../git.ts';
import { getSprint, getTask } from '../plan/loader.ts';
import { computeTaskViews, readyTasksInOrder } from '../plan/readiness.ts';
import type { CodingRunner } from '../runners/index.ts';
import { storedSecretValues } from '../secrets.ts';
import { newTaskRecord } from '../state.ts';
import { buildChangeSummary } from '../summary.ts';
import { detectCodingTool } from '../tools/detect.ts';
import type { Assignee, AttemptSummary, BillingMode, FailureKind, Task, TaskFailure, TaskRecord } from '../types.ts';
import { ensureDir, isProcessAlive } from '../util/fs.ts';
import { createRedactor } from '../util/redact.ts';
import { verifyTask } from '../verify.ts';
import {
  baseRef,
  gitAuth,
  gitContext,
  limitsOf,
  requireApprovedPlan,
  setStage,
  taskLogPaths,
  taskTempDir,
  verificationCommandOf,
  type EngineContext,
} from './context.ts';
import { buildPullRequestBody, publishTask } from './publish.ts';

export interface StartOptions {
  /** Runner id (mock, claude, codex). Defaults to the coding tool from settings. */
  runner?: string;
  model?: string;
  maxParallel?: number;
  /** Options for the runner itself (the simulated agent's behaviour). */
  runnerOptions?: Record<string, unknown>;
  /**
   * Retry only: an explicit "fix it" attempt. The agent gets the failed check output and may also
   * change files that already exist on the base branch (files of earlier tasks). It runs alone.
   */
  repair?: boolean;
}

export interface StartHandle {
  record: TaskRecord;
  /** Resolves with the final record when the pipeline has finished (never rejects). */
  done: Promise<TaskRecord>;
}

interface ActiveRun {
  controller: AbortController;
  done: Promise<TaskRecord>;
}

const active = new Map<string, ActiveRun>();
const keyOf = (ctx: EngineContext, taskId: string) => `${ctx.store.file}::${taskId}`;
const BASE_PORT = 41_001;

export function isActiveHere(ctx: EngineContext, taskId: string): boolean {
  return active.has(keyOf(ctx, taskId));
}

/** Waits for every run of this project that this process started (tests, CLI). */
export async function waitForIdle(ctx: EngineContext): Promise<void> {
  for (;;) {
    const mine = [...active.entries()].filter(([k]) => k.startsWith(`${ctx.store.file}::`)).map(([, v]) => v.done);
    if (mine.length === 0) return;
    await Promise.allSettled(mine);
  }
}

function attemptSummary(r: TaskRecord): AttemptSummary {
  return { attempt: r.attempt, assignee: r.assignee, tool: r.tool, model: r.model, startedAt: r.startedAt, finishedAt: r.finishedAt, outcome: r.status, failure: r.failure };
}

interface Preflight {
  runner: CodingRunner;
  runnerId: string;
  model: string | null;
  billingMode: BillingMode | 'none';
  apiKey: string | null;
}

/** Tool checks before every coding run: installed, logged in (or key present), known model. */
async function preflight(ctx: EngineContext, options: StartOptions): Promise<Preflight> {
  // What a project is (practice or real) is fixed when it is created. The global practice-mode
  // setting only applies to new projects: it can never switch a real GitHub project to the
  // simulated agent. On a real project the simulated agent runs only when asked for by name.
  const runnerId = ctx.project.repo.host === 'practice' ? 'mock' : (options.runner ?? ctx.settings.codingTool);
  const runner = ctx.runners.get(runnerId);
  if (!runner.tool) return { runner, runnerId, model: null, billingMode: 'none', apiKey: null };
  const model = options.model ?? ctx.settings.models[runner.tool].coding;
  if (!findModel(ctx.config, runner.tool, model)) {
    throw new UserError('UNKNOWN_MODEL', `"${model}" is not in the model list for ${runner.displayName} (config/models.json).`);
  }
  const status = await detectCodingTool(runner.tool, { config: ctx.config, env: ctx.env, settings: ctx.settings, secrets: ctx.secrets });
  if (status.state !== 'ready') {
    throw new UserError('TOOL_NOT_READY', `${runner.displayName} is not ready: ${status.detail} Open Setup to fix this.`, status);
  }
  const billingMode = ctx.settings.billing[runner.tool];
  const apiKey = billingMode === 'api' ? await ctx.secrets.get(apiKeySecretName(ctx.config, runner.tool)) : null;
  return { runner, runnerId, model, billingMode, apiKey };
}

interface Claim {
  record: TaskRecord;
  previous: { failure: TaskFailure | null; reviewNote: string | null; failureLog: string | null } | null;
  ownsExisting: boolean;
}

function claimForAi(ctx: EngineContext, task: Task, pre: Preflight, options: StartOptions, retry: boolean): Claim {
  return ctx.store.update((state) => {
    requireApprovedPlan(ctx, state);
    const view = computeTaskViews(ctx.plan, state, limitsOf(ctx, options.maxParallel)).get(task.id)!;
    const existing = state.tasks[task.id];
    if (existing && existing.status !== 'FAILED') {
      throw new UserError('ALREADY_STARTED', `Task ${task.id} is already ${existing.status.toLowerCase().replace(/_/g, ' ')}; it cannot be started again.`);
    }
    if (existing && !retry) throw new UserError('USE_RETRY', `Task ${task.id} failed earlier. Use "retry" to run it again.`);
    if (!existing && retry) throw new UserError('NOT_FAILED', `Task ${task.id} has not failed, so there is nothing to retry.`);
    if (!(existing ? view.canRetry : view.canStart)) {
      throw new UserError('NOT_READY', `Task ${task.id} cannot be started now: ${view.blockReasons.map((r) => r.message).join(' ')}`, view.blockReasons);
    }
    if (options.repair) {
      // A repair may touch files of other tasks, so nothing else may be running next to it.
      const busy = Object.values(state.tasks).filter((t) => t.taskId !== task.id && (t.status === 'RUNNING' || t.status === 'VERIFYING'));
      if (busy.length) throw new UserError('NOT_READY', `A repair may change files of other tasks, so it runs alone. Wait until ${busy.map((t) => t.taskId).join(', ')} ${busy.length === 1 ? 'has' : 'have'} finished.`);
    }
    const previous = existing ? { failure: existing.failure, reviewNote: existing.reviewNote, failureLog: existing.verification?.outputTail || null } : null;
    const record = existing ?? newTaskRecord(task.id, 'RUNNING');
    if (existing) record.history.push(attemptSummary(existing));
    const attempt = record.attempt + 1;
    const usedPorts = new Set(
      Object.values(state.tasks)
        .filter((t) => t.taskId !== task.id && (t.status === 'RUNNING' || t.status === 'VERIFYING'))
        .map((t) => t.port),
    );
    let port = BASE_PORT;
    while (usedPorts.has(port)) port++;
    Object.assign(record, {
      status: 'RUNNING',
      assignee: 'ai',
      attempt,
      tool: pre.runnerId,
      model: pre.model,
      billingMode: pre.billingMode,
      port,
      startedAt: ctx.now().toISOString(),
      finishedAt: null,
      exit: null,
      usage: null,
      verification: null,
      summary: null,
      agentReport: null,
      failure: null,
      reviewNote: null,
      repair: retry && options.repair === true,
      needsAttention: null,
      logs: taskLogPaths(ctx, task.id, attempt),
      owner: { pid: process.pid },
      agentPid: null,
    } satisfies Partial<TaskRecord>);
    state.tasks[task.id] = record;
    return { record: structuredClone(record), previous, ownsExisting: Boolean(existing?.branch) };
  });
}

function assignToDeveloper(ctx: EngineContext, task: Task): TaskRecord {
  return ctx.store.update((state) => {
    requireApprovedPlan(ctx, state);
    const view = computeTaskViews(ctx.plan, state, limitsOf(ctx)).get(task.id)!;
    const existing = state.tasks[task.id];
    if (existing && existing.status !== 'FAILED') {
      throw new UserError('ALREADY_STARTED', `Task ${task.id} is already ${existing.status.toLowerCase().replace(/_/g, ' ')}; it cannot be assigned again.`);
    }
    // A person does not use an agent slot and is not bound by the AI retry limit.
    const blockers = view.blockReasons.filter((r) => r.code !== 'CAPACITY' && r.code !== 'RETRY_LIMIT');
    if (blockers.length) {
      throw new UserError('NOT_READY', `Task ${task.id} cannot be assigned now: ${blockers.map((r) => r.message).join(' ')}`, blockers);
    }
    const record = existing ?? newTaskRecord(task.id, 'ASSIGNED_TO_DEVELOPER');
    if (existing) record.history.push(attemptSummary(existing));
    Object.assign(record, {
      status: 'ASSIGNED_TO_DEVELOPER',
      assignee: 'developer',
      attempt: record.attempt + 1,
      tool: null,
      model: null,
      billingMode: null,
      branch: taskBranchName(task.id),
      port: null,
      startedAt: ctx.now().toISOString(),
      finishedAt: null,
      exit: null,
      usage: null,
      verification: null,
      summary: null,
      agentReport: null,
      failure: null,
      needsAttention: null,
      logs: null,
      owner: null,
      agentPid: null,
    } satisfies Partial<TaskRecord>);
    state.tasks[task.id] = record;
    return structuredClone(record);
  });
}

/**
 * Starts one task. `ai`: runs the coding tool in an isolated worktree.
 * `developer`: no agent starts; the task waits for a pull request from its branch.
 */
export async function startTask(ctx: EngineContext, taskId: string, assignee: Assignee, options: StartOptions = {}): Promise<StartHandle> {
  const task = getTask(ctx.plan, taskId);
  if (assignee === 'developer') {
    const record = assignToDeveloper(ctx, task);
    setStage(ctx, 'sprint_running');
    return { record, done: Promise.resolve(record) };
  }
  return launch(ctx, task, options, false);
}

/** Explicit, bounded retry of a failed task. Continues on the task's existing branch when there is one. */
export async function retryTask(ctx: EngineContext, taskId: string, options: StartOptions = {}): Promise<StartHandle> {
  return launch(ctx, getTask(ctx.plan, taskId), options, true);
}

async function launch(ctx: EngineContext, task: Task, options: StartOptions, retry: boolean): Promise<StartHandle> {
  requireApprovedPlan(ctx, ctx.store.read());
  const pre = await preflight(ctx, options);
  const claim = claimForAi(ctx, task, pre, options, retry);
  const controller = new AbortController();
  const key = keyOf(ctx, task.id);
  const done = pipeline(ctx, task, claim, pre, options, controller)
    .catch((e) => failTask(ctx, task.id, claim.record.attempt, 'unexpected_error', errorMessage(e)) ?? ctx.store.read().tasks[task.id]!)
    // Nobody may be waiting for this promise (the app returns at once), so it must never reject.
    .catch(() => claim.record)
    .finally(() => active.delete(key));
  active.set(key, { controller, done });
  return { record: claim.record, done };
}

/** Starts every ready task of the sprint with AI, in deterministic order, up to the concurrency limit. */
export async function startAllReady(
  ctx: EngineContext,
  sprintId: string,
  options: StartOptions = {},
): Promise<{ started: StartHandle[]; notStarted: { taskId: string; reason: string }[] }> {
  getSprint(ctx.plan, sprintId);
  const started: StartHandle[] = [];
  const notStarted: { taskId: string; reason: string }[] = [];
  const tried = new Set<string>();
  for (;;) {
    const state = ctx.store.read();
    requireApprovedPlan(ctx, state);
    const views = computeTaskViews(ctx.plan, state, limitsOf(ctx, options.maxParallel));
    const next = readyTasksInOrder(ctx.plan, views, sprintId).find((t) => !tried.has(t.id));
    if (!next) break;
    tried.add(next.id);
    try {
      started.push(await startTask(ctx, next.id, 'ai', options));
    } catch (e) {
      notStarted.push({ taskId: next.id, reason: errorMessage(e) });
      if (e instanceof UserError && (e.code === 'TOOL_NOT_READY' || e.code === 'MISSING_API_KEY')) break;
    }
  }
  return { started, notStarted };
}

/**
 * "Run all ready tasks with AI": the tasks that are ready at the moment of
 * the click (including those only waiting for a free slot) are run, filling
 * slots as they free up. Tasks that become ready later (after a merge) are
 * not started; that needs another click. Failed tasks are never re-run.
 */
export async function runAllReady(
  ctx: EngineContext,
  sprintId: string,
  options: StartOptions = {},
): Promise<{ queued: string[]; started: string[]; notStarted: { taskId: string; reason: string }[]; done: Promise<TaskRecord[]> }> {
  getSprint(ctx.plan, sprintId);
  const state = ctx.store.read();
  requireApprovedPlan(ctx, state);
  const limits = limitsOf(ctx, options.maxParallel);
  const views = computeTaskViews(ctx.plan, state, limits);
  const queue = ctx.plan.tasks
    .filter((t) => t.sprintId === sprintId)
    .filter((t) => {
      const v = views.get(t.id)!;
      return v.status === 'READY' || (v.status === 'BLOCKED' && v.blockReasons.every((r) => r.code === 'CAPACITY'));
    })
    .sort((a, b) => a.wave - b.wave || a.order - b.order)
    .map((t) => t.id);

  const started: string[] = [];
  const notStarted: { taskId: string; reason: string }[] = [];
  const handles: StartHandle[] = [];
  const pending = [...queue];

  const fill = async (): Promise<boolean> => {
    let progressed = false;
    for (const id of [...pending]) {
      const view = computeTaskViews(ctx.plan, ctx.store.read(), limits).get(id)!;
      if (view.status !== 'READY') {
        if (view.blockReasons.some((r) => r.code === 'CAPACITY')) break; // slots are full; wait
        pending.splice(pending.indexOf(id), 1);
        if (view.status === 'BLOCKED') notStarted.push({ taskId: id, reason: view.blockReasons.map((r) => r.message).join(' ') });
        continue;
      }
      pending.splice(pending.indexOf(id), 1);
      try {
        handles.push(await startTask(ctx, id, 'ai', options));
        started.push(id);
        progressed = true;
      } catch (e) {
        notStarted.push({ taskId: id, reason: errorMessage(e) });
        if (e instanceof UserError && (e.code === 'TOOL_NOT_READY' || e.code === 'MISSING_API_KEY')) {
          for (const rest of pending.splice(0)) notStarted.push({ taskId: rest, reason: errorMessage(e) });
          break;
        }
      }
    }
    return progressed;
  };

  await fill();
  const done = (async () => {
    const finished: TaskRecord[] = [];
    const seen = new Set<StartHandle>();
    try {
      for (;;) {
        const open = handles.filter((h) => !seen.has(h));
        if (open.length === 0) {
          if (pending.length === 0 || !(await fill())) break;
          continue;
        }
        const first = await Promise.race(open.map((h) => h.done.then(() => h)));
        seen.add(first);
        finished.push(await first.done);
        if (pending.length) await fill();
      }
    } catch (e) {
      // Filling a free slot failed (for example the state file was locked): stop queueing, keep what ran.
      for (const id of pending.splice(0)) notStarted.push({ taskId: id, reason: errorMessage(e) });
    }
    return finished;
  })();
  return { queued: queue, started, notStarted, done };
}

// ------------------------------------------------------------------ pipeline

function patch(ctx: EngineContext, taskId: string, attempt: number, fn: (r: TaskRecord) => void): TaskRecord | null {
  return ctx.store.updateTask(taskId, (r) => {
    // Someone else (a cancel from another process, recovery) may have taken the task over.
    const mine = r.attempt === attempt && r.owner?.pid === process.pid && (r.status === 'RUNNING' || r.status === 'VERIFYING');
    if (!mine) return null;
    fn(r);
    return structuredClone(r);
  });
}

function failTask(ctx: EngineContext, taskId: string, attempt: number, kind: FailureKind, message: string, extra: Partial<TaskRecord> = {}): TaskRecord | null {
  return patch(ctx, taskId, attempt, (r) => {
    Object.assign(r, extra);
    r.status = 'FAILED';
    r.failure = { kind, message, at: ctx.now().toISOString() };
    r.finishedAt = ctx.now().toISOString();
    r.owner = null;
    r.agentPid = null;
  });
}

function commitMessage(task: Task, madeBy: string, command: string): string {
  return `${task.id}: ${task.title}\n\nMade by ${madeBy} through the AI Delivery Platform.\nVerification passed: ${command}`;
}

async function pipeline(ctx: EngineContext, task: Task, claim: Claim, pre: Preflight, options: StartOptions, controller: AbortController): Promise<TaskRecord> {
  const attempt = claim.record.attempt;
  const logs = claim.record.logs!;
  const git = gitContext(ctx);
  const current = () => ctx.store.read().tasks[task.id]!;
  const redact = createRedactor([...(await storedSecretValues(ctx.secrets)), pre.apiKey]);
  const failed = (kind: FailureKind, message: string, extra: Partial<TaskRecord> = {}) => failTask(ctx, task.id, attempt, kind, redact(message), extra) ?? current();

  try {
    setStage(ctx, 'sprint_running');
    ensureDir(logs.dir);

    // 1. Isolated worktree on the task's own branch, from the latest base branch.
    const fetched = await fetchOrigin(ctx.project.repoPath, git, await gitAuth(ctx));
    if (!fetched.ok) fs.appendFileSync(logs.stderr, redact(`[platform] Could not refresh the base branch before starting (${fetched.error}); using the last known state.\n`));
    const wt = await prepareTaskWorktree(
      { repo: ctx.project.repoPath, worktreesRoot: ctx.project.worktreesPath, taskId: task.id, baseBranch: ctx.project.baseBranch, ownsExisting: claim.ownsExisting },
      git,
    );
    if (!patch(ctx, task.id, attempt, (r) => void ((r.branch = wt.branch), (r.worktree = wt.path)))) return current();
    await assertWorktreeOnBranch(wt.path, wt.branch, git);
    if (controller.signal.aborted) return failed('cancelled', 'The run was cancelled before the coding agent started.');

    // 2. Environments: the agent gets no GitHub token and only the provider key the billing mode allows.
    const tmp = taskTempDir(ctx, task.id);
    ensureDir(tmp);
    const extra = { PORT: String(claim.record.port), TMPDIR: tmp, AIDP_TASK_ID: task.id };
    const agentEnv = buildChildEnv({ parentEnv: ctx.env, config: ctx.config, tool: pre.runner.tool, billingMode: pre.billingMode, apiKey: pre.apiKey, extra });
    const checkEnv = buildChildEnv({ parentEnv: ctx.env, config: ctx.config, tool: null, billingMode: 'none', extra });
    const verificationCommand = verificationCommandOf(ctx);

    // 3. Prompt.
    const prompt = buildAgentPrompt({
      task,
      requirements: ctx.requirements,
      verificationCommand,
      setupCommand: ctx.plan.setupCommand,
      branch: wt.branch,
      baseBranch: ctx.project.baseBranch,
      alwaysAllowedFiles: ctx.project.alwaysAllowedFiles,
      port: claim.record.port!,
      previousFailure: claim.previous?.failure ? `${claim.previous.failure.kind}: ${claim.previous.failure.message}` : null,
      reviewNote: claim.previous?.reviewNote ?? null,
      isFoundation: ctx.plan.tasks[0]?.id === task.id,
      repair: claim.record.repair === true,
      failureLog: claim.previous?.failureLog ?? null,
    });
    fs.writeFileSync(path.join(logs.dir, 'prompt.md'), redact(prompt));

    // 4. The coding agent.
    const timeoutMs = Math.round(ctx.settings.timeoutMinutes * 60_000);
    const result = await pre.runner.runTask({
      taskId: task.id,
      task: { title: task.title, filesToCreate: task.filesToCreate, filesToModify: task.filesToModify },
      prompt,
      cwd: wt.path,
      model: pre.model,
      env: agentEnv,
      timeoutMs,
      maxTurns: ctx.settings.maxTurns,
      // A cost budget only means something when usage is billed per use.
      budgetUsd: pre.billingMode === 'api' ? ctx.settings.budgetUsdPerTask : null,
      tokenBudget: ctx.settings.tokenBudgetPerTask,
      allowedCommands: [verificationCommand, ...(ctx.plan.setupCommand ? [ctx.plan.setupCommand] : [])],
      logs: { stdout: logs.stdout, stderr: logs.stderr, events: logs.events },
      signal: controller.signal,
      redact,
      onSpawn: (pid) => void patch(ctx, task.id, attempt, (r) => void (r.agentPid = pid)),
      options: options.runnerOptions,
    });
    const report = result.finalMessage ? redact(result.finalMessage).slice(0, 4000) : null;
    const moved = patch(ctx, task.id, attempt, (r) => {
      r.exit = { code: result.exitCode, signal: result.signal, timedOut: result.timedOut, cancelled: result.cancelled };
      r.usage = result.usage;
      r.agentReport = report;
      r.agentPid = null;
      r.status = 'VERIFYING';
    });
    if (!moved) return current();

    // 5. Verification decides, not the agent.
    const verification = await verifyTask({
      task,
      worktree: wt.path,
      expectedBranch: wt.branch,
      baseRef: baseRef(ctx),
      agent: result,
      verificationCommand,
      setupCommand: ctx.plan.setupCommand,
      alwaysAllowedFiles: ctx.project.alwaysAllowedFiles,
      repairAllowedFiles: claim.record.repair ? await listTrackedFiles(ctx.project.repoPath, git, baseRef(ctx)) : undefined,
      env: checkEnv,
      timeoutMs,
      logPath: logs.verification,
      redact,
      git,
      now: ctx.now,
      signal: controller.signal,
    });
    if (!verification.passed) {
      const why = verification.checks.find((c) => !c.passed)?.detail ?? 'Verification failed.';
      return failed(verification.failureKind ?? 'unexpected_error', why, { verification });
    }

    // 6. Summary for the reviewer (information only).
    const simulated = pre.runner.tool === null;
    const { diff } = await diffAgainstBase(wt.path, baseRef(ctx), git);
    const summary = await buildChangeSummary({
      task,
      changedFiles: verification.changedFiles,
      diff,
      simulated,
      writer: ctx.settings.aiSummaries ? ctx.summaryWriter : null,
      redact,
    });

    // 7. Commit, push, pull request.
    try {
      const body = buildPullRequestBody({ task, requirements: ctx.requirements, verification, summary: summary.text, agentReport: report, madeBy: pre.runner.displayName, simulated, redact });
      const out = await publishTask(ctx, task, { worktree: wt.path, branch: wt.branch, tool: pre.runnerId, commit: null }, body, commitMessage(task, pre.runner.displayName, verificationCommand));
      return (
        patch(ctx, task.id, attempt, (r) => {
          r.verification = { ...verification, verifiedSha: out.commit };
          r.summary = summary.text;
          r.commit = out.commit;
          r.pr = out.pr;
          r.status = 'AWAITING_REVIEW';
          r.finishedAt = ctx.now().toISOString();
          r.owner = null;
        }) ?? current()
      );
    } catch (e) {
      const commit = await headSha(wt.path, git).catch(() => null);
      return failed('publish_failed', errorMessage(e), { verification: { ...verification, verifiedSha: commit }, summary: summary.text, commit });
    }
  } catch (e) {
    const kind: FailureKind = e instanceof GitError && e.code === 'BRANCH_MISMATCH' ? 'branch_mismatch' : 'unexpected_error';
    return failed(kind, errorMessage(e));
  }
}

// ------------------------------------------------------- explicit controls

/** Publishes again after a publishing failure, without re-running the agent. */
export async function republishTask(ctx: EngineContext, taskId: string): Promise<TaskRecord> {
  const task = getTask(ctx.plan, taskId);
  const record = ctx.store.read().tasks[taskId];
  if (!record || record.status !== 'FAILED' || record.failure?.kind !== 'publish_failed' || !record.verification?.passed) {
    throw new UserError('NOT_PUBLISHABLE', `Task ${taskId} has no verified, unpublished work. Only a task whose publishing failed can be published again.`);
  }
  const redact = createRedactor(await storedSecretValues(ctx.secrets));
  const runner = ctx.runners.get(record.tool ?? 'mock');
  const body = buildPullRequestBody({
    task,
    requirements: ctx.requirements,
    verification: record.verification,
    summary: record.summary ?? '',
    agentReport: record.agentReport,
    madeBy: runner.displayName,
    simulated: runner.tool === null,
    redact,
  });
  try {
    const out = await publishTask(ctx, task, record, body, commitMessage(task, runner.displayName, verificationCommandOf(ctx)));
    return ctx.store.updateTask(taskId, (r) => {
      if (r.status !== 'FAILED' || r.attempt !== record.attempt) throw new UserError('STATE_CHANGED', `Task ${taskId} changed while it was being published.`);
      r.commit = out.commit;
      r.pr = out.pr;
      r.verification = { ...r.verification!, verifiedSha: out.commit };
      r.status = 'AWAITING_REVIEW';
      r.failure = null;
      r.finishedAt = ctx.now().toISOString();
      return structuredClone(r);
    });
  } catch (e) {
    if (e instanceof UserError && e.code === 'STATE_CHANGED') throw e;
    ctx.store.updateTask(taskId, (r) => {
      if (r.status === 'FAILED' && r.failure?.kind === 'publish_failed') r.failure = { kind: 'publish_failed', message: redact(errorMessage(e)), at: ctx.now().toISOString() };
    });
    throw e;
  }
}

export async function cancelTask(ctx: EngineContext, taskId: string): Promise<TaskRecord> {
  getTask(ctx.plan, taskId);
  const record = ctx.store.read().tasks[taskId];
  if (!record) throw new UserError('NOT_RUNNING', `Task ${taskId} has not been started.`);
  const at = ctx.now().toISOString();
  if (record.status === 'ASSIGNED_TO_DEVELOPER') {
    return ctx.store.updateTask(taskId, (r) => {
      if (r.status !== 'ASSIGNED_TO_DEVELOPER') return structuredClone(r);
      r.status = 'FAILED';
      r.failure = { kind: 'cancelled', message: 'The assignment to a developer was cancelled.', at };
      r.finishedAt = at;
      return structuredClone(r);
    });
  }
  if (record.status !== 'RUNNING' && record.status !== 'VERIFYING') {
    throw new UserError('NOT_RUNNING', `Task ${taskId} is not running (it is ${record.status.toLowerCase().replace(/_/g, ' ')}).`);
  }
  const run = active.get(keyOf(ctx, taskId));
  if (run) {
    run.controller.abort();
    return run.done;
  }
  // The run belongs to another process (or to one that is gone): stop the agent and record the cancellation.
  if (record.agentPid && isProcessAlive(record.agentPid)) {
    try {
      process.kill(process.platform === 'win32' ? record.agentPid : -record.agentPid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
  return ctx.store.updateTask(taskId, (r) => {
    if (r.attempt === record.attempt && (r.status === 'RUNNING' || r.status === 'VERIFYING')) {
      r.status = 'FAILED';
      r.failure = { kind: 'cancelled', message: 'The run was cancelled.', at };
      r.finishedAt = at;
      r.owner = null;
      r.agentPid = null;
    }
    return structuredClone(r);
  });
}

/** Explicit cleanup of a failed or merged task's worktree. Failed worktrees are otherwise kept for inspection. */
export async function cleanupTask(ctx: EngineContext, taskId: string): Promise<{ record: TaskRecord; notes: string[] }> {
  getTask(ctx.plan, taskId);
  const record = ctx.store.read().tasks[taskId];
  if (!record) throw new UserError('NOTHING_TO_CLEAN', `Task ${taskId} has not been started; there is nothing to clean up.`);
  if (record.status !== 'FAILED' && record.status !== 'MERGED') {
    throw new UserError('CLEANUP_NOT_ALLOWED', `Task ${taskId} is ${record.status.toLowerCase().replace(/_/g, ' ')}. Only failed or merged tasks can be cleaned up.`);
  }
  const worktree = record.worktree ?? taskWorktreePath(ctx.project.worktreesPath, taskId);
  const branch = record.branch ?? taskBranchName(taskId);
  const result = await removeTaskWorktree(ctx.project.repoPath, worktree, branch, gitContext(ctx));
  fs.rmSync(taskTempDir(ctx, taskId), { recursive: true, force: true });
  const updated = ctx.store.updateTask(taskId, (r) => {
    r.worktree = null;
    if (result.branchDeleted) r.branch = null;
    return structuredClone(r);
  });
  return { record: updated, notes: result.notes };
}
