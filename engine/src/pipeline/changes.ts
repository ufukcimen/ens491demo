/**
 * Change rounds: the development loop after a project is finished.
 *
 *   request (plain language) -> new requirements (confirmed by the user)
 *   -> new tasks and sprints -> approval -> the new sprints are appended
 *   -> run, review, merge as before -> finished again -> next request ...
 *
 * A round works on *delta* documents kept in `<project>/changes/current/`.
 * The approved plan is not touched until the round is approved; on approval
 * the deltas are appended (IDs continue) and the plan is frozen again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getSettings, providerFor, readProjectFiles, resolveProjectId, type App } from '../app.ts';
import { PlanValidationError, UserError } from '../errors.ts';
import { projectPaths, writeProjectConfig } from '../home.ts';
import { loadPlan } from '../plan/loader.ts';
import {
  combineRequirements,
  combineSprintPlans,
  combineTaskPlans,
  nextRequirementId,
  nextSprintId,
  nextTaskId,
  validateChangeRequirements,
  validateChangeSprintPlan,
  validateChangeTaskPlan,
} from '../plan/validate.ts';
import type { RawSprintPlan, RawTaskPlan, RequirementsDoc } from '../schemas.ts';
import { StateStore } from '../state.ts';
import type { ModelRole, ValidationIssue } from '../types.ts';
import { ensureDir, readJsonIfExists, removeTree, retryWhileLocked, writeFileAtomic, writeJsonAtomic } from '../util/fs.ts';
import { runPlanningAgent } from './planner.ts';
import { buildOverview } from './project.ts';
import type { StepOptions } from './steps.ts';

export interface ChangeRound {
  /** 1 for the first change round after the original plan, 2 for the next, ... */
  number: number;
  requestText: string | null;
  requirementsDraft: RequirementsDoc | null;
  /** Confirmed by the user. */
  requirements: RequirementsDoc | null;
  taskPlan: RawTaskPlan | null;
  sprintPlan: RawSprintPlan | null;
}

function changePaths(app: App, projectId: string) {
  const root = path.join(projectPaths(app.homeDir, projectId).dir, 'changes');
  const dir = path.join(root, 'current');
  return {
    root,
    dir,
    request: path.join(dir, 'request.txt'),
    requirementsDraft: path.join(dir, 'requirements.draft.json'),
    requirements: path.join(dir, 'requirements.json'),
    taskPlan: path.join(dir, 'task-plan.json'),
    sprintPlan: path.join(dir, 'sprint-plan.json'),
  };
}

export function finishedRounds(app: App, projectId: string): number {
  const { root } = changePaths(app, projectId);
  if (!fs.existsSync(root)) return 0;
  return fs.readdirSync(root).filter((name) => /^round-\d+$/.test(name)).length;
}

/** The change round that is being prepared, or null when there is none. */
export function readChangeRound(app: App, projectId?: string | null): ChangeRound | null {
  const id = resolveProjectId(app, projectId);
  const p = changePaths(app, id);
  if (!fs.existsSync(p.dir)) return null;
  return {
    number: finishedRounds(app, id) + 1,
    requestText: fs.existsSync(p.request) ? fs.readFileSync(p.request, 'utf8') : null,
    requirementsDraft: readJsonIfExists<RequirementsDoc>(p.requirementsDraft),
    requirements: readJsonIfExists<RequirementsDoc>(p.requirements),
    taskPlan: readJsonIfExists<RawTaskPlan>(p.taskPlan),
    sprintPlan: readJsonIfExists<RawSprintPlan>(p.sprintPlan),
  };
}

function modelFor(app: App, role: ModelRole): string {
  const settings = getSettings(app);
  return settings.models[settings.codingTool][role];
}

/** A change round needs a finished project: an approved plan whose sprints are all done. */
function requireFinishedProject(app: App, projectId: string) {
  const files = readProjectFiles(app, projectId);
  if (!files.requirements || !files.taskPlan || !files.sprintPlan || files.project.stage !== 'done') {
    throw new UserError('PROJECT_NOT_FINISHED', 'Changes can be requested when all current sprints are finished. Finish (or sync) the running sprint first.');
  }
  return { project: files.project, requirements: files.requirements, taskPlan: files.taskPlan, sprintPlan: files.sprintPlan };
}

async function repositoryOverview(app: App, repoPath: string) {
  const overview = await buildOverview(repoPath, app);
  return { fileTree: overview.fileTree, readme: overview.readme };
}

