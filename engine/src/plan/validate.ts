/**
 * Rule checks for task plans and sprint plans.
 *
 * Validation only ever *reports*. Nothing in here repairs, reorders or drops
 * anything: an invalid plan is rejected with a list of issues.
 */
import {
  parseWithSchema,
  RequirementsDocSchema,
  SprintPlanSchema,
  TaskPlanSchema,
  type RawSprintPlan,
  type RawTaskPlan,
  type RequirementsDoc,
} from '../schemas.ts';
import type { ValidationIssue } from '../types.ts';
import { commandProblem } from '../util/command.ts';
import { fileSetsOverlap } from '../util/glob.ts';
import { unsafeRelativePathReason } from '../util/paths.ts';
import { findCycle, transitiveDependencies } from './graph.ts';

export type Validated<T> = { ok: true; value: T; warnings: ValidationIssue[] } | { ok: false; issues: ValidationIssue[] };

export interface TaskPlanRuleOptions {
  /** When given, requirement coverage and requirement references are checked. */
  requirements?: RequirementsDoc | null;
  /**
   * Planner output must declare file ownership and a foundation task (errors).
   * A hand-written plan may omit ownership; the engine is then conservative at run time (warning).
   */
  strict?: boolean;
  /**
   * Set for plans that contain later change rounds: their tasks build on a project that
   * already exists, so they do not have to depend on the first (foundation) task.
   */
  skipFoundationRule?: boolean;
}

export function validateRequirementsDoc(raw: unknown): Validated<RequirementsDoc> {
  const parsed = parseWithSchema(RequirementsDocSchema, raw);
  if (!parsed.ok) return parsed;
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  for (const r of parsed.value.requirements) {
    if (seen.has(r.id)) issues.push({ code: 'DUPLICATE_REQUIREMENT_ID', message: `Requirement ID ${r.id} is used more than once.` });
    seen.add(r.id);
  }
  if (issues.length) return { ok: false, issues };
  return { ok: true, value: parsed.value, warnings: [] };
}

export function validateTaskPlan(raw: unknown, options: TaskPlanRuleOptions = {}): Validated<RawTaskPlan> {
  const parsed = parseWithSchema(TaskPlanSchema, raw);
  if (!parsed.ok) return parsed;
  const plan = parsed.value;
  const issues: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const strict = options.strict ?? false;

  for (const [label, command] of [
    ['verificationCommand', plan.verificationCommand],
    ['setupCommand', plan.setupCommand],
    ['startCommand', plan.startCommand ?? null],
  ] as const) {
    if (command === null) continue;
    const problem = commandProblem(command);
    if (problem) issues.push({ code: 'INVALID_COMMAND', path: label, message: `${label} "${command}" cannot be used: ${problem}.` });
  }

  const ids = new Set<string>();
  for (const t of plan.tasks) {
    if (ids.has(t.id)) issues.push({ code: 'DUPLICATE_TASK_ID', message: `Task ID ${t.id} is used more than once.` });
    ids.add(t.id);
  }

  for (const t of plan.tasks) {
    const seenDeps = new Set<string>();
    for (const dep of t.dependencies) {
      if (dep === t.id) issues.push({ code: 'SELF_DEPENDENCY', message: `Task ${t.id} depends on itself.` });
      else if (!ids.has(dep)) issues.push({ code: 'MISSING_DEPENDENCY', message: `Task ${t.id} depends on ${dep}, which does not exist.` });
      if (seenDeps.has(dep)) issues.push({ code: 'DUPLICATE_DEPENDENCY', message: `Task ${t.id} lists dependency ${dep} more than once.` });
      seenDeps.add(dep);
    }
    for (const [kind, files] of [
      ['filesToCreate', t.filesToCreate],
      ['filesToModify', t.filesToModify],
    ] as const) {
      for (const f of files) {
        const reason = unsafeRelativePathReason(f);
        if (reason) issues.push({ code: 'UNSAFE_PATH', message: `Task ${t.id} ${kind} entry "${f}" is not allowed: ${reason}.` });
      }
    }
    if (t.filesToCreate.length === 0 && t.filesToModify.length === 0) {
      const issue = {
        code: 'MISSING_FILE_OWNERSHIP',
        message: `Task ${t.id} declares no files to create or modify.`,
      };
      if (strict) issues.push(issue);
      else warnings.push({ ...issue, message: issue.message + ' It will only be allowed to run alone.' });
    }
  }

  const cycle = findCycle(plan.tasks);
  if (cycle) issues.push({ code: 'DEPENDENCY_CYCLE', message: `Dependencies form a cycle: ${cycle.join(' -> ')}.` });

  if (options.requirements) {
    const reqIds = new Set(options.requirements.requirements.map((r) => r.id));
    const covered = new Set<string>();
    for (const t of plan.tasks) {
      for (const r of t.requirementIds) {
        if (!reqIds.has(r)) issues.push({ code: 'UNKNOWN_REQUIREMENT', message: `Task ${t.id} refers to requirement ${r}, which does not exist.` });
        covered.add(r);
      }
    }
    for (const r of reqIds) {
      if (!covered.has(r)) issues.push({ code: 'UNCOVERED_REQUIREMENT', message: `Requirement ${r} is not covered by any task.` });
    }
  }

  // Foundation rule (a planning rule, checked on planner output and at approval): the first task
  // has no dependencies and every other task builds on it, so the verification command exists
  // before any later task is checked with it.
  if (strict && !options.skipFoundationRule && !cycle && plan.tasks.length > 0) {
    const first = plan.tasks[0]!;
    const foundationIssues: ValidationIssue[] = [];
    if (first.dependencies.length > 0) {
      foundationIssues.push({
        code: 'FOUNDATION_FIRST',
        message: `The first task (${first.id}) must set up the project foundation and therefore must not have dependencies.`,
      });
    }
    const closure = transitiveDependencies(plan.tasks);
    for (const t of plan.tasks.slice(1)) {
      if (!closure.get(t.id)?.has(first.id)) {
        foundationIssues.push({
          code: 'FOUNDATION_FIRST',
          message: `Task ${t.id} does not depend (directly or indirectly) on the foundation task ${first.id}, so it could be verified before the verification command exists.`,
        });
      }
    }
    issues.push(...foundationIssues);
  }

  if (issues.length) return { ok: false, issues };
  return { ok: true, value: plan, warnings };
}

