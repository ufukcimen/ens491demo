/**
 * Sync, review and merge.
 *
 * Sync reads the real pull request state from the host and the real Git
 * state from the repository. A task becomes MERGED only when the host says
 * the pull request is merged AND the merge commit is found in the base
 * branch after a fetch. Merging happens only on an explicit human action.
 */
import fs from 'node:fs';
import { buildChildEnv } from '../billing.ts';
import { GitHubError, UserError, errorMessage } from '../errors.ts';
import { addDetachedWorktree, diffAgainstBase, fastForwardLocalCopy, fetchOrigin, isAncestor, removeDetachedWorktree, revParse, taskBranchName, taskWorktreePath } from '../git.ts';
import type { ChecksState, PullRequest } from '../github/types.ts';
import { getSprint, getTask } from '../plan/loader.ts';
import { buildSprintGraph, computeTaskViews, sprintProgress } from '../plan/readiness.ts';
import { storedSecretValues } from '../secrets.ts';
import { factualSummary } from '../summary.ts';
import type { CriterionReview, ExecutionState, SprintGraph, SprintProgress, Stage, Task, TaskRecord, TaskStatus, VerificationResult } from '../types.ts';
import { ensureDir, tailFile } from '../util/fs.ts';
import { createRedactor } from '../util/redact.ts';
import { tempDirEnv } from '../util/windows.ts';
import { verifyTask } from '../verify.ts';
import { baseRef, gitAuth, gitContext, limitsOf, repoRef, requireApprovedPlan, setStage, taskLogPaths, taskTempDir, verificationCommandOf, type EngineContext } from './context.ts';
import { toPrRef } from './publish.ts';

export function getGraph(ctx: EngineContext, sprintId: string): SprintGraph {
  const state = ctx.store.exists() ? ctx.store.read() : null;
  return buildSprintGraph(ctx.plan, state, limitsOf(ctx), sprintId);
}

export interface ProjectStatus {
  projectId: string;
  stage: Stage;
  approved: boolean;
  sprints: { id: string; goal: string; status: 'not_started' | 'active' | 'done'; progress: SprintProgress; canStart: boolean }[];
  attention: { taskId: string; message: string }[];
  tasks: { id: string; title: string; sprintId: string; status: TaskStatus; assignee: string | null; prUrl: string | null }[];
}

export function getStatus(ctx: EngineContext): ProjectStatus {
  const state = ctx.store.exists() ? ctx.store.read() : null;
  const views = computeTaskViews(ctx.plan, state, limitsOf(ctx));
  let previousDone = true;
  const sprints = ctx.plan.sprints.map((s) => {
    const status = state?.sprints[s.id]?.status ?? 'not_started';
    const entry = {
      id: s.id,
      goal: s.goal,
      status,
      progress: sprintProgress(ctx.plan, views, s.id),
      canStart: Boolean(state?.approved) && status === 'not_started' && previousDone,
    };
    previousDone = status === 'done';
    return entry;
  });
  return {
    projectId: ctx.project.id,
    stage: ctx.project.stage,
    approved: Boolean(state?.approved),
    sprints,
    attention: Object.values(state?.tasks ?? {})
      .filter((t) => t.needsAttention)
      .map((t) => ({ taskId: t.taskId, message: t.needsAttention! })),
    tasks: ctx.plan.tasks.map((t) => ({
      id: t.id,
      title: t.title,
      sprintId: t.sprintId,
      status: views.get(t.id)!.status,
      assignee: state?.tasks[t.id]?.assignee ?? null,
      prUrl: state?.tasks[t.id]?.pr?.url ?? null,
    })),
  };
}

/** Starting a sprint is always an explicit action; a sprint can start only after the ones before it are done. */
export function startSprint(ctx: EngineContext, sprintId: string): ExecutionState {
  const sprint = getSprint(ctx.plan, sprintId);
  return ctx.store.update((state) => {
    requireApprovedPlan(ctx, state);
    const current = state.sprints[sprintId]?.status ?? 'not_started';
    if (current !== 'not_started') throw new UserError('SPRINT_ALREADY_STARTED', `Sprint ${sprintId} is already ${current === 'active' ? 'running' : 'finished'}.`);
    const unfinished = ctx.plan.sprints.filter((s) => s.order < sprint.order && state.sprints[s.id]?.status !== 'done');
    if (unfinished.length) {
      throw new UserError('PREVIOUS_SPRINT_OPEN', `Sprint ${sprintId} can start only after ${unfinished.map((s) => s.id).join(', ')} ${unfinished.length === 1 ? 'is' : 'are'} finished.`);
    }
    state.sprints[sprintId] = { status: 'active', startedAt: ctx.now().toISOString(), completedAt: null };
    return structuredClone(state);
  });
}