/** Step 1: the user describes what should change; a planning model turns it into new, numbered requirements (a draft). */
export async function requestChanges(app: App, input: { text: string }, options: StepOptions = {}): Promise<{ draft: RequirementsDoc; attempts: number; provider: string }> {
  const id = resolveProjectId(app, options.projectId);
  const base = requireFinishedProject(app, id);
  const text = (input.text ?? '').trim();
  if (!text) throw new UserError('EMPTY_REQUIREMENTS', 'Describe what should be changed or added.');
  if (text.length > 100_000) throw new UserError('REQUIREMENTS_TOO_LONG', 'The text is too long (more than 100,000 characters).');
  const p = changePaths(app, id);
  ensureDir(p.dir);
  // A new request starts the round over: anything planned from an older request is dropped.
  for (const file of [p.requirementsDraft, p.requirements, p.taskPlan, p.sprintPlan]) fs.rmSync(file, { force: true });
  writeFileAtomic(p.request, text + '\n');

  const provider = await providerFor(app, getSettings(app), base.project.repo.host);
  const result = await runPlanningAgent<RequirementsDoc>({
    role: 'requirements',
    payload: {
      userText: text,
      existingRepository: await repositoryOverview(app, base.project.repoPath),
      existingSummary: base.requirements.projectSummary,
      existingRequirements: base.requirements.requirements,
      nextRequirementId: nextRequirementId(base.requirements),
    },
    validate: (parsed) => {
      const v = validateChangeRequirements(parsed, base.requirements);
      return v.ok ? { ok: true, value: v.value } : v;
    },
    provider,
    model: modelFor(app, 'requirements'),
    repairAttempts: getSettings(app).repairAttempts,
    onProgress: options.onProgress,
    signal: options.signal,
  });
  writeJsonAtomic(p.requirementsDraft, result.value);
  return { draft: result.value, attempts: result.attempts.length, provider: result.provider };
}

/** Step 2: the user confirms (possibly after editing) the new requirements. */
export function confirmChangeRequirements(app: App, doc: unknown, options: StepOptions = {}): RequirementsDoc {
  const id = resolveProjectId(app, options.projectId);
  const base = requireFinishedProject(app, id);
  const result = validateChangeRequirements(doc, base.requirements);
  if (!result.ok) throw new PlanValidationError('The new requirements', result.issues);
  const p = changePaths(app, id);
  ensureDir(p.dir);
  writeJsonAtomic(p.requirements, result.value);
  writeJsonAtomic(p.requirementsDraft, result.value);
  fs.rmSync(p.taskPlan, { force: true });
  fs.rmSync(p.sprintPlan, { force: true });
  return result.value;
}

/** Step 3: new tasks and new sprints for the confirmed new requirements. */
export async function planChanges(app: App, options: StepOptions = {}): Promise<{ taskPlan: RawTaskPlan; sprintPlan: RawSprintPlan }> {
  const id = resolveProjectId(app, options.projectId);
  const base = requireFinishedProject(app, id);
  const round = readChangeRound(app, id);
  if (!round?.requirements) throw new UserError('REQUIREMENTS_NOT_CONFIRMED', 'Confirm the new requirements first.');
  const newRequirements = round.requirements;
  const p = changePaths(app, id);
  const settings = getSettings(app);
  const provider = await providerFor(app, settings, base.project.repo.host);
  const overview = await repositoryOverview(app, base.project.repoPath);

  options.onProgress?.('Creating tasks…');
  const tasks = await runPlanningAgent<RawTaskPlan>({
    role: 'decomposition',
    payload: {
      requirements: newRequirements,
      existingRepository: overview,
      existingPlan: {
        verificationCommand: base.taskPlan.verificationCommand,
        setupCommand: base.taskPlan.setupCommand,
        startCommand: base.taskPlan.startCommand ?? null,
        finishedTasks: base.taskPlan.tasks.map((t) => ({ id: t.id, title: t.title, filesToCreate: t.filesToCreate, filesToModify: t.filesToModify })),
      },
      nextTaskId: nextTaskId(base.taskPlan),
    },
    validate: (parsed) => {
      const v = validateChangeTaskPlan(parsed, { existing: base.taskPlan, existingRequirements: base.requirements, newRequirements });
      return v.ok ? { ok: true, value: v.value } : v;
    },
    provider,
    model: modelFor(app, 'decomposition'),
    repairAttempts: settings.repairAttempts,
    onProgress: options.onProgress,
    signal: options.signal,
  });
  writeJsonAtomic(p.taskPlan, tasks.value);
  fs.rmSync(p.sprintPlan, { force: true });

  options.onProgress?.('Planning sprints…');
  const combinedTasks = combineTaskPlans(base.taskPlan, tasks.value);
  const sprints = await runPlanningAgent<RawSprintPlan>({
    role: 'sprintPlanning',
    payload: {
      requirements: newRequirements,
      taskPlan: { tasks: tasks.value.tasks.map(({ acceptanceCriteria: _omit, ...t }) => t) },
      existingSprintIds: base.sprintPlan.sprints.map((s) => s.id),
      nextSprintId: nextSprintId(base.sprintPlan),
    },
    validate: (parsed) => {
      const v = validateChangeSprintPlan(parsed, { existing: base.sprintPlan, combinedTasks, newTaskIds: tasks.value.tasks.map((t) => t.id) });
      return v.ok ? { ok: true, value: v.value } : v;
    },
    provider,
    model: modelFor(app, 'sprintPlanning'),
    repairAttempts: settings.repairAttempts,
    onProgress: options.onProgress,
    signal: options.signal,
  });
  writeJsonAtomic(p.sprintPlan, sprints.value);
  return { taskPlan: tasks.value, sprintPlan: sprints.value };
}

