/**
 * The thin pipeline: requirements intake -> decomposition -> sprint planning
 * -> approval. Each step reads and writes plain JSON files in the project
 * folder, so any step can be replaced by another agent or done by hand
 * (the import functions) without the rest noticing.
 */
import fs from 'node:fs';
import { getSettings, providerFor, readProjectFiles, resolveProjectId, type App } from '../app.ts';
import { PlanValidationError, UserError } from '../errors.ts';
import { projectPaths, writeProjectConfig } from '../home.ts';
import { loadPlan } from '../plan/loader.ts';
import { validateRequirementsDoc, validateSprintPlan, validateTaskPlan } from '../plan/validate.ts';
import type { RawSprintPlan, RawTaskPlan, RequirementsDoc } from '../schemas.ts';
import { approveInState, StateStore } from '../state.ts';
import type { ModelRole, ProjectConfig, Stage, ValidationIssue } from '../types.ts';
import { writeFileAtomic, writeJsonAtomic } from '../util/fs.ts';
import { runPlanningAgent, type PlanningAttempt } from './planner.ts';

const ORDER: Stage[] = ['set_up', 'requirements_confirmed', 'decomposed', 'planned', 'approved', 'sprint_running', 'done'];
const rank = (stage: Stage) => ORDER.indexOf(stage);

export interface StepOptions {
  projectId?: string | null;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}

function setStage(app: App, project: ProjectConfig, stage: Stage): ProjectConfig {
  const next = { ...project, stage };
  writeProjectConfig(app.homeDir, next);
  return next;
}

function requireBeforeApproval(project: ProjectConfig, what: string): void {
  if (rank(project.stage) >= rank('approved')) {
    throw new UserError('PLAN_ALREADY_APPROVED', `The plan is already approved, so ${what} can no longer be changed.`);
  }
}

function modelFor(app: App, role: ModelRole): string {
  const settings = getSettings(app);
  return settings.models[settings.codingTool][role];
}

function appendPlanningLog(app: App, projectId: string, entry: { step: string; provider: string; attempts: PlanningAttempt[] }): void {
  const file = `${projectPaths(app.homeDir, projectId).dir}/planning-log.jsonl`;
  const line = JSON.stringify({
    at: app.now().toISOString(),
    step: entry.step,
    provider: entry.provider,
    attempts: entry.attempts.map((a) => ({ attempt: a.attempt, valid: a.issues.length === 0, issues: a.issues })),
  });
  fs.appendFileSync(file, line + '\n');
}

// ------------------------------------------------------------ requirements

export interface IntakeInput {
  /** Free text typed by the user. */
  text?: string;
  /** An uploaded file: its name and content. */
  fileName?: string;
  content?: string;
}

export interface IntakeResult {
  draft: RequirementsDoc;
  /** `structured_file`: the upload already was a valid requirements document. `agent`: a planning model wrote it. */
  source: 'structured_file' | 'agent';
  attempts: number;
  provider: string | null;
}

/**
 * Turns the user's input into a *draft* requirements document. Nothing
 * continues from a draft: the user confirms or edits it first.
 */
export async function intakeRequirements(app: App, input: IntakeInput, options: StepOptions = {}): Promise<IntakeResult> {
  const id = resolveProjectId(app, options.projectId);
  const files = readProjectFiles(app, id);
  requireBeforeApproval(files.project, 'the requirements');
  const paths = projectPaths(app.homeDir, id);
  const raw = (input.content ?? input.text ?? '').trim();
  if (!raw) throw new UserError('EMPTY_REQUIREMENTS', 'Describe what you want to build, or choose a requirements file.');
  if (raw.length > 200_000) throw new UserError('REQUIREMENTS_TOO_LONG', 'The requirements text is too long (more than 200,000 characters).');
  writeFileAtomic(paths.requirementsInput, raw + '\n');

  // A JSON upload is treated as an already structured document and must be valid as it is.
  let asJson: unknown;
  let isJson = false;
  if (input.content !== undefined && (input.fileName?.toLowerCase().endsWith('.json') || raw.startsWith('{'))) {
    try {
      asJson = JSON.parse(raw);
      isJson = true;
    } catch {
      if (input.fileName?.toLowerCase().endsWith('.json')) throw new UserError('INVALID_REQUIREMENTS_FILE', `${input.fileName} is not valid JSON.`);
    }
  }
  if (isJson) {
    const result = validateRequirementsDoc(asJson);
    if (!result.ok) throw new PlanValidationError('The uploaded requirements document', result.issues);
    writeJsonAtomic(paths.requirementsDraft, result.value);
    return { draft: result.value, source: 'structured_file', attempts: 0, provider: null };
  }

  const provider = await providerFor(app, getSettings(app), files.project.repo.host);
  const result = await runPlanningAgent<RequirementsDoc>({
    role: 'requirements',
    payload: { userText: raw, existingRepository: files.overview },
    validate: (parsed) => {
      const v = validateRequirementsDoc(parsed);
      return v.ok ? { ok: true, value: v.value } : v;
    },
    provider,
    model: modelFor(app, 'requirements'),
    repairAttempts: getSettings(app).repairAttempts,
    onProgress: options.onProgress,
    signal: options.signal,
  });
  appendPlanningLog(app, id, { step: 'requirements', provider: result.provider, attempts: result.attempts });
  writeJsonAtomic(paths.requirementsDraft, result.value);
  return { draft: result.value, source: 'agent', attempts: result.attempts.length, provider: result.provider };
}

