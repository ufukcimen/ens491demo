/**
 * Command-line interface. A thin wrapper: every command calls the same plain
 * functions the local HTTP API calls.
 *
 * Read-only commands (doctor, settings show, graph, status, review, logs,
 * estimate, and anything with --dry-run) never start agents, publish, or
 * change the target repository.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { parseArgs } from 'node:util';
import { createApp, getSettings, githubFor, openEngine, readProjectFiles, runDoctor, updateSettings, type App } from './app.ts';
import { estimateCosts } from './billing.ts';
import { UserError, errorMessage } from './errors.ts';
import { launchProject, stopProjectApp } from './execution/launch.ts';
import { cancelTask, cleanupTask, republishTask, retryTask, runAllReady, startTask, type StartOptions } from './execution/run.ts';
import { getGraph, getReview, getStatus, mergeTask, readTaskLog, sendBack, startSprint, syncSprint } from './execution/sync.ts';
import { listProjectIds, readProjectConfig, setActiveProjectId } from './home.ts';
import { blockReasonText, m } from './messages/index.ts';
import { approveChanges, discardChanges, planChanges, readChangeRound, requestChanges, confirmChangeRequirements } from './pipeline/changes.ts';
import { initProject, previewInit, type InitInput } from './pipeline/project.ts';
import { approvePlan, confirmRequirements, decompose, importSprintPlan, importTaskPlan, intakeRequirements, planSprints } from './pipeline/steps.ts';
import { loadPlan } from './plan/loader.ts';
import { buildSprintGraph, computeTaskViews, readyTasksInOrder } from './plan/readiness.ts';
import { isSecretName, secretPresence, SECRET_NAMES } from './secrets.ts';
import { listSettingKeys, setSettingByPath } from './settings.ts';
import { installPlan, installTool, type InstallableTool } from './tools/install.ts';
import { runLogin, type LoginTool } from './tools/login.ts';
import type { SprintGraph, TaskRecord } from './types.ts';
import { readJson } from './util/fs.ts';
import { redactTokens } from './util/redact.ts';

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
  /** Asks a yes/no or free-text question. */
  ask: (question: string) => Promise<string>;
  /** Asks for a secret without echoing it. */
  askSecret: (question: string) => Promise<string>;
}

const HELP = `AI Delivery Platform - command line

Setup
  doctor                                  Status of Git, Node.js, GitHub access, Codex CLI, Claude Code
  install-tool codex|claude|gh [--yes]    Show the official install command and run it after confirmation
  login claude|codex|gh                   Start the tool's own sign-in flow
  settings show
  settings set <key> <value>              For secrets (${SECRET_NAMES.join(', ')}) give no value: you are asked for it

Project and planning
  init --name <project> --repo <owner/name> [--create --private|--public] [--base main] [--yes] [--dry-run]
  projects | use <project-id>
  requirements --file <file> | --text "<text>" [--yes]     Draft a structured document; asks you to confirm it
  requirements --confirm [--file <edited.json>]            Confirm the current draft (or an edited file)
  decompose [--file <task-plan.json>]                      Ask the Task Decomposition Agent (or import by hand)
  plan-sprints [--file <sprint-plan.json>]                 Ask the Product Manager Agent (or import by hand)
  approve                                                  Approve the plan; nothing can start before this

Execution
  graph --sprint S2 [--plan-dir <dir>]    Tasks, statuses, dependencies, block reasons
  status [--sprint S2]
  start --task T-06 --assignee ai|developer [--runner mock|codex|claude] [--model <name>] [--dry-run]
  run --sprint S2 [--max-parallel 2] [--runner ...] [--model ...] [--dry-run]     All ready tasks with AI
  start-sprint --sprint S2                Start the next sprint (always explicit)
  review --task T-06 [--diff]             Summary, verification, criteria needing a human, diff
  merge --task T-06 [--yes]               Approve and merge (asks for confirmation)
  send-back --task T-06 --note "<text>"
  sync --sprint S2                        Read the real pull request state
  retry --task T-06 [--repair]            --repair: fix whatever is needed, may change files of earlier tasks
  cancel --task T-06 | cancel --task T-06 | cleanup --task T-06 | publish --task T-06
  logs --task T-06 [--which stdout|stderr|events|verification]
  open                                    Start the finished project and print its address (Ctrl+C stops it)
  changes request --text "<what should change>" | --file <file>   After the project is finished: ask for changes
  changes plan | changes approve | changes discard | changes show   Plan the new tasks and sprints, approve them
  estimate

Global options: --home <dir> (default ~/.ai-delivery or $AIDP_HOME), --project <id>, --json
`;