// ---------------------------------------------------------------------- sync

export interface SyncReport {
  sprintId: string;
  checked: string[];
  changes: { taskId: string; from: TaskStatus; to: TaskStatus; note: string }[];
  problems: { taskId: string | null; message: string }[];
  unlocked: string[];
  sprintDone: boolean;
  /** Whether the project folder was brought up to date with the base branch, or why it was left alone. */
  localCopy: { updated: boolean; skipped: string | null };
}

/**
 * Is the merged pull request really in the base branch (after a fetch)?
 * Checked in the local repository, not taken from the host's word: either the
 * merge commit the host names, or - when the host names none - the pull
 * request's head commit must be contained in the base branch.
 */
async function mergedIntoBase(ctx: EngineContext, pr: PullRequest): Promise<boolean> {
  const git = gitContext(ctx);
  for (const sha of [pr.mergeCommitSha, pr.headSha]) {
    if (!sha || !(await revParse(ctx.project.repoPath, sha, git))) continue;
    if (await isAncestor(ctx.project.repoPath, sha, baseRef(ctx), git)) return true;
  }
  return false;
}

/** Checks out a developer's pull request head in a throw-away worktree and runs the same verification as for AI tasks. */
async function verifyDeveloperPullRequest(ctx: EngineContext, task: Task, record: TaskRecord, pr: PullRequest): Promise<VerificationResult> {
  const git = gitContext(ctx);
  const reviewPath = `${taskWorktreePath(ctx.project.worktreesPath, task.id)}-review`;
  const logs = taskLogPaths(ctx, task.id, record.attempt);
  ensureDir(logs.dir);
  const redact = createRedactor(await storedSecretValues(ctx.secrets));
  try {
    await addDetachedWorktree(ctx.project.repoPath, reviewPath, pr.headSha, git);
  } catch (e) {
    throw new UserError('REVIEW_CHECKOUT_FAILED', `Could not check out pull request #${pr.number} for verification: ${errorMessage(e)}`);
  }
  try {
    const tmp = taskTempDir(ctx, task.id);
    ensureDir(tmp);
    const port = 42_001 + task.order;
    const result = await verifyTask({
      task,
      worktree: reviewPath,
      expectedBranch: null,
      baseRef: baseRef(ctx),
      agent: null,
      verificationCommand: verificationCommandOf(ctx),
      setupCommand: ctx.plan.setupCommand,
      alwaysAllowedFiles: ctx.project.alwaysAllowedFiles,
      env: buildChildEnv({ parentEnv: ctx.env, config: ctx.config, tool: null, billingMode: 'none', extra: { PORT: String(port), ...tempDirEnv(tmp), AIDP_TASK_ID: task.id } }),
      timeoutMs: Math.round(ctx.settings.timeoutMinutes * 60_000),
      logPath: logs.verification,
      redact,
      git,
      now: ctx.now,
    });
    return { ...result, verifiedSha: pr.headSha };
  } finally {
    await removeDetachedWorktree(ctx.project.repoPath, reviewPath, git);
  }
}