export function validateSprintPlan(raw: unknown, taskPlan: RawTaskPlan): Validated<RawSprintPlan> {
  const parsed = parseWithSchema(SprintPlanSchema, raw);
  if (!parsed.ok) return parsed;
  const plan = parsed.value;
  const issues: ValidationIssue[] = [];
  const taskById = new Map(taskPlan.tasks.map((t) => [t.id, t]));

  const sprintIds = new Set<string>();
  const sprintOf = new Map<string, number>();
  const waveOf = new Map<string, number>();

  plan.sprints.forEach((sprint, sprintIndex) => {
    if (sprintIds.has(sprint.id)) issues.push({ code: 'DUPLICATE_SPRINT_ID', message: `Sprint ID ${sprint.id} is used more than once.` });
    sprintIds.add(sprint.id);

    const inSprint = new Set<string>();
    for (const id of sprint.taskIds) {
      if (!taskById.has(id)) {
        issues.push({ code: 'UNKNOWN_TASK_IN_SPRINT', message: `Sprint ${sprint.id} lists task ${id}, which does not exist in the task plan.` });
        continue;
      }
      if (inSprint.has(id)) issues.push({ code: 'DUPLICATE_TASK_IN_SPRINT', message: `Sprint ${sprint.id} lists task ${id} more than once.` });
      inSprint.add(id);
      if (sprintOf.has(id) && sprintOf.get(id) !== sprintIndex) {
        issues.push({ code: 'TASK_IN_MULTIPLE_SPRINTS', message: `Task ${id} is assigned to more than one sprint.` });
      } else {
        sprintOf.set(id, sprintIndex);
      }
    }

    const inWaves = new Set<string>();
    sprint.waves.forEach((wave, waveIndex) => {
      for (const id of wave) {
        if (!inSprint.has(id)) {
          issues.push({ code: 'WAVE_MISMATCH', message: `Sprint ${sprint.id} wave ${waveIndex + 1} contains ${id}, which is not one of the sprint's tasks.` });
          continue;
        }
        if (inWaves.has(id)) issues.push({ code: 'WAVE_MISMATCH', message: `Task ${id} appears in more than one wave of sprint ${sprint.id}.` });
        inWaves.add(id);
        if (sprintOf.get(id) === sprintIndex) waveOf.set(id, waveIndex);
      }
    });
    for (const id of inSprint) {
      if (!inWaves.has(id)) issues.push({ code: 'WAVE_MISMATCH', message: `Task ${id} is in sprint ${sprint.id} but in none of its waves.` });
    }
  });

  for (const t of taskPlan.tasks) {
    if (!sprintOf.has(t.id)) issues.push({ code: 'TASK_NOT_IN_SPRINT', message: `Task ${t.id} is not assigned to any sprint.` });
  }

  // A task never comes before its dependencies.
  for (const t of taskPlan.tasks) {
    const ts = sprintOf.get(t.id);
    const tw = waveOf.get(t.id);
    if (ts === undefined) continue;
    for (const dep of t.dependencies) {
      const ds = sprintOf.get(dep);
      const dw = waveOf.get(dep);
      if (ds === undefined) continue;
      if (ds > ts) {
        issues.push({
          code: 'DEPENDENCY_ORDER',
          message: `Task ${t.id} (sprint ${plan.sprints[ts]!.id}) comes before its dependency ${dep} (sprint ${plan.sprints[ds]!.id}).`,
        });
      } else if (ds === ts && tw !== undefined && dw !== undefined) {
        if (dw === tw) {
          issues.push({
            code: 'WAVE_DEPENDENCY',
            message: `Tasks ${t.id} and ${dep} are in the same wave of sprint ${plan.sprints[ts]!.id}, but ${t.id} depends on ${dep}.`,
          });
        } else if (dw > tw) {
          issues.push({
            code: 'DEPENDENCY_ORDER',
            message: `Task ${t.id} is in an earlier wave than its dependency ${dep} in sprint ${plan.sprints[ts]!.id}.`,
          });
        }
      }
    }
  }

  // Tasks that may run together must not touch the same files.
  for (const sprint of plan.sprints) {
    sprint.waves.forEach((wave, waveIndex) => {
      for (let i = 0; i < wave.length; i++) {
        for (let j = i + 1; j < wave.length; j++) {
          const a = taskById.get(wave[i]!);
          const b = taskById.get(wave[j]!);
          if (!a || !b) continue;
          const overlap = fileSetsOverlap([...a.filesToCreate, ...a.filesToModify], [...b.filesToCreate, ...b.filesToModify]);
          if (overlap.length) {
            issues.push({
              code: 'WAVE_FILE_OVERLAP',
              message: `Tasks ${a.id} and ${b.id} are in the same wave (sprint ${sprint.id}, wave ${waveIndex + 1}) but both touch: ${overlap.join(', ')}.`,
            });
          }
        }
      }
    });
  }

  if (issues.length) return { ok: false, issues };
  return { ok: true, value: plan, warnings: [] };
}

