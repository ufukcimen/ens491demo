/**
 * Readiness and the graph view model. Pure functions over (plan, state, limits):
 * whether a task may start is decided here by program logic only.
 */
import type {
  BlockReason,
  ExecutionState,
  GraphEdge,
  GraphNode,
  Plan,
  SprintGraph,
  SprintProgress,
  Task,
  TaskStatus,
  TaskView,
} from '../types.ts';
import { fileSetsOverlap } from '../util/glob.ts';
import { getSprint, ownedFiles } from './loader.ts';

export interface ReadinessLimits {
  concurrency: number;
  retryLimit: number;
}

/** Tasks whose changes are not in the base branch yet and whose files must not be touched by others. */
const IN_FLIGHT: TaskStatus[] = ['RUNNING', 'VERIFYING', 'ASSIGNED_TO_DEVELOPER', 'AWAITING_REVIEW'];
/** Tasks that occupy an agent slot. */
const OCCUPYING: TaskStatus[] = ['RUNNING', 'VERIFYING'];

export function computeTaskViews(plan: Plan, state: ExecutionState | null, limits: ReadinessLimits): Map<string, TaskView> {
  const views = new Map<string, TaskView>();
  const stored = (id: string) => state?.tasks[id] ?? null;
  const occupied = plan.tasks.filter((t) => OCCUPYING.includes(stored(t.id)?.status as TaskStatus)).length;
  const inFlight = plan.tasks.filter((t) => IN_FLIGHT.includes(stored(t.id)?.status as TaskStatus));

  const startBlockers = (task: Task): BlockReason[] => {
    const reasons: BlockReason[] = [];
    for (const dep of task.dependencies) {
      const depStatus = stored(dep)?.status;
      // Only a merge that the engine verified counts. A finished agent run does not.
      if (depStatus !== 'MERGED') {
        reasons.push({
          code: 'DEPENDENCY_NOT_MERGED',
          taskId: dep,
          message: `Waiting for ${dep} to be merged${depStatus ? ` (currently ${depStatus})` : ' (not started)'}.`,
        });
      }
    }
    const mine = ownedFiles(task);
    for (const other of inFlight) {
      if (other.id === task.id) continue;
      const theirs = ownedFiles(other);
      if (mine.length === 0 || theirs.length === 0) {
        reasons.push({
          code: 'OWNERSHIP_UNKNOWN',
          taskId: other.id,
          message:
            mine.length === 0
              ? `${task.id} declares no files, so it can only run while nothing else is in progress (${other.id} is).`
              : `${other.id} is in progress and declares no files, so nothing else can run next to it.`,
        });
        continue;
      }
      const overlap = fileSetsOverlap(mine, theirs);
      if (overlap.length) {
        reasons.push({
          code: 'FILE_OVERLAP',
          taskId: other.id,
          message: `Touches the same files as ${other.id}, which is in progress: ${overlap.slice(0, 5).join(', ')}.`,
        });
      }
    }
    if (occupied >= limits.concurrency) {
      reasons.push({ code: 'CAPACITY', message: `The limit of ${limits.concurrency} tasks running at the same time is reached.` });
    }
    return reasons;
  };

  for (const task of plan.tasks) {
    const record = stored(task.id);
    if (record && record.status !== 'FAILED') {
      views.set(task.id, { taskId: task.id, status: record.status, blockReasons: [], canStart: false, canRetry: false });
      continue;
    }
    const sprintActive = state?.approved === true && state.sprints[task.sprintId]?.status === 'active';
    if (record?.status === 'FAILED') {
      const reasons = sprintActive ? startBlockers(task) : [];
      if (record.attempt >= limits.retryLimit + 1) {
        reasons.push({ code: 'RETRY_LIMIT', message: `The retry limit (${limits.retryLimit}) is used up. Raise it in Settings or hand the task to a developer.` });
      }
      views.set(task.id, {
        taskId: task.id,
        status: 'FAILED',
        blockReasons: reasons,
        canStart: false,
        canRetry: sprintActive && reasons.length === 0,
      });
      continue;
    }
    if (!state?.approved) {
      views.set(task.id, {
        taskId: task.id,
        status: 'PENDING',
        blockReasons: [{ code: 'PLAN_NOT_APPROVED', message: 'The plan has not been approved yet.' }],
        canStart: false,
        canRetry: false,
      });
      continue;
    }
    if (!sprintActive) {
      views.set(task.id, {
        taskId: task.id,
        status: 'PENDING',
        blockReasons: [{ code: 'SPRINT_NOT_STARTED', message: `Sprint ${task.sprintId} has not been started yet.` }],
        canStart: false,
        canRetry: false,
      });
      continue;
    }
    const reasons = startBlockers(task);
    views.set(task.id, {
      taskId: task.id,
      status: reasons.length ? 'BLOCKED' : 'READY',
      blockReasons: reasons,
      canStart: reasons.length === 0,
      canRetry: false,
    });
  }
  return views;
}