export async function syncSprint(ctx: EngineContext, sprintId: string): Promise<SyncReport> {
  const sprint = getSprint(ctx.plan, sprintId);
  requireApprovedPlan(ctx, ctx.store.read());
  const report: SyncReport = { sprintId, checked: [], changes: [], problems: [], unlocked: [], sprintDone: false, localCopy: { updated: false, skipped: null } };
  const before = computeTaskViews(ctx.plan, ctx.store.read(), limitsOf(ctx));
  const git = gitContext(ctx);

  const fetched = await fetchOrigin(ctx.project.repoPath, git, await gitAuth(ctx).catch(() => ({ token: null, helperDir: ctx.homeDir })));
  if (!fetched.ok) report.problems.push({ taskId: null, message: `Could not fetch from the repository host: ${fetched.error}. Merges cannot be confirmed until this works.` });
  // Keep the project folder current with what has been merged (fast-forward of a clean base checkout only).
  const refreshLocalCopy = async () => {
    if (!fetched.ok) return;
    const result = await fastForwardLocalCopy(ctx.project.repoPath, ctx.project.baseBranch, git).catch((e) => ({ updated: false, skipped: errorMessage(e) }));
    report.localCopy = { updated: report.localCopy.updated || result.updated, skipped: result.skipped };
  };
  await refreshLocalCopy();

  for (const taskId of sprint.taskIds) {
    const task = getTask(ctx.plan, taskId);
    const record = ctx.store.read().tasks[taskId];
    if (!record) continue;
    const tracked = record.status === 'AWAITING_REVIEW' || record.status === 'ASSIGNED_TO_DEVELOPER' || (record.status === 'FAILED' && record.pr !== null);
    if (!tracked) continue;
    report.checked.push(taskId);
    const from = record.status;
    const change = (to: TaskStatus, note: string) => report.changes.push({ taskId, from, to, note });
    try {
      // Never invent a pull request: either the recorded number, or the one GitHub lists for the task's branch.
      const branch = record.branch ?? taskBranchName(taskId);
      let pr = record.pr ? await ctx.github.getPullRequest(repoRef(ctx), record.pr.number) : await ctx.github.findPullRequestByBranch(repoRef(ctx), branch);
      if (!pr && record.assignee === 'developer' && ctx.github.openPullRequestForPushedBranch) {
        pr = await ctx.github.openPullRequestForPushedBranch(repoRef(ctx), branch, ctx.project.baseBranch);
      }
      if (!pr) continue;
      const at = ctx.now().toISOString();

      if (pr.merged) {
        if (await mergedIntoBase(ctx, pr)) {
          ctx.store.updateTask(taskId, (r) => {
            r.status = 'MERGED';
            r.pr = toPrRef(pr);
            r.failure = null;
            r.needsAttention = null;
            r.finishedAt = r.finishedAt ?? at;
          });
          change('MERGED', `Pull request #${pr.number} is merged into ${ctx.project.baseBranch}.`);
        } else {
          const message = `The host reports pull request #${pr.number} as merged, but the merge is not visible in ${ctx.project.baseBranch} yet. Sync again; dependent tasks stay locked until it is confirmed.`;
          ctx.store.updateTask(taskId, (r) => {
            r.pr = toPrRef(pr);
            r.needsAttention = message;
          });
          report.problems.push({ taskId, message });
        }
        continue;
      }

      if (pr.state === 'closed') {
        if (record.status !== 'FAILED') {
          ctx.store.updateTask(taskId, (r) => {
            r.status = 'FAILED';
            r.pr = toPrRef(pr);
            r.failure = { kind: 'pr_closed', message: `Pull request #${pr.number} was closed without being merged.`, at };
            r.finishedAt = at;
          });
          change('FAILED', `Pull request #${pr.number} was closed without being merged.`);
        }
        continue;
      }

      // The pull request is open.
      if (record.assignee === 'developer' && record.status !== 'FAILED') {
        const alreadyVerified = record.verification?.verifiedSha === pr.headSha;
        const verification = alreadyVerified ? record.verification! : await verifyDeveloperPullRequest(ctx, task, record, pr);
        const to: TaskStatus = verification.passed ? 'AWAITING_REVIEW' : 'ASSIGNED_TO_DEVELOPER';
        ctx.store.updateTask(taskId, (r) => {
          r.pr = toPrRef(pr);
          r.branch = pr.headRef || r.branch;
          r.commit = pr.headSha;
          r.verification = verification;
          r.summary = r.summary ?? factualSummary(task, verification.changedFiles, false);
          r.logs = r.logs ?? taskLogPaths(ctx, taskId, r.attempt);
          r.status = to;
          r.needsAttention = verification.passed ? null : `Pull request #${pr.number} was found, but it does not pass the checks yet: ${verification.checks.find((c) => !c.passed)?.detail ?? ''}`;
        });
        if (to !== from) change(to, verification.passed ? `Pull request #${pr.number} found and verified.` : `Pull request #${pr.number} no longer passes the checks.`);
        continue;
      }

      ctx.store.updateTask(taskId, (r) => {
        r.pr = toPrRef(pr);
        if (r.status === 'AWAITING_REVIEW' && r.commit && pr.headSha && pr.headSha !== r.commit) {
          r.needsAttention = `Pull request #${pr.number} has new commits that the app has not verified. It cannot be merged from the app until it is verified again (send it back and retry, or merge on GitHub).`;
        }
      });
    } catch (e) {
      report.problems.push({ taskId, message: errorMessage(e) });
    }
  }

  // Sprint and project completion are derived from verified merges only.
  const after = ctx.store.update((state) => {
    const allMerged = sprint.taskIds.every((id) => state.tasks[id]?.status === 'MERGED');
    if (allMerged && state.sprints[sprintId]?.status === 'active') {
      state.sprints[sprintId] = { ...state.sprints[sprintId]!, status: 'done', completedAt: ctx.now().toISOString() };
    }
    return structuredClone(state);
  });
  report.sprintDone = after.sprints[sprintId]?.status === 'done';
  if (ctx.plan.sprints.every((s) => after.sprints[s.id]?.status === 'done')) setStage(ctx, 'done');

  const views = computeTaskViews(ctx.plan, after, limitsOf(ctx));
  for (const t of ctx.plan.tasks) {
    if (before.get(t.id)?.status !== 'READY' && views.get(t.id)?.status === 'READY') report.unlocked.push(t.id);
  }
  return report;
}