// ------------------------------------------------------------ change rounds
//
// After a project is finished, the user can ask for changes. A change round produces *delta*
// documents (new requirements, new tasks, new sprints) that are validated against, and later
// appended to, the existing ones. IDs continue; nothing that exists is renumbered or rewritten.

export function combineRequirements(existing: RequirementsDoc, delta: RequirementsDoc): RequirementsDoc {
  return {
    ...existing,
    requirements: [...existing.requirements, ...delta.requirements],
    assumptions: [...existing.assumptions, ...delta.assumptions.filter((a) => !existing.assumptions.includes(a))],
    preferredStack: existing.preferredStack ?? delta.preferredStack,
  };
}

export function combineTaskPlans(existing: RawTaskPlan, delta: RawTaskPlan): RawTaskPlan {
  const combined: RawTaskPlan = { ...existing, tasks: [...existing.tasks, ...delta.tasks] };
  if ((existing.startCommand ?? null) === null && delta.startCommand) combined.startCommand = delta.startCommand;
  return combined;
}

export function combineSprintPlans(existing: RawSprintPlan, delta: RawSprintPlan): RawSprintPlan {
  return { ...existing, sprints: [...existing.sprints, ...delta.sprints] };
}

const numberOf = (id: string) => Number(id.replace(/\D/g, '')) || 0;
export const nextRequirementId = (doc: RequirementsDoc) => `R-${Math.max(0, ...doc.requirements.map((r) => numberOf(r.id))) + 1}`;
export const nextTaskId = (plan: RawTaskPlan) => `T-${String(Math.max(0, ...plan.tasks.map((t) => numberOf(t.id))) + 1).padStart(2, '0')}`;
export const nextSprintId = (plan: RawSprintPlan) => `S${Math.max(0, ...plan.sprints.map((s) => numberOf(s.id))) + 1}`;