/** Full validation of the round's plan as it would be after appending. Returns the problems (empty = valid). */
export function checkChangePlan(app: App, taskPlan: unknown, sprintPlan: unknown, options: StepOptions = {}): ValidationIssue[] {
  const id = resolveProjectId(app, options.projectId);
  const base = requireFinishedProject(app, id);
  const round = readChangeRound(app, id);
  if (!round?.requirements) return [{ code: 'REQUIREMENTS_NOT_CONFIRMED', message: 'Confirm the new requirements first.' }];
  const t = validateChangeTaskPlan(taskPlan, { existing: base.taskPlan, existingRequirements: base.requirements, newRequirements: round.requirements });
  if (!t.ok) return t.issues;
  const s = validateChangeSprintPlan(sprintPlan, { existing: base.sprintPlan, combinedTasks: combineTaskPlans(base.taskPlan, t.value), newTaskIds: t.value.tasks.map((x) => x.id) });
  return s.ok ? [] : s.issues;
}

/** Expert mode: edit the round's plan before approval; fully re-validated, rejected when invalid. */
export function saveChangePlanEdits(app: App, taskPlan: unknown, sprintPlan: unknown, options: StepOptions = {}): void {
  const id = resolveProjectId(app, options.projectId);
  const issues = checkChangePlan(app, taskPlan, sprintPlan, options);
  if (issues.length) throw new PlanValidationError('The edited plan', issues);
  const p = changePaths(app, id);
  writeJsonAtomic(p.taskPlan, taskPlan);
  writeJsonAtomic(p.sprintPlan, sprintPlan);
}

/**
 * Step 4: the human approval of the round. The new requirements, tasks and
 * sprints are appended to the project's documents, the plan is frozen again,
 * and the first new sprint can be started.
 */
export function approveChanges(app: App, options: StepOptions = {}): { round: number; firstSprint: string; newTasks: string[] } {
  const id = resolveProjectId(app, options.projectId);
  const base = requireFinishedProject(app, id);
  const round = readChangeRound(app, id);
  if (!round?.requirements || !round.taskPlan || !round.sprintPlan) throw new UserError('NO_PLAN', 'There is no complete plan for the requested changes yet.');
  const issues = checkChangePlan(app, round.taskPlan, round.sprintPlan, options);
  if (issues.length) throw new PlanValidationError('The plan for the requested changes', issues);

  const requirements = combineRequirements(base.requirements, round.requirements);
  const taskPlan = combineTaskPlans(base.taskPlan, round.taskPlan);
  const sprintPlan = combineSprintPlans(base.sprintPlan, round.sprintPlan);
  const loaded = loadPlan(taskPlan, sprintPlan, { requirements });
  const paths = projectPaths(app.homeDir, id);
  const store = new StateStore(paths.state, id, { now: app.now });
  const before = store.read();
  const open = base.sprintPlan.sprints.filter((s) => before.sprints[s.id]?.status !== 'done');
  if (open.length) throw new UserError('PROJECT_NOT_FINISHED', `Sprint ${open.map((s) => s.id).join(', ')} is not finished yet.`);

  writeJsonAtomic(paths.requirements, requirements);
  writeJsonAtomic(paths.taskPlan, taskPlan);
  writeJsonAtomic(paths.sprintPlan, sprintPlan);
  try {
    store.update((state) => {
      state.planHash = loaded.hash;
      state.approvedAt = app.now().toISOString();
      round.sprintPlan!.sprints.forEach((sprint, index) => {
        state.sprints[sprint.id] = { status: index === 0 ? 'active' : 'not_started', startedAt: index === 0 ? app.now().toISOString() : null, completedAt: null };
      });
    });
  } catch (e) {
    // Keep plan files and state in step: put the previous documents back.
    writeJsonAtomic(paths.requirements, base.requirements);
    writeJsonAtomic(paths.taskPlan, base.taskPlan);
    writeJsonAtomic(paths.sprintPlan, base.sprintPlan);
    throw e;
  }
  writeProjectConfig(app.homeDir, { ...base.project, stage: 'approved' });
  const p = changePaths(app, id);
  retryWhileLocked(() => fs.renameSync(p.dir, path.join(p.root, `round-${round.number}`)));
  return { round: round.number, firstSprint: round.sprintPlan.sprints[0]!.id, newTasks: round.taskPlan.tasks.map((t) => t.id) };
}

/** Drops the round that is being prepared. The approved plan is unaffected. */
export function discardChanges(app: App, options: StepOptions = {}): void {
  const id = resolveProjectId(app, options.projectId);
  removeTree(changePaths(app, id).dir);
}