const OPTIONS = {
  home: { type: 'string' },
  project: { type: 'string' },
  json: { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  'dry-run': { type: 'boolean' },
  name: { type: 'string' },
  repo: { type: 'string' },
  create: { type: 'boolean' },
  private: { type: 'boolean' },
  public: { type: 'boolean' },
  base: { type: 'string' },
  file: { type: 'string' },
  text: { type: 'string' },
  confirm: { type: 'boolean' },
  sprint: { type: 'string' },
  'plan-dir': { type: 'string' },
  task: { type: 'string' },
  assignee: { type: 'string' },
  runner: { type: 'string' },
  model: { type: 'string' },
  'max-parallel': { type: 'string' },
  note: { type: 'string' },
  diff: { type: 'boolean' },
  repair: { type: 'boolean' },
  which: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined || value === '') throw new UserError('MISSING_ARGUMENT', `Missing ${what}. Run "aidp help" for usage.`);
  return value;
}

function formatGraph(graph: SprintGraph): string {
  const lines = [`Sprint ${graph.sprintId} (${graph.sprintStatus.replace('_', ' ')}): ${graph.goal}`, `  ${m().sprint.progress(graph.progress)}`, ''];
  for (const n of graph.nodes) {
    const deps = [...graph.edges.filter((e) => e.to === n.id).map((e) => e.from), ...n.externalDependencies.map((d) => `${d.id} (${m().status[d.status]})`)];
    lines.push(
      `  ${n.id}  ${m().status[n.status].padEnd(17)} step ${n.wave + 1}  ${n.title}` +
        (n.assignee ? `  [${n.assignee}${n.tool ? `/${n.tool}` : ''}]` : '') +
        (n.prNumber ? `  PR #${n.prNumber}` : ''),
    );
    if (deps.length) lines.push(`        depends on: ${deps.join(', ')}`);
    if (n.branch) lines.push(`        branch: ${n.branch}${n.prUrl ? `   ${n.prUrl}` : ''}`);
    for (const r of n.blockReasons) lines.push(`        blocked: ${r.message}`);
    if (n.failure) lines.push(`        failed (${n.failure.kind}): ${n.failure.message}`);
    if (n.needsAttention) lines.push(`        attention: ${n.needsAttention}`);
  }
  return lines.join('\n');
}

function describeRecord(r: TaskRecord): string {
  const parts = [`${r.taskId}: ${m().status[r.status]}`];
  if (r.pr) parts.push(`pull request #${r.pr.number} ${r.pr.url}`);
  if (r.failure) parts.push(`${m().failure[r.failure.kind].title} - ${r.failure.message}`);
  if (r.needsAttention) parts.push(`attention: ${r.needsAttention}`);
  return parts.join('\n  ');
}