export function validateChangeRequirements(raw: unknown, existing: RequirementsDoc): Validated<RequirementsDoc> {
  const result = validateRequirementsDoc(raw);
  if (!result.ok) return result;
  const taken = new Set(existing.requirements.map((r) => r.id));
  const issues: ValidationIssue[] = result.value.requirements
    .filter((r) => taken.has(r.id))
    .map((r) => ({ code: 'REQUIREMENT_ID_TAKEN', message: `Requirement ID ${r.id} already exists. New requirements are numbered from ${nextRequirementId(existing)}.` }));
  return issues.length ? { ok: false, issues } : result;
}

export function validateChangeTaskPlan(
  raw: unknown,
  context: { existing: RawTaskPlan; existingRequirements: RequirementsDoc; newRequirements: RequirementsDoc },
): Validated<RawTaskPlan> {
  const parsed = parseWithSchema(TaskPlanSchema, raw);
  if (!parsed.ok) return parsed;
  const delta = parsed.value;
  const { existing } = context;
  const issues: ValidationIssue[] = [];
  if (delta.verificationCommand !== existing.verificationCommand) {
    issues.push({ code: 'COMMAND_CHANGED', message: `The verification command must stay "${existing.verificationCommand}" (got "${delta.verificationCommand}").` });
  }
  if ((delta.setupCommand ?? null) !== (existing.setupCommand ?? null)) {
    issues.push({ code: 'COMMAND_CHANGED', message: `The setup command must stay ${existing.setupCommand ? `"${existing.setupCommand}"` : 'null'}.` });
  }
  if (existing.startCommand && delta.startCommand && delta.startCommand !== existing.startCommand) {
    issues.push({ code: 'COMMAND_CHANGED', message: `The start command must stay "${existing.startCommand}".` });
  }
  const taken = new Set(existing.tasks.map((t) => t.id));
  for (const t of delta.tasks) {
    if (taken.has(t.id)) issues.push({ code: 'TASK_ID_TAKEN', message: `Task ID ${t.id} already exists. New tasks are numbered from ${nextTaskId(existing)}.` });
  }
  if (issues.length) return { ok: false, issues };
  // Everything else (dependencies, cycles, coverage of the new requirements, ownership, paths) is
  // checked on the plan as it will be after the round is appended.
  const combined = validateTaskPlan(combineTaskPlans(existing, delta), {
    requirements: combineRequirements(context.existingRequirements, context.newRequirements),
    strict: true,
    skipFoundationRule: true,
  });
  if (!combined.ok) return { ok: false, issues: combined.issues.map((i) => ({ ...i, path: undefined })) };
  return { ok: true, value: delta, warnings: combined.warnings };
}

export function validateChangeSprintPlan(raw: unknown, context: { existing: RawSprintPlan; combinedTasks: RawTaskPlan; newTaskIds: string[] }): Validated<RawSprintPlan> {
  const parsed = parseWithSchema(SprintPlanSchema, raw);
  if (!parsed.ok) return parsed;
  const delta = parsed.value;
  const issues: ValidationIssue[] = [];
  const taken = new Set(context.existing.sprints.map((s) => s.id));
  const fresh = new Set(context.newTaskIds);
  for (const sprint of delta.sprints) {
    if (taken.has(sprint.id)) issues.push({ code: 'SPRINT_ID_TAKEN', message: `Sprint ID ${sprint.id} already exists. New sprints are numbered from ${nextSprintId(context.existing)}.` });
    for (const id of sprint.taskIds) {
      if (!fresh.has(id) && context.combinedTasks.tasks.some((t) => t.id === id)) {
        issues.push({ code: 'TASK_ALREADY_PLANNED', message: `Sprint ${sprint.id} contains ${id}, which belongs to an earlier, finished round.` });
      }
    }
  }
  if (issues.length) return { ok: false, issues };
  const combined = validateSprintPlan(combineSprintPlans(context.existing, delta), context.combinedTasks);
  if (!combined.ok) return { ok: false, issues: combined.issues };
  return { ok: true, value: delta, warnings: [] };
}
