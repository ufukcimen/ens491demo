/**
 * Adapter from planning documents (JSON written by an agent or by hand) to the
 * engine's internal `Plan`. Everything after this point works on `Plan` only.
 */
import { PlanValidationError } from '../errors.ts';
import type { RawSprintPlan, RawTaskPlan, RequirementsDoc } from '../schemas.ts';
import type { Plan, Sprint, Task, ValidationIssue } from '../types.ts';
import { sha256 } from '../util/fs.ts';
import { validateSprintPlan, validateTaskPlan } from './validate.ts';

export interface LoadedPlan {
  plan: Plan;
  warnings: ValidationIssue[];
  hash: string;
}

export function loadPlan(
  rawTaskPlan: unknown,
  rawSprintPlan: unknown,
  options: { requirements?: RequirementsDoc | null; strict?: boolean } = {},
): LoadedPlan {
  const taskResult = validateTaskPlan(rawTaskPlan, options);
  if (!taskResult.ok) throw new PlanValidationError('The task plan', taskResult.issues);
  const sprintResult = validateSprintPlan(rawSprintPlan, taskResult.value);
  if (!sprintResult.ok) throw new PlanValidationError('The sprint plan', sprintResult.issues);
  return {
    plan: toPlan(taskResult.value, sprintResult.value),
    warnings: [...taskResult.warnings, ...sprintResult.warnings],
    hash: planHash(taskResult.value, sprintResult.value),
  };
}

export function planHash(taskPlan: RawTaskPlan, sprintPlan: RawSprintPlan): string {
  return sha256(JSON.stringify([taskPlan, sprintPlan]));
}

function toPlan(taskPlan: RawTaskPlan, sprintPlan: RawSprintPlan): Plan {
  const location = new Map<string, { sprintId: string; wave: number }>();
  const sprints: Sprint[] = sprintPlan.sprints.map((s, order) => {
    s.waves.forEach((wave, waveIndex) => wave.forEach((id) => location.set(id, { sprintId: s.id, wave: waveIndex })));
    return { id: s.id, goal: s.goal, order, taskIds: [...s.taskIds], waves: s.waves.map((w) => [...w]) };
  });
  const tasks: Task[] = taskPlan.tasks.map((t, order) => {
    const loc = location.get(t.id)!;
    return {
      id: t.id,
      title: t.title,
      description: t.description,
      requirementIds: [...t.requirementIds],
      acceptanceCriteria: t.acceptanceCriteria.map((c) => ({ ...c })),
      dependencies: [...t.dependencies],
      filesToCreate: [...t.filesToCreate],
      filesToModify: [...t.filesToModify],
      sprintId: loc.sprintId,
      wave: loc.wave,
      order,
    };
  });
  return {
    verificationCommand: taskPlan.verificationCommand,
    setupCommand: taskPlan.setupCommand,
    startCommand: taskPlan.startCommand ?? null,
    tasks,
    sprints,
  };
}

export function getTask(plan: Plan, taskId: string): Task {
  const task = plan.tasks.find((t) => t.id === taskId);
  if (!task) throw new PlanValidationError('The request', [{ code: 'UNKNOWN_TASK', message: `There is no task ${taskId} in the plan.` }]);
  return task;
}

export function getSprint(plan: Plan, sprintId: string): Sprint {
  const sprint = plan.sprints.find((s) => s.id === sprintId);
  if (!sprint) throw new PlanValidationError('The request', [{ code: 'UNKNOWN_SPRINT', message: `There is no sprint ${sprintId} in the plan.` }]);
  return sprint;
}

export function ownedFiles(task: Task): string[] {
  return [...task.filesToCreate, ...task.filesToModify];
}