export async function runCli(argv: string[], io: CliIo, appOverride?: App): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    io.err(`${errorMessage(e)}\n`);
    return 2;
  }
  const { values: opt, positionals } = parsed;
  const command = positionals[0] ?? 'help';
  if (opt.help || command === 'help') {
    io.out(HELP);
    return 0;
  }
  const app = appOverride ?? createApp({ homeDir: opt.home ? path.resolve(opt.home) : undefined });
  const print = (value: unknown, text: () => string) => io.out((opt.json ? JSON.stringify(value, null, 2) : text()) + '\n');
  const yes = async (question: string) => opt.yes === true || /^y(es)?$/i.test((await io.ask(question)).trim());
  const startOptions = (): StartOptions => ({
    runner: opt.runner,
    model: opt.model,
    maxParallel: opt['max-parallel'] ? Number(opt['max-parallel']) : undefined,
    repair: opt.repair === true,
  });
  /** Before a run that is billed per use: show the estimate and the budget, and ask. */
  const confirmApiCost = async (tasks: number): Promise<boolean> => {
    const settings = getSettings(app);
    const host = readProjectFiles(app, opt.project).project.repo.host;
    const runner = host === 'practice' ? 'mock' : (opt.runner ?? settings.codingTool);
    if (runner === 'mock' || settings.billing[runner as 'claude' | 'codex'] !== 'api') return true;
    const e = estimateCosts(app.config, settings, null, tasks);
    return yes(m().cli.confirmApiRun(e.perSprintUsd[0], e.perSprintUsd[1], e.budgetUsdPerTask));
  };

  try {
    switch (command) {
      case 'doctor': {
        const report = await runDoctor(app);
        print(report, () =>
          [
            ...report.tools.map((t) => `${t.displayName.padEnd(14)} ${m().setup.state[t.state].padEnd(14)} ${t.version ?? ''}\n${' '.repeat(15)}${t.detail}`),
            '',
            report.ready ? m().setup.allReady : `${m().setup.notReady}\n${report.problems.map((p) => `  - ${p}`).join('\n')}`,
          ].join('\n'),
        );
        return report.ready ? 0 : 1;
      }

      case 'install-tool': {
        const tool = need(positionals[1], 'the tool name (codex, claude or gh)') as InstallableTool;
        if (!['codex', 'claude', 'gh'].includes(tool)) throw new UserError('UNKNOWN_TOOL', 'Choose one of: codex, claude, gh.');
        const plan = installPlan(tool, { config: app.config, env: app.env });
        if (!plan.command) {
          io.out(`${m().setup.installUnsupported}\n${plan.manualSteps.map((s) => `  - ${s}`).join('\n')}\n`);
          return 1;
        }
        io.out(`${m().setup.commandsChecked(plan.lastChecked)} (${plan.docsUrl})\n`);
        const confirmed = await yes(m().cli.confirmInstall(plan.command));
        const result = await installTool(tool, { config: app.config, env: app.env, confirmed, onOutput: (c) => io.out(c) });
        if (result.status === 'declined') io.out(`${m().cli.declined}\n`);
        if (result.status === 'failed') io.out(`${m().setup.installFailed} ${result.error}\n${m().setup.installManual}\n${result.manualSteps.map((s) => `  - ${s}`).join('\n')}\n`);
        return result.status === 'installed' ? 0 : 1;
      }

      case 'login': {
        const tool = need(positionals[1], 'the tool name (claude, codex or gh)') as LoginTool;
        const result = await runLogin(tool, { config: app.config, env: app.env, onOutput: (c) => io.out(c) });
        io.out(`${result.message}\n`);
        return result.ok ? 0 : 1;
      }

      case 'settings': {
        const sub = positionals[1] ?? 'show';
        if (sub === 'show') {
          const settings = getSettings(app);
          const secrets = await secretPresence(app.secrets);
          print({ settings, secrets, secretStore: app.secrets.kind }, () =>
            [
              ...listSettingKeys(settings).map((k) => `${k} = ${JSON.stringify(k.split('.').reduce<any>((o, key) => o?.[key], settings))}`),
              '',
              ...SECRET_NAMES.map((n) => `${n}: ${secrets[n] ? m().settings.secretStored : m().settings.secretMissing}`),
              m().settings.secretWhere(app.secrets.kind),
            ].join('\n'),
          );
          return 0;
        }
        if (sub !== 'set') throw new UserError('UNKNOWN_COMMAND', 'Use "settings show" or "settings set <key> <value>".');
        const key = need(positionals[2], 'the setting name');
        if (isSecretName(key)) {
          if (positionals[3] !== undefined) throw new UserError('SECRET_ON_COMMAND_LINE', m().cli.secretNoArgument);
          const value = await io.askSecret(m().cli.secretPrompt(m().settings.secretNames[key]));
          await app.secrets.set(key, value);
          io.out(`${m().settings.secretNames[key]}: ${m().settings.secretStored}\n`);
          return 0;
        }
        if (key === 'project.baseBranch' || key === 'project.verificationCommand') {
          const project = readProjectFiles(app, opt.project).project;
          const value = need(positionals[3], 'the value');
          const { saveProjectSettings } = await import('./pipeline/projectSettings.ts');
          saveProjectSettings(app, project.id, key === 'project.baseBranch' ? { baseBranch: value } : { verificationCommand: value === 'null' || value === 'none' ? null : value });
          io.out(`${m().common.saved}\n`);
          return 0;
        }
        const value = need(positionals[3], 'the value');
        updateSettings(app, (s) => setSettingByPath(s, key, value, app.config));
        io.out(`${key} = ${value}\n`);
        return 0;
      }

      case 'projects': {
        const ids = listProjectIds(app.homeDir);
        const projects = ids.map((id) => readProjectConfig(app.homeDir, id));
        print(projects, () => (projects.length ? projects.map((p) => `${p.id.padEnd(24)} ${m().stage[p.stage].padEnd(24)} ${p.repo.owner}/${p.repo.name}`).join('\n') : m().settings.noProject));
        return 0;
      }

      case 'use': {
        setActiveProjectId(app.homeDir, need(positionals[1], 'the project id'));
        io.out(`${m().project.active}: ${positionals[1]}\n`);
        return 0;
      }

      case 'init': {
        const input: InitInput = {
          name: need(opt.name, '--name'),
          repo: need(opt.repo, '--repo owner/name'),
          create: opt.create === true,
          visibility: opt.public ? 'public' : 'private',
          baseBranch: opt.base,
        };
        const preview = await previewInit(app, input);
        io.out(`${preview.steps.map((s) => `  - ${s}`).join('\n')}\n`);
        if (opt['dry-run']) return 0;
        let confirmed = false;
        if (input.create) {
          confirmed = await yes(m().cli.confirmCreateRepo(preview.owner, preview.repoName, preview.visibility));
          if (!confirmed) {
            io.out(`${m().cli.declined}\n`);
            return 1;
          }
        }
        const project = await initProject(app, input, { confirmed });
        print(project, () => `${m().project.created}\n  ${project.repo.url}\n  ${m().project.folder}: ${project.repoPath}`);
        return 0;
      }

      case 'requirements': {
        const showDoc = (doc: { projectSummary: string; requirements: { id: string; text: string; priority: string }[]; assumptions: string[]; preferredStack: string[] | null }) =>
          [
            doc.projectSummary,
            '',
            ...doc.requirements.map((r) => `  ${r.id} [${r.priority}] ${r.text}`),
            '',
            `${m().requirements.assumptions}:`,
            ...(doc.assumptions.length ? doc.assumptions.map((a) => `  - ${a}`) : ['  (none)']),
            `${m().requirements.stack}: ${doc.preferredStack?.join(', ') ?? m().common.none}`,
          ].join('\n');
        if (opt.confirm) {
          const doc = opt.file ? readJson(path.resolve(opt.file)) : readProjectFiles(app, opt.project).requirementsDraft;
          if (!doc) throw new UserError('NO_DRAFT', 'There is no draft to confirm. Run "requirements --text ..." or "requirements --file ..." first.');
          const confirmed = confirmRequirements(app, doc, { projectId: opt.project });
          io.out(`${m().requirements.confirmed} (${confirmed.requirements.length} requirements)\n`);
          return 0;
        }
        if (!opt.file && opt.text === undefined) throw new UserError('MISSING_ARGUMENT', 'Give --file <file> or --text "<text>".');
        const input = opt.file ? { fileName: path.basename(opt.file), content: fs.readFileSync(path.resolve(opt.file), 'utf8') } : { text: opt.text };
        const result = await intakeRequirements(app, input, { projectId: opt.project, onProgress: (p) => io.err(`${p}\n`) });
        print(result, () => showDoc(result.draft));
        if (await yes(`\n${m().requirements.draftTitle} [y/N] `)) {
          confirmRequirements(app, result.draft, { projectId: opt.project });
          io.out(`${m().requirements.confirmed}\n`);
          return 0;
        }
        io.out('The draft was saved but not confirmed. Edit a copy and run: requirements --confirm --file <edited.json>\n');
        return 1;
      }

      case 'decompose': {
        if (opt.file) {
          const plan = importTaskPlan(app, readJson(path.resolve(opt.file)), { projectId: opt.project });
          io.out(`Task plan imported and validated: ${plan.tasks.length} tasks.\n`);
          return 0;
        }
        const result = await decompose(app, { projectId: opt.project, onProgress: (p) => io.err(`${p}\n`) });
        print(result, () =>
          [`Task plan created and validated (${result.attempts} attempt${result.attempts === 1 ? '' : 's'}, ${result.provider}).`, `Verification command: ${result.taskPlan.verificationCommand}`, ...result.taskPlan.tasks.map((t) => `  ${t.id}  ${t.title}${t.dependencies.length ? `  <- ${t.dependencies.join(', ')}` : ''}`)].join('\n'),
        );
        return 0;
      }

      case 'plan-sprints': {
        if (opt.file) {
          const plan = importSprintPlan(app, readJson(path.resolve(opt.file)), { projectId: opt.project });
          io.out(`Sprint plan imported and validated: ${plan.sprints.length} sprints.\n`);
          return 0;
        }
        const result = await planSprints(app, { projectId: opt.project, onProgress: (p) => io.err(`${p}\n`) });
        print(result, () =>
          [`Sprint plan created and validated (${result.attempts} attempt${result.attempts === 1 ? '' : 's'}).`, ...result.sprintPlan.sprints.map((s) => `  ${s.id}: ${s.goal}\n      ${s.waves.map((w) => `[${w.join(', ')}]`).join(' -> ')}`)].join('\n'),
        );
        return 0;
      }

      case 'approve': {
        const result = approvePlan(app, { projectId: opt.project });
        io.out(`${m().plan.approved} Sprint ${result.firstSprint} can start.\n`);
        return 0;
      }

      case 'graph': {
        const sprintId = need(opt.sprint, '--sprint');
        if (opt['plan-dir']) {
          // Preview of plan files without any project or state.
          const dir = path.resolve(opt['plan-dir']);
          const { plan } = loadPlan(readJson(path.join(dir, 'task-plan.json')), readJson(path.join(dir, 'sprint-plan.json')));
          const graph = buildSprintGraph(plan, null, { concurrency: 2, retryLimit: 2 }, sprintId);
          print(graph, () => formatGraph(graph));
          return 0;
        }
        const ctx = await openEngine(app, opt.project);
        const graph = getGraph(ctx, sprintId);
        print(graph, () => formatGraph(graph));
        return 0;
      }

      case 'status': {
        const ctx = await openEngine(app, opt.project);
        const status = getStatus(ctx);
        print(status, () =>
          [
            `${ctx.project.name}: ${m().stage[status.stage]}`,
            ...status.sprints
              .filter((s) => !opt.sprint || s.id === opt.sprint)
              .map((s) => `  ${s.id} (${s.status.replace('_', ' ')}): ${m().sprint.progress(s.progress)}`),
            ...status.attention.map((a) => `  ! ${a.taskId}: ${a.message}`),
          ].join('\n'),
        );
        return 0;
      }

      case 'start-sprint': {
        const ctx = await openEngine(app, opt.project);
        startSprint(ctx, need(opt.sprint, '--sprint'));
        io.out(`Sprint ${opt.sprint} started.\n`);
        return 0;
      }

      case 'start': {
        const taskId = need(opt.task, '--task');
        const assignee = need(opt.assignee, '--assignee ai|developer');
        if (assignee !== 'ai' && assignee !== 'developer') throw new UserError('INVALID_ASSIGNEE', 'The assignee must be "ai" or "developer".');
        const ctx = await openEngine(app, opt.project);
        if (opt['dry-run']) {
          const view = computeTaskViews(ctx.plan, ctx.store.exists() ? ctx.store.read() : null, { concurrency: ctx.settings.concurrency, retryLimit: ctx.settings.retryLimit }).get(taskId);
          if (!view) throw new UserError('UNKNOWN_TASK', `There is no task ${taskId}.`);
          io.out(view.canStart ? `${taskId} would be started with ${assignee}. (dry run: nothing was started)\n` : `${taskId} cannot be started: ${view.blockReasons.map((r) => r.message).join(' ')}\n`);
          return view.canStart ? 0 : 1;
        }
        if (assignee === 'ai' && !(await confirmApiCost(1))) {
          io.out(`${m().cli.declined}\n`);
          return 1;
        }
        const handle = await startTask(ctx, taskId, assignee, startOptions());
        if (assignee === 'developer') {
          io.out(`${taskId}: ${m().status.ASSIGNED_TO_DEVELOPER}\n${m().sprint.panel.developerHowTo(handle.record.branch!, ctx.project.baseBranch)}\n`);
          return 0;
        }
        io.err(`${taskId}: started (attempt ${handle.record.attempt}, ${handle.record.tool}${handle.record.model ? `, ${handle.record.model}` : ''}, billing: ${handle.record.billingMode}). Logs: ${handle.record.logs?.dir}\n`);
        const record = await handle.done;
        print(record, () => describeRecord(record));
        return record.status === 'AWAITING_REVIEW' ? 0 : 1;
      }

      case 'run': {
        const sprintId = need(opt.sprint, '--sprint');
        const ctx = await openEngine(app, opt.project);
        if (opt['dry-run']) {
          const views = computeTaskViews(ctx.plan, ctx.store.exists() ? ctx.store.read() : null, { concurrency: ctx.settings.concurrency, retryLimit: ctx.settings.retryLimit });
          const ready = readyTasksInOrder(ctx.plan, views, sprintId).map((t) => t.id);
          io.out(`${ready.length ? `Would start, in this order: ${ready.join(', ')}` : m().sprint.runAllNone} (dry run: nothing was started)\n`);
          return 0;
        }
        const views = computeTaskViews(ctx.plan, ctx.store.read(), { concurrency: ctx.settings.concurrency, retryLimit: ctx.settings.retryLimit });
        const readyCount = readyTasksInOrder(ctx.plan, views, sprintId).length;
        if (readyCount === 0) {
          io.out(`${m().sprint.runAllNone}\n`);
          return 0;
        }
        if (!(await confirmApiCost(readyCount))) {
          io.out(`${m().cli.declined}\n`);
          return 1;
        }
        const run = await runAllReady(ctx, sprintId, startOptions());
        io.err(`Queued: ${run.queued.join(', ') || 'none'}. Started now: ${run.started.join(', ') || 'none'}.\n`);
        for (const n of run.notStarted) io.err(`Not started: ${n.taskId}: ${n.reason}\n`);
        const records = await run.done;
        print(records, () => records.map(describeRecord).join('\n'));
        return records.length > 0 && records.every((r) => r.status === 'AWAITING_REVIEW') ? 0 : 1;
      }

      case 'retry': {
        const ctx = await openEngine(app, opt.project);
        if (!(await confirmApiCost(1))) {
          io.out(`${m().cli.declined}\n`);
          return 1;
        }
        const handle = await retryTask(ctx, need(opt.task, '--task'), startOptions());
        io.err(`${opt.task}: retry started (attempt ${handle.record.attempt}).\n`);
        const record = await handle.done;
        print(record, () => describeRecord(record));
        return record.status === 'AWAITING_REVIEW' ? 0 : 1;
      }

      case 'cancel': {
        const record = await cancelTask(await openEngine(app, opt.project), need(opt.task, '--task'));
        print(record, () => describeRecord(record));
        return 0;
      }

      case 'cleanup': {
        const result = await cleanupTask(await openEngine(app, opt.project), need(opt.task, '--task'));
        print(result, () => [m().sprint.panel.cleanupDone, ...result.notes].join('\n'));
        return 0;
      }

      case 'publish': {
        const record = await republishTask(await openEngine(app, opt.project), need(opt.task, '--task'));
        print(record, () => describeRecord(record));
        return 0;
      }

      case 'sync': {
        const report = await syncSprint(await openEngine(app, opt.project), need(opt.sprint, '--sprint'));
        print(report, () =>
          [
            report.changes.length ? report.changes.map((c) => `${c.taskId}: ${m().status[c.from]} -> ${m().status[c.to]}  (${c.note})`).join('\n') : m().sprint.syncNothing,
            ...(report.unlocked.length ? [m().sprint.syncUnlocked(report.unlocked)] : []),
            ...(report.localCopy.updated ? [m().sprint.localCopyUpdated] : report.localCopy.skipped ? [m().sprint.localCopySkipped(report.localCopy.skipped)] : []),
            ...report.problems.map((p) => `! ${p.taskId ?? 'sync'}: ${p.message}`),
            ...(report.sprintDone ? [m().sprint.done] : []),
          ].join('\n'),
        );
        return report.problems.length ? 1 : 0;
      }

      case 'review': {
        const review = await getReview(await openEngine(app, opt.project), need(opt.task, '--task'));
        print(review, () =>
          [
            `${review.task.id}: ${review.task.title}  [${m().status[review.status]}]`,
            review.prUrl ? `${m().sprint.panel.pr}: ${review.prUrl}` : '',
            '',
            `${m().review.summary}:`,
            review.summary ?? m().review.summaryMissing,
            '',
            `${m().review.checks}: ${review.verification ? (review.verification.passed ? m().review.checksPassed : m().review.checksFailed) : m().common.notAvailable}`,
            ...(review.verification?.checks ?? []).map((c) => `  ${c.passed ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`),
            '',
            review.criteriaNeedingHuman.length ? `${m().review.humanChecks}:` : m().review.humanChecksNone,
            ...review.criteriaNeedingHuman.map((c) => `  [ ] ${c.text}`),
            '',
            review.canMerge ? 'Ready to merge: aidp merge --task ' + review.task.id : `${m().review.cannotMerge}\n${review.mergeBlockers.map((b) => `  - ${b}`).join('\n')}`,
            ...(opt.diff ? ['', review.diffStat, review.diff] : ['', review.diffStat, '(add --diff to see the full diff)']),
          ]
            .filter((l) => l !== '')
            .join('\n'),
        );
        return 0;
      }

      case 'merge': {
        const taskId = need(opt.task, '--task');
        const ctx = await openEngine(app, opt.project);
        const review = await getReview(ctx, taskId);
        if (!review.canMerge || !review.record?.pr) throw new UserError('MERGE_REFUSED', `${m().review.cannotMerge} ${review.mergeBlockers.join(' ')}`);
        // The confirmation is the human decision; it cannot be configured away.
        const confirmed = await yes(m().cli.confirmMerge(taskId, review.record.pr.number));
        if (!confirmed) {
          io.out(`${m().cli.declined}\n`);
          return 1;
        }
        const record = await mergeTask(ctx, taskId, { confirmed });
        print(record, () => `${m().review.approved} ${describeRecord(record)}`);
        return 0;
      }

      case 'send-back': {
        const record = sendBack(await openEngine(app, opt.project), need(opt.task, '--task'), need(opt.note, '--note'));
        print(record, () => `${m().review.sentBack} ${describeRecord(record)}`);
        return 0;
      }

      case 'logs': {
        const which = (opt.which ?? 'stdout') as 'stdout' | 'stderr' | 'events' | 'verification';
        if (!['stdout', 'stderr', 'events', 'verification'].includes(which)) throw new UserError('INVALID_ARGUMENT', '--which must be stdout, stderr, events or verification.');
        io.out(readTaskLog(await openEngine(app, opt.project), need(opt.task, '--task'), which, 200_000) || `${m().sprint.panel.logEmpty}\n`);
        return 0;
      }

      case 'estimate': {
        const settings = getSettings(app);
        let state = null;
        try {
          const ctx = await openEngine(app, opt.project, { recover: false });
          state = ctx.store.exists() ? ctx.store.read() : null;
        } catch {
          /* no project yet: use typical figures */
        }
        const e = estimateCosts(app.config, settings, state);
        print(e, () =>
          [
            `${app.config.tools.tools[e.tool].displayName}, model ${e.model}, billing: ${e.billingMode}`,
            `${m().setup.apiGuide.perTask}: $${e.perTaskUsd[0]} - $${e.perTaskUsd[1]} (${m().common.estimate})`,
            `${m().setup.apiGuide.perSprint}: $${e.perSprintUsd[0]} - $${e.perSprintUsd[1]} (${m().common.estimate})`,
            e.basis === 'recorded_usage' ? m().setup.apiGuide.basisRecorded(e.recordedTasks, e.lastChecked) : m().setup.apiGuide.basisTypical(e.lastChecked),
            `${m().setup.apiGuide.pricingLink}: ${e.pricingUrl}`,
            m().setup.apiGuide.budget(e.budgetUsdPerTask),
            e.billingMode === 'subscription' ? 'With subscription billing nothing is charged per task; these figures show the API-equivalent.' : '',
          ]
            .filter(Boolean)
            .join('\n'),
        );
        return 0;
      }

      case 'open': {
        // Starts the finished project and keeps it running until Ctrl+C.
        const ctx = await openEngine(app, opt.project);
        const info = await launchProject(ctx);
        io.out(`${m().sprint.openRunning(info.url)}  (${info.command}; Ctrl+C stops it)\n`);
        await new Promise<void>((resolve) => process.once('SIGINT', () => resolve()));
        await stopProjectApp(ctx.project.id);
        return 0;
      }

      case 'changes': {
        // The loop after a project is finished: request -> plan -> approve -> (run, review, merge) -> again.
        const sub = positionals[1] ?? 'show';
        if (sub === 'request') {
          const text = opt.file ? fs.readFileSync(path.resolve(opt.file), 'utf8') : need(opt.text, '--text "<what should change>" or --file <file>');
          const result = await requestChanges(app, { text }, { projectId: opt.project, onProgress: (p) => io.err(`${p}\n`) });
          io.out(`${result.draft.projectSummary}\n\n${result.draft.requirements.map((r) => `  ${r.id} [${r.priority}] ${r.text}`).join('\n')}\n\n${m().requirements.assumptions}:\n${result.draft.assumptions.map((a) => `  - ${a}`).join('\n') || '  (none)'}\n`);
          if (await yes(`\n${m().requirements.draftTitle} [y/N] `)) {
            confirmChangeRequirements(app, result.draft, { projectId: opt.project });
            io.out(`${m().requirements.confirmed}\n`);
            return 0;
          }
          io.out('The draft was saved but not confirmed. Run "changes request" again, or confirm in the app.\n');
          return 1;
        }
        if (sub === 'plan') {
          const result = await planChanges(app, { projectId: opt.project, onProgress: (p) => io.err(`${p}\n`) });
          io.out([...result.taskPlan.tasks.map((t) => `  ${t.id}  ${t.title}${t.dependencies.length ? `  <- ${t.dependencies.join(', ')}` : ''}`), ...result.sprintPlan.sprints.map((s) => `  ${s.id}: ${s.goal}\n      ${s.waves.map((w) => `[${w.join(', ')}]`).join(' -> ')}`)].join('\n') + '\n');
          return 0;
        }
        if (sub === 'approve') {
          const result = approveChanges(app, { projectId: opt.project });
          io.out(`${m().changes.approved} Sprint ${result.firstSprint} can start (${result.newTasks.join(', ')}).\n`);
          return 0;
        }
        if (sub === 'discard') {
          discardChanges(app, { projectId: opt.project });
          io.out(`${m().changes.discarded}\n`);
          return 0;
        }
        const round = readChangeRound(app, opt.project);
        print(round, () => (round ? `Change round ${round.number}: ${round.requirements ? 'requirements confirmed' : round.requirementsDraft ? 'draft requirements' : 'requested'}${round.sprintPlan ? ', plan ready for approval' : ''}\n${round.requestText ?? ''}` : m().changes.none));
        return 0;
      }

      case 'github-check': {
        const settings = getSettings(app);
        const report = await githubFor(app, settings.practiceMode ? 'practice' : 'github').validateAccess();
        print(report, () => (report.ok ? m().setup.githubOk(report.login ?? '') : `${m().setup.githubMissing}\n${report.missing.map((x) => `  - ${x}`).join('\n')}`));
        return report.ok ? 0 : 1;
      }

      default:
        io.err(`Unknown command "${command}".\n\n${HELP}`);
        return 2;
    }
  } catch (e) {
    if (e instanceof UserError) {
      io.err(`${redactTokens(e.message)}\n`);
      return 1;
    }
    io.err(`Unexpected error: ${redactTokens(errorMessage(e))}\n`);
    return 1;
  }
}

function terminalIo(): CliIo {
  const ask = (question: string, hidden: boolean) =>
    new Promise<string>((resolve) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY === true });
      if (hidden && process.stdin.isTTY) {
        // Do not echo what is typed.
        (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
          if (s.includes(question)) process.stdout.write(question);
        };
      }
      rl.question(question, (answer) => {
        rl.close();
        if (hidden) process.stdout.write('\n');
        resolve(answer);
      });
    });
  return {
    out: (t) => void process.stdout.write(t),
    err: (t) => void process.stderr.write(t),
    ask: (q) => ask(q, false),
    askSecret: (q) => ask(q, true),
  };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  runCli(process.argv.slice(2), terminalIo()).then(
    // Output to another program may still be on its way; exit only after it was handed over.
    (code) => process.stdout.write('', () => process.exit(code)),
    (e) => {
      process.stderr.write(`${errorMessage(e)}\n`);
      process.exit(1);
    },
  );
}
