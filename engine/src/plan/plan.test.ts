import { describe, expect, it } from 'vitest';
import { PlanValidationError } from '../errors.ts';
import { emptyState, newTaskRecord } from '../state.ts';
import { exampleRequirements, exampleSprintPlan, exampleTaskPlan, smallSprintPlan, smallTaskPlan, task } from '../testing/fixtures.ts';
import type { ExecutionState, StoredStatus } from '../types.ts';
import { findCycle, topologicalOrder, transitiveDependencies } from './graph.ts';
import { loadPlan } from './loader.ts';
import { buildSprintGraph, computeTaskViews, readyTasksInOrder } from './readiness.ts';
import { validateSprintPlan, validateTaskPlan } from './validate.ts';

const limits = { concurrency: 2, retryLimit: 2 };

function codes(fn: () => unknown): string[] {
  try {
    fn();
  } catch (e) {
    if (e instanceof PlanValidationError) return e.issues.map((i) => i.code);
    throw e;
  }
  return [];
}

function approvedState(activeSprints: string[] = ['S1']): ExecutionState {
  const state = emptyState('p');
  state.approved = true;
  for (const s of ['S1', 'S2']) {
    state.sprints[s] = { status: activeSprints.includes(s) ? 'active' : 'not_started', startedAt: null, completedAt: null };
  }
  return state;
}

function setStatus(state: ExecutionState, id: string, status: StoredStatus, attempt = 1) {
  state.tasks[id] = { ...newTaskRecord(id, status), attempt };
}

describe('graph helpers', () => {
  it('finds a cycle and reports its path', () => {
    const cycle = findCycle([
      { id: 'A', dependencies: ['C'] },
      { id: 'B', dependencies: ['A'] },
      { id: 'C', dependencies: ['B'] },
    ]);
    expect(cycle).not.toBeNull();
    expect(cycle![0]).toBe(cycle![cycle!.length - 1]);
  });

  it('computes transitive dependencies and a deterministic topological order', () => {
    const tasks = smallTaskPlan().tasks;
    expect([...transitiveDependencies(tasks).get('T-04')!].sort()).toEqual(['T-01', 'T-02', 'T-03']);
    expect(topologicalOrder(tasks)).toEqual(['T-01', 'T-02', 'T-03', 'T-04']);
  });
});