/** Ready tasks of a sprint in the deterministic start order: wave, then plan order. */
export function readyTasksInOrder(plan: Plan, views: Map<string, TaskView>, sprintId: string): Task[] {
  return plan.tasks
    .filter((t) => t.sprintId === sprintId && views.get(t.id)?.status === 'READY')
    .sort((a, b) => a.wave - b.wave || a.order - b.order);
}

export function sprintProgress(plan: Plan, views: Map<string, TaskView>, sprintId: string): SprintProgress {
  const p: SprintProgress = { total: 0, merged: 0, awaitingReview: 0, running: 0, assignedToDeveloper: 0, failed: 0, ready: 0, blocked: 0 };
  for (const t of plan.tasks) {
    if (t.sprintId !== sprintId) continue;
    p.total++;
    switch (views.get(t.id)?.status) {
      case 'MERGED':
        p.merged++;
        break;
      case 'AWAITING_REVIEW':
        p.awaitingReview++;
        break;
      case 'RUNNING':
      case 'VERIFYING':
        p.running++;
        break;
      case 'ASSIGNED_TO_DEVELOPER':
        p.assignedToDeveloper++;
        break;
      case 'FAILED':
        p.failed++;
        break;
      case 'READY':
        p.ready++;
        break;
      default:
        p.blocked++;
    }
  }
  return p;
}

export function buildSprintGraph(plan: Plan, state: ExecutionState | null, limits: ReadinessLimits, sprintId: string): SprintGraph {
  const sprint = getSprint(plan, sprintId);
  const views = computeTaskViews(plan, state, limits);
  const inSprint = new Set(sprint.taskIds);
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  for (const task of plan.tasks) {
    if (!inSprint.has(task.id)) continue;
    const view = views.get(task.id)!;
    const record = state?.tasks[task.id] ?? null;
    nodes.push({
      id: task.id,
      title: task.title,
      status: view.status,
      wave: task.wave,
      order: task.order,
      blockReasons: view.blockReasons,
      canStart: view.canStart,
      canRetry: view.canRetry,
      assignee: record?.assignee ?? null,
      attempt: record?.attempt ?? 0,
      tool: record?.tool ?? null,
      model: record?.model ?? null,
      branch: record?.branch ?? null,
      prUrl: record?.pr?.url ?? null,
      prNumber: record?.pr?.number ?? null,
      failure: record?.failure ?? null,
      needsAttention: record?.needsAttention ?? null,
      externalDependencies: task.dependencies
        .filter((d) => !inSprint.has(d))
        .map((d) => ({ id: d, status: views.get(d)?.status ?? 'PENDING' })),
    });
    for (const dep of task.dependencies) {
      if (inSprint.has(dep)) edges.push({ from: dep, to: task.id });
    }
  }
  nodes.sort((a, b) => a.wave - b.wave || a.order - b.order);
  return {
    sprintId,
    goal: sprint.goal,
    sprintStatus: state?.sprints[sprintId]?.status ?? 'not_started',
    nodes,
    edges,
    progress: sprintProgress(plan, views, sprintId),
  };
}