// -------------------------------------------------------------------- review

export interface ReviewData {
  task: Task;
  status: TaskStatus;
  record: TaskRecord | null;
  summary: string | null;
  verification: VerificationResult | null;
  criteriaNeedingHuman: CriterionReview[];
  failureExplanation: string | null;
  diff: string;
  diffStat: string;
  diffTruncated: boolean;
  prUrl: string | null;
  canMerge: boolean;
  mergeBlockers: string[];
}

function mergeBlockers(record: TaskRecord | null): string[] {
  if (!record) return ['The task has not been started.'];
  const out: string[] = [];
  if (record.status !== 'AWAITING_REVIEW') out.push(`The task is not waiting for review (it is ${record.status.toLowerCase().replace(/_/g, ' ')}).`);
  if (!record.verification?.passed) out.push('The automated checks have not passed.');
  if (!record.pr) out.push('There is no pull request.');
  return out;
}

export async function getReview(ctx: EngineContext, taskId: string): Promise<ReviewData> {
  const task = getTask(ctx.plan, taskId);
  const state = ctx.store.exists() ? ctx.store.read() : null;
  const record = state?.tasks[taskId] ?? null;
  const status = computeTaskViews(ctx.plan, state, limitsOf(ctx)).get(taskId)!.status;
  let diff = '';
  let diffStat = '';
  let diffTruncated = false;
  const git = gitContext(ctx);
  try {
    if (record?.worktree && fs.existsSync(record.worktree)) {
      ({ diff, stat: diffStat, truncated: diffTruncated } = await diffAgainstBase(record.worktree, baseRef(ctx), git));
    } else {
      const head = record?.pr?.headSha ?? record?.commit;
      if (head && (await revParse(ctx.project.repoPath, head, git))) {
        // For merged work, compare with the commit it was merged onto so the diff still shows the task's change.
        const base = record?.pr?.mergeCommitSha && (await revParse(ctx.project.repoPath, `${record.pr.mergeCommitSha}^1`, git)) ? `${record.pr.mergeCommitSha}^1` : baseRef(ctx);
        ({ diff, stat: diffStat, truncated: diffTruncated } = await diffAgainstBase(ctx.project.repoPath, base, git, head));
      }
    }
  } catch (e) {
    diff = `The diff could not be produced: ${errorMessage(e)}`;
  }
  const redact = createRedactor(await storedSecretValues(ctx.secrets));
  const blockers = mergeBlockers(record);
  return {
    task,
    status,
    record,
    summary: record?.summary ?? null,
    verification: record?.verification ?? null,
    criteriaNeedingHuman: record?.verification?.criteria.filter((c) => c.status === 'needs_human_review') ?? [],
    failureExplanation: record?.failure?.message ?? null,
    diff: redact(diff),
    diffStat,
    diffTruncated,
    prUrl: record?.pr?.url ?? null,
    canMerge: blockers.length === 0,
    mergeBlockers: blockers,
  };
}

/**
 * "Approve and merge". Only ever called from an explicit human action
 * (`confirmed` must be true); there is no code path that merges on its own.
 * Conflicts are reported, never resolved.
 */