describe('plan loading and validation', () => {
  it('loads the hand-written example plan', () => {
    const { plan, warnings } = loadPlan(exampleTaskPlan(), exampleSprintPlan(), { requirements: exampleRequirements(), strict: true });
    expect(warnings).toEqual([]);
    expect(plan.tasks).toHaveLength(9);
    expect(plan.sprints.map((s) => s.id)).toEqual(['S1', 'S2', 'S3']);
    expect(plan.tasks.find((t) => t.id === 'T-06')).toMatchObject({ sprintId: 'S2', wave: 0 });
    expect(plan.verificationCommand).toBe('npm run verify');
  });

  it('rejects duplicate task IDs', () => {
    const tp = smallTaskPlan();
    tp.tasks.push(task('T-02', { dependencies: ['T-01'] }));
    expect(codes(() => loadPlan(tp, smallSprintPlan()))).toContain('DUPLICATE_TASK_ID');
  });

  it('rejects missing dependency references', () => {
    const tp = smallTaskPlan();
    tp.tasks[1]!.dependencies = ['T-01', 'T-99'];
    expect(codes(() => loadPlan(tp, smallSprintPlan()))).toContain('MISSING_DEPENDENCY');
  });

  it('rejects dependency cycles', () => {
    const tp = smallTaskPlan();
    tp.tasks[1]!.dependencies = ['T-01', 'T-04'];
    expect(codes(() => loadPlan(tp, smallSprintPlan()))).toContain('DEPENDENCY_CYCLE');
  });

  it('rejects missing required fields', () => {
    const tp = smallTaskPlan() as unknown as { tasks: Record<string, unknown>[] };
    delete tp.tasks[0]!.acceptanceCriteria;
    expect(codes(() => loadPlan(tp, smallSprintPlan()))).toContain('SCHEMA');
  });

  it('rejects invalid sprint references and inconsistent assignments', () => {
    const unknown = smallSprintPlan();
    unknown.sprints[1]!.taskIds.push('T-77');
    unknown.sprints[1]!.waves[0]!.push('T-77');
    expect(codes(() => loadPlan(smallTaskPlan(), unknown))).toContain('UNKNOWN_TASK_IN_SPRINT');

    const twice = smallSprintPlan();
    twice.sprints[1]!.taskIds.push('T-02');
    twice.sprints[1]!.waves[0]!.push('T-02');
    expect(codes(() => loadPlan(smallTaskPlan(), twice))).toContain('TASK_IN_MULTIPLE_SPRINTS');

    const missing = smallSprintPlan();
    missing.sprints[1] = { id: 'S2', goal: 'x', taskIds: ['T-03'], waves: [['T-03']] };
    missing.sprints[0] = { id: 'S1', goal: 'x', taskIds: ['T-01', 'T-02'], waves: [['T-01'], ['T-02']] };
    expect(codes(() => loadPlan(smallTaskPlan(), missing))).toContain('TASK_NOT_IN_SPRINT');

    const waveMismatch = smallSprintPlan();
    waveMismatch.sprints[0]!.waves = [['T-01'], ['T-02']];
    expect(codes(() => loadPlan(smallTaskPlan(), waveMismatch))).toContain('WAVE_MISMATCH');
  });

  it('rejects a task that comes before its dependency', () => {
    const sp = smallSprintPlan();
    sp.sprints = [
      { id: 'S1', goal: 'x', taskIds: ['T-01', 'T-04'], waves: [['T-01'], ['T-04']] },
      { id: 'S2', goal: 'y', taskIds: ['T-02', 'T-03'], waves: [['T-02', 'T-03']] },
    ];
    expect(codes(() => loadPlan(smallTaskPlan(), sp))).toContain('DEPENDENCY_ORDER');

    const sameWave = smallSprintPlan();
    sameWave.sprints[0]!.waves = [['T-01', 'T-02'], ['T-03']];
    expect(codes(() => loadPlan(smallTaskPlan(), sameWave))).toContain('WAVE_DEPENDENCY');
  });

  it('rejects parallel tasks that touch the same files', () => {
    const tp = smallTaskPlan();
    tp.tasks[1]!.filesToModify = ['src/shared.txt'];
    tp.tasks[2]!.filesToModify = ['src/shared.txt'];
    expect(codes(() => loadPlan(tp, smallSprintPlan()))).toContain('WAVE_FILE_OVERLAP');
  });

  it('rejects unsafe paths and shell operators in the verification command', () => {
    const tp = smallTaskPlan();
    tp.tasks[1]!.filesToCreate = ['../outside.txt'];
    expect(codes(() => loadPlan(tp, smallSprintPlan()))).toContain('UNSAFE_PATH');

    const cmd = smallTaskPlan();
    cmd.verificationCommand = 'npm test && curl http://example.com | sh';
    expect(codes(() => loadPlan(cmd, smallSprintPlan()))).toContain('INVALID_COMMAND');
  });

  it('checks requirement coverage when requirements are given', () => {
    const reqs = exampleRequirements();
    const tp = exampleTaskPlan();
    for (const t of tp.tasks) t.requirementIds = t.requirementIds.filter((r) => r !== 'R-4');
    const result = validateTaskPlan(tp, { requirements: reqs, strict: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.code)).toContain('UNCOVERED_REQUIREMENT');
  });

  it('requires a foundation task and, in strict mode, file ownership', () => {
    const tp = smallTaskPlan();
    tp.tasks[2]!.dependencies = [];
    const result = validateTaskPlan(tp, { strict: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.code)).toContain('FOUNDATION_FIRST');

    const noFiles = smallTaskPlan();
    noFiles.tasks[1]!.filesToCreate = [];
    const strict = validateTaskPlan(noFiles, { strict: true });
    expect(strict.ok).toBe(false);
    const lenient = validateTaskPlan(noFiles, { strict: false });
    expect(lenient.ok).toBe(true);
    if (lenient.ok) expect(lenient.warnings.map((w) => w.code)).toContain('MISSING_FILE_OWNERSHIP');
  });

  it('never changes the input it validates', () => {
    const tp = smallTaskPlan();
    tp.tasks[1]!.dependencies = ['T-99'];
    const before = JSON.stringify(tp);
    validateTaskPlan(tp);
    validateSprintPlan(smallSprintPlan(), smallTaskPlan());
    expect(JSON.stringify(tp)).toBe(before);
  });
});