/** The user confirms (possibly after editing) the requirements. Later plans built on older requirements are discarded. */
export function confirmRequirements(app: App, doc: unknown, options: StepOptions = {}): RequirementsDoc {
  const id = resolveProjectId(app, options.projectId);
  const files = readProjectFiles(app, id);
  requireBeforeApproval(files.project, 'the requirements');
  const result = validateRequirementsDoc(doc);
  if (!result.ok) throw new PlanValidationError('The requirements document', result.issues);
  const paths = projectPaths(app.homeDir, id);
  writeJsonAtomic(paths.requirements, result.value);
  writeJsonAtomic(paths.requirementsDraft, result.value);
  fs.rmSync(paths.taskPlan, { force: true });
  fs.rmSync(paths.sprintPlan, { force: true });
  setStage(app, files.project, 'requirements_confirmed');
  return result.value;
}

// ----------------------------------------------------------- decomposition

function saveTaskPlan(app: App, id: string, project: ProjectConfig, plan: RawTaskPlan): void {
  const paths = projectPaths(app.homeDir, id);
  writeJsonAtomic(paths.taskPlan, plan);
  fs.rmSync(paths.sprintPlan, { force: true });
  setStage(app, project, 'decomposed');
}

export async function decompose(app: App, options: StepOptions = {}): Promise<{ taskPlan: RawTaskPlan; attempts: number; provider: string }> {
  const id = resolveProjectId(app, options.projectId);
  const files = readProjectFiles(app, id);
  requireBeforeApproval(files.project, 'the task plan');
  if (!files.requirements) throw new UserError('REQUIREMENTS_NOT_CONFIRMED', 'Confirm the requirements first.');
  const requirements = files.requirements;
  const provider = await providerFor(app, getSettings(app), files.project.repo.host);
  const result = await runPlanningAgent<RawTaskPlan>({
    role: 'decomposition',
    payload: { requirements, existingRepository: files.overview },
    validate: (parsed) => {
      const v = validateTaskPlan(parsed, { requirements, strict: true });
      return v.ok ? { ok: true, value: v.value } : v;
    },
    provider,
    model: modelFor(app, 'decomposition'),
    repairAttempts: getSettings(app).repairAttempts,
    onProgress: options.onProgress,
    signal: options.signal,
  });
  appendPlanningLog(app, id, { step: 'decomposition', provider: result.provider, attempts: result.attempts });
  saveTaskPlan(app, id, files.project, result.value);
  return { taskPlan: result.value, attempts: result.attempts.length, provider: result.provider };
}

/** Doing the decomposition step by hand: the same validation applies. */
export function importTaskPlan(app: App, raw: unknown, options: StepOptions = {}): RawTaskPlan {
  const id = resolveProjectId(app, options.projectId);
  const files = readProjectFiles(app, id);
  requireBeforeApproval(files.project, 'the task plan');
  if (!files.requirements) throw new UserError('REQUIREMENTS_NOT_CONFIRMED', 'Confirm the requirements first.');
  const v = validateTaskPlan(raw, { requirements: files.requirements, strict: true });
  if (!v.ok) throw new PlanValidationError('The task plan', v.issues);
  saveTaskPlan(app, id, files.project, v.value);
  return v.value;
}

// --------------------------------------------------------- sprint planning