export async function mergeTask(ctx: EngineContext, taskId: string, options: { confirmed: boolean }): Promise<TaskRecord> {
  const task = getTask(ctx.plan, taskId);
  if (options.confirmed !== true) throw new UserError('MERGE_NOT_CONFIRMED', 'Merging needs an explicit confirmation from a person.');
  const record = ctx.store.read().tasks[taskId] ?? null;
  const blockers = mergeBlockers(record);
  if (blockers.length || !record?.pr) throw new UserError('MERGE_REFUSED', `Task ${taskId} cannot be merged: ${blockers.join(' ')}`);

  const pr = await ctx.github.getPullRequest(repoRef(ctx), record.pr.number);
  if (!pr.merged) {
    if (pr.state !== 'open') throw new UserError('MERGE_REFUSED', `Pull request #${pr.number} is closed. Sync the sprint to update the task.`);
    const verifiedSha = record.verification?.verifiedSha ?? record.commit;
    if (!verifiedSha || pr.headSha !== verifiedSha) {
      throw new UserError('MERGE_REFUSED', `Pull request #${pr.number} changed after it was verified (verified ${verifiedSha?.slice(0, 8) ?? 'nothing'}, now ${pr.headSha.slice(0, 8)}). It must be verified again before it can be merged here.`);
    }
    const checks: ChecksState = await ctx.github.getChecks(repoRef(ctx), pr.headSha);
    if (checks === 'failing') throw new UserError('MERGE_REFUSED', `Checks on pull request #${pr.number} are failing on the repository host. Nothing was merged.`);
    if (checks === 'pending') throw new UserError('MERGE_REFUSED', `Checks on pull request #${pr.number} are still running on the repository host. Try again when they have finished.`);
    try {
      if (pr.mergeable === false) {
        throw new GitHubError('merge_conflict', `Pull request #${pr.number} conflicts with ${pr.baseRef} and cannot be merged automatically. Nothing was merged.`);
      }
      await ctx.github.mergePullRequest(repoRef(ctx), pr.number, pr.headSha);
    } catch (e) {
      if (e instanceof GitHubError && (e.kind === 'merge_conflict' || e.kind === 'not_mergeable' || e.kind === 'head_changed')) {
        const message = `${e.message} Resolve it on the task's branch (send the task back and retry, or hand it to a developer).`;
        ctx.store.updateTask(taskId, (r) => void (r.needsAttention = message));
        throw new UserError(e.kind === 'merge_conflict' ? 'MERGE_CONFLICT' : 'MERGE_REFUSED', message);
      }
      throw e;
    }
  }
  // Confirm through the same path as sync: the task is MERGED only once the merge is in the base branch.
  const report = await syncSprint(ctx, task.sprintId);
  const after = ctx.store.read().tasks[taskId]!;
  if (after.status !== 'MERGED') {
    const why = report.problems.find((p) => p.taskId === taskId || p.taskId === null)?.message ?? 'The merge could not be confirmed yet.';
    throw new UserError('MERGE_UNCONFIRMED', `The merge was requested, but it is not confirmed: ${why}`);
  }
  return after;
}

/** "Send back": the reviewer rejects the work with a note; the task becomes FAILED so it can be retried or handed over. */
export function sendBack(ctx: EngineContext, taskId: string, note: string): TaskRecord {
  getTask(ctx.plan, taskId);
  const text = note.trim();
  if (!text) throw new UserError('NOTE_REQUIRED', 'Write a short note that says what should be fixed.');
  return ctx.store.updateTask(taskId, (r) => {
    if (r.status !== 'AWAITING_REVIEW') throw new UserError('NOT_IN_REVIEW', `Task ${taskId} is not waiting for review.`);
    const at = ctx.now().toISOString();
    r.status = 'FAILED';
    r.reviewNote = text.slice(0, 4000);
    r.failure = { kind: 'sent_back', message: `Sent back by the reviewer: ${text.slice(0, 500)}`, at };
    r.finishedAt = at;
    return structuredClone(r);
  });
}

export function readTaskLog(ctx: EngineContext, taskId: string, which: 'stdout' | 'stderr' | 'events' | 'verification', maxBytes = 24_000): string {
  getTask(ctx.plan, taskId);
  const record = ctx.store.exists() ? ctx.store.read().tasks[taskId] : null;
  if (!record?.logs) return '';
  return tailFile(record.logs[which], maxBytes);
}