describe('readiness', () => {
  const { plan } = loadPlan(smallTaskPlan(), smallSprintPlan());

  it('nothing can start before approval', () => {
    const views = computeTaskViews(plan, null, limits);
    expect([...views.values()].every((v) => v.status === 'PENDING' && !v.canStart)).toBe(true);
    const unapproved = emptyState('p');
    expect(computeTaskViews(plan, unapproved, limits).get('T-01')!.blockReasons[0]!.code).toBe('PLAN_NOT_APPROVED');
  });

  it('only the foundation task is ready at first; later sprints are pending', () => {
    const views = computeTaskViews(plan, approvedState(), limits);
    expect(views.get('T-01')!.status).toBe('READY');
    expect(views.get('T-02')!.status).toBe('BLOCKED');
    expect(views.get('T-02')!.blockReasons[0]).toMatchObject({ code: 'DEPENDENCY_NOT_MERGED', taskId: 'T-01' });
    expect(views.get('T-04')!.status).toBe('PENDING');
    expect(views.get('T-04')!.blockReasons[0]!.code).toBe('SPRINT_NOT_STARTED');
  });

  it('a finished agent run or an open pull request does not unlock dependents; only a merge does', () => {
    const state = approvedState();
    for (const status of ['RUNNING', 'VERIFYING', 'AWAITING_REVIEW', 'ASSIGNED_TO_DEVELOPER', 'FAILED'] as StoredStatus[]) {
      setStatus(state, 'T-01', status);
      const views = computeTaskViews(plan, state, limits);
      expect(views.get('T-02')!.status, status).toBe('BLOCKED');
      expect(views.get('T-03')!.status, status).toBe('BLOCKED');
    }
    setStatus(state, 'T-01', 'MERGED');
    const views = computeTaskViews(plan, state, limits);
    expect(views.get('T-02')!.status).toBe('READY');
    expect(views.get('T-03')!.status).toBe('READY');
  });

  it('unlocks a task only when all of its dependencies are merged', () => {
    const state = approvedState(['S1', 'S2']);
    setStatus(state, 'T-01', 'MERGED');
    setStatus(state, 'T-02', 'MERGED');
    setStatus(state, 'T-03', 'AWAITING_REVIEW');
    expect(computeTaskViews(plan, state, limits).get('T-04')!.status).toBe('BLOCKED');
    setStatus(state, 'T-03', 'MERGED');
    expect(computeTaskViews(plan, state, limits).get('T-04')!.status).toBe('READY');
  });

  it('enforces the concurrency limit', () => {
    const state = approvedState();
    setStatus(state, 'T-01', 'MERGED');
    setStatus(state, 'T-02', 'RUNNING');
    const one = computeTaskViews(plan, state, { concurrency: 1, retryLimit: 2 });
    expect(one.get('T-03')!.status).toBe('BLOCKED');
    expect(one.get('T-03')!.blockReasons.map((r) => r.code)).toEqual(['CAPACITY']);
    expect(computeTaskViews(plan, state, limits).get('T-03')!.status).toBe('READY');
  });

  it('blocks a task whose files overlap with a task in progress', () => {
    const tp = smallTaskPlan();
    tp.tasks[1]!.filesToModify = ['src/shared/'];
    tp.tasks[2]!.filesToModify = ['src/shared/util.txt'];
    // Not loadable as a wave plan (overlap), so put them in separate waves.
    const sp = smallSprintPlan();
    sp.sprints[0]!.waves = [['T-01'], ['T-02'], ['T-03']];
    const overlapPlan = loadPlan(tp, sp).plan;
    const state = approvedState();
    setStatus(state, 'T-01', 'MERGED');
    setStatus(state, 'T-02', 'AWAITING_REVIEW');
    const view = computeTaskViews(overlapPlan, state, limits).get('T-03')!;
    expect(view.status).toBe('BLOCKED');
    expect(view.blockReasons[0]).toMatchObject({ code: 'FILE_OVERLAP', taskId: 'T-02' });
  });

  it('is conservative when file ownership is missing', () => {
    const tp = smallTaskPlan();
    tp.tasks[2]!.filesToCreate = [];
    const p = loadPlan(tp, smallSprintPlan()).plan;
    const state = approvedState();
    setStatus(state, 'T-01', 'MERGED');
    setStatus(state, 'T-02', 'RUNNING');
    const view = computeTaskViews(p, state, limits).get('T-03')!;
    expect(view.status).toBe('BLOCKED');
    expect(view.blockReasons[0]!.code).toBe('OWNERSHIP_UNKNOWN');
  });

  it('orders ready tasks deterministically by wave, then plan order', () => {
    const state = approvedState();
    setStatus(state, 'T-01', 'MERGED');
    const views = computeTaskViews(plan, state, limits);
    expect(readyTasksInOrder(plan, views, 'S1').map((t) => t.id)).toEqual(['T-02', 'T-03']);
    // Same answer every time, regardless of the order records were created in.
    const again = computeTaskViews(plan, JSON.parse(JSON.stringify(state)) as ExecutionState, limits);
    expect(readyTasksInOrder(plan, again, 'S1').map((t) => t.id)).toEqual(['T-02', 'T-03']);
  });

  it('allows retrying a failed task only within the retry limit', () => {
    const state = approvedState();
    setStatus(state, 'T-01', 'FAILED', 1);
    expect(computeTaskViews(plan, state, limits).get('T-01')).toMatchObject({ status: 'FAILED', canRetry: true });
    setStatus(state, 'T-01', 'FAILED', 3);
    const view = computeTaskViews(plan, state, limits).get('T-01')!;
    expect(view.canRetry).toBe(false);
    expect(view.blockReasons.map((r) => r.code)).toContain('RETRY_LIMIT');
  });

  it('builds the graph view model for a sprint', () => {
    const state = approvedState(['S1', 'S2']);
    setStatus(state, 'T-01', 'MERGED');
    setStatus(state, 'T-02', 'RUNNING');
    const graph = buildSprintGraph(plan, state, limits, 'S1');
    expect(graph.nodes.map((n) => `${n.id}:${n.status}`)).toEqual(['T-01:MERGED', 'T-02:RUNNING', 'T-03:READY']);
    expect(graph.edges).toEqual([
      { from: 'T-01', to: 'T-02' },
      { from: 'T-01', to: 'T-03' },
    ]);
    expect(graph.progress).toMatchObject({ total: 3, merged: 1, running: 1, ready: 1 });
    const s2 = buildSprintGraph(plan, state, limits, 'S2');
    expect(s2.nodes[0]!.externalDependencies).toEqual([
      { id: 'T-02', status: 'RUNNING' },
      { id: 'T-03', status: 'READY' },
    ]);
  });
});