export async function planSprints(app: App, options: StepOptions = {}): Promise<{ sprintPlan: RawSprintPlan; attempts: number; provider: string }> {
  const id = resolveProjectId(app, options.projectId);
  const files = readProjectFiles(app, id);
  requireBeforeApproval(files.project, 'the sprint plan');
  if (!files.taskPlan) throw new UserError('NOT_DECOMPOSED', 'Create the task plan first.');
  const taskPlan = files.taskPlan;
  const provider = await providerFor(app, getSettings(app), files.project.repo.host);
  const result = await runPlanningAgent<RawSprintPlan>({
    role: 'sprintPlanning',
    payload: {
      requirements: files.requirements,
      taskPlan: { tasks: taskPlan.tasks.map(({ acceptanceCriteria: _omit, ...t }) => t) },
    },
    validate: (parsed) => {
      const v = validateSprintPlan(parsed, taskPlan);
      return v.ok ? { ok: true, value: v.value } : v;
    },
    provider,
    model: modelFor(app, 'sprintPlanning'),
    repairAttempts: getSettings(app).repairAttempts,
    onProgress: options.onProgress,
    signal: options.signal,
  });
  appendPlanningLog(app, id, { step: 'sprintPlanning', provider: result.provider, attempts: result.attempts });
  writeJsonAtomic(projectPaths(app.homeDir, id).sprintPlan, result.value);
  setStage(app, files.project, 'planned');
  return { sprintPlan: result.value, attempts: result.attempts.length, provider: result.provider };
}

export function importSprintPlan(app: App, raw: unknown, options: StepOptions = {}): RawSprintPlan {
  const id = resolveProjectId(app, options.projectId);
  const files = readProjectFiles(app, id);
  requireBeforeApproval(files.project, 'the sprint plan');
  if (!files.taskPlan) throw new UserError('NOT_DECOMPOSED', 'Create the task plan first.');
  const v = validateSprintPlan(raw, files.taskPlan);
  if (!v.ok) throw new PlanValidationError('The sprint plan', v.issues);
  writeJsonAtomic(projectPaths(app.homeDir, id).sprintPlan, v.value);
  setStage(app, files.project, 'planned');
  return v.value;
}

// ------------------------------------------------- plan editing and approval

/** Full validation of an edited plan, without saving anything. */
export function checkPlan(taskPlan: unknown, sprintPlan: unknown, requirements: RequirementsDoc | null): ValidationIssue[] {
  const t = validateTaskPlan(taskPlan, { requirements, strict: true });
  if (!t.ok) return t.issues;
  const s = validateSprintPlan(sprintPlan, t.value);
  return s.ok ? [] : s.issues;
}

/** Expert mode: edit the plan before approval. The whole plan is validated again; an invalid edit is rejected and nothing is saved. */
export function savePlanEdits(app: App, taskPlan: unknown, sprintPlan: unknown, options: StepOptions = {}): { taskPlan: RawTaskPlan; sprintPlan: RawSprintPlan } {
  const id = resolveProjectId(app, options.projectId);
  const files = readProjectFiles(app, id);
  requireBeforeApproval(files.project, 'the plan');
  if (!files.taskPlan || !files.sprintPlan) throw new UserError('NO_PLAN', 'There is no complete plan to edit yet.');
  const issues = checkPlan(taskPlan, sprintPlan, files.requirements);
  if (issues.length) throw new PlanValidationError('The edited plan', issues);
  const paths = projectPaths(app.homeDir, id);
  writeJsonAtomic(paths.taskPlan, taskPlan);
  writeJsonAtomic(paths.sprintPlan, sprintPlan);
  return { taskPlan: taskPlan as RawTaskPlan, sprintPlan: sprintPlan as RawSprintPlan };
}

/** The human approval. Freezes the plan; only now can anything be started. */
export function approvePlan(app: App, options: StepOptions = {}): { planHash: string; firstSprint: string } {
  const id = resolveProjectId(app, options.projectId);
  const files = readProjectFiles(app, id);
  if (rank(files.project.stage) >= rank('approved')) throw new UserError('PLAN_ALREADY_APPROVED', 'The plan is already approved.');
  if (!files.taskPlan || !files.sprintPlan) throw new UserError('NO_PLAN', 'There is no complete plan to approve yet.');
  const loaded = loadPlan(files.taskPlan, files.sprintPlan, { requirements: files.requirements, strict: true });
  const store = new StateStore(projectPaths(app.homeDir, id).state, id, { now: app.now });
  store.update((state) =>
    approveInState(
      state,
      loaded.plan.sprints.map((s) => s.id),
      loaded.hash,
      app.now(),
    ),
  );
  setStage(app, files.project, 'approved');
  return { planHash: loaded.hash, firstSprint: loaded.plan.sprints[0]!.id };
}
