import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { UserError } from '../errors.ts';
import { computeTaskViews } from '../plan/readiness.ts';
import { MemorySecretStore } from '../secrets.ts';
import { newTaskRecord } from '../state.ts';
import { smallSprintPlan, smallTaskPlan, task, tempDir } from '../testing/fixtures.ts';
import { createTestProject, fakeExecutable, systemPath, type TestProject } from '../testing/harness.ts';
import type { TaskStatus } from '../types.ts';
import { limitsOf } from './context.ts';
import { reconcile } from './recover.ts';
import { cancelTask, cleanupTask, republishTask, retryTask, runAllReady, startAllReady, startTask, waitForIdle } from './run.ts';
import { getGraph, getReview, getStatus, mergeTask, sendBack, startSprint, syncSprint } from './sync.ts';

const mock = { runner: 'mock' };

async function errorCode(fn: () => Promise<unknown> | unknown): Promise<string> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof UserError) return e.code;
    throw e;
  }
  return 'NO_ERROR';
}

function statuses(p: TestProject): Record<string, TaskStatus> {
  const views = computeTaskViews(p.ctx.plan, p.ctx.store.read(), limitsOf(p.ctx));
  return Object.fromEntries([...views].map(([id, v]) => [id, v.status]));
}

/** Runs a task with the simulated agent and merges it through the review path. */
async function deliver(p: TestProject, taskId: string) {
  const record = await (await startTask(p.ctx, taskId, 'ai', mock)).done;
  expect(record.status, `${taskId}: ${record.failure?.message}`).toBe('AWAITING_REVIEW');
  return mergeTask(p.ctx, taskId, { confirmed: true });
}

/** A project whose base branch already has a verification script the tests control. */
function projectWithChecks(script: string, overrides: Parameters<typeof createTestProject>[0] = {}) {
  const taskPlan = smallTaskPlan();
  taskPlan.tasks[0] = task('T-01', { filesToCreate: ['src/t-01.txt'] });
  return createTestProject({ taskPlan, initialFiles: { 'README.md': '# app\n', 'verify.js': script }, ...overrides });
}

describe('running a task with AI', () => {
  it('success: isolated worktree and branch, verification, commit, push, pull request, awaiting review', async () => {
    const p = await createTestProject();
    const handle = await startTask(p.ctx, 'T-01', 'ai', mock);
    expect(handle.record).toMatchObject({ status: 'RUNNING', attempt: 1, assignee: 'ai', tool: 'mock', billingMode: 'none' });
    const record = await handle.done;

    expect(record.status).toBe('AWAITING_REVIEW');
    expect(record.branch).toBe('task/T-01');
    expect(record.worktree).toBe(path.join(p.ctx.project.worktreesPath, 'T-01'));
    expect(record.verification).toMatchObject({ passed: true, failureKind: null, command: 'node verify.js', exitCode: 0 });
    expect(record.verification!.checks.map((c) => `${c.name}:${c.passed}`)).toEqual(['agent_exit:true', 'branch:true', 'changes:true', 'scope:true', 'command:true']);
    expect(record.verification!.changedFiles).toEqual(['src/t-01.txt', 'verify.js']);
    expect(record.pr).toMatchObject({ number: 1, state: 'open', merged: false });
    expect(record.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(record.verification!.verifiedSha).toBe(record.commit);
    expect(record.summary).toContain('simulated agent');
    expect(record.startedAt && record.finishedAt).toBeTruthy();
    for (const file of [record.logs!.stdout, record.logs!.events, record.logs!.verification, path.join(record.logs!.dir, 'prompt.md')]) {
      expect(fs.existsSync(file), file).toBe(true);
    }
    // The pull request really exists on the host and describes the work.
    const pr = await p.github.getPullRequest({ owner: 'demo', name: 'app' }, 1);
    expect(pr).toMatchObject({ headRef: 'task/T-01', baseRef: 'main', headSha: record.commit });
    const body = p.github.pullRequestBody({ owner: 'demo', name: 'app' }, 1);
    for (const text of ['Task T-01', 'Acceptance criteria', 'Changed files', 'Verification', 'Known limitations', 'Simulated run']) expect(body).toContain(text);
    // The base branch was not touched and nothing was merged.
    expect(await p.git(p.repoPath, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(await p.git(p.repoPath, 'log', '--oneline', 'main')).not.toContain('T-01');
    expect(p.ctx.project.stage).toBe('sprint_running');
  });

  it('a finished run does not unlock dependents; nothing starts early', async () => {
    const p = await createTestProject();
    await (await startTask(p.ctx, 'T-01', 'ai', mock)).done;
    expect(statuses(p)).toMatchObject({ 'T-01': 'AWAITING_REVIEW', 'T-02': 'BLOCKED', 'T-03': 'BLOCKED', 'T-04': 'PENDING' });
    expect(await errorCode(() => startTask(p.ctx, 'T-02', 'ai', mock))).toBe('NOT_READY');
    expect(await errorCode(() => startTask(p.ctx, 'T-02', 'developer'))).toBe('NOT_READY');
    expect(await errorCode(() => startTask(p.ctx, 'T-04', 'ai', mock))).toBe('NOT_READY');
  });

  it('agent failure: the task fails, the worktree is kept, nothing is published', async () => {
    const p = await createTestProject();
    const record = await (await startTask(p.ctx, 'T-01', 'ai', { ...mock, runnerOptions: { behavior: 'fail' } })).done;
    expect(record.status).toBe('FAILED');
    expect(record.failure!.kind).toBe('agent_failed');
    expect(record.exit).toMatchObject({ code: 1, timedOut: false });
    expect(record.pr).toBeNull();
    expect(fs.existsSync(record.worktree!)).toBe(true);
    expect(await p.github.findPullRequestByBranch({ owner: 'demo', name: 'app' }, 'task/T-01')).toBeNull();
  });

  it('timeout: a run that exceeds the time limit is a failure', async () => {
    const p = await createTestProject({ settings: { timeoutMinutes: 0.005 } });
    const record = await (await startTask(p.ctx, 'T-01', 'ai', { ...mock, runnerOptions: { behavior: 'hang' } })).done;
    expect(record.status).toBe('FAILED');
    expect(record.failure!.kind).toBe('timeout');
    expect(record.exit!.timedOut).toBe(true);
  });

  it('prevents starting the same task twice', async () => {
    const p = await createTestProject();
    const first = await startTask(p.ctx, 'T-01', 'ai', { ...mock, runnerOptions: { delayMs: 200 } });
    expect(await errorCode(() => startTask(p.ctx, 'T-01', 'ai', mock))).toBe('ALREADY_STARTED');
    expect(await errorCode(() => startTask(p.ctx, 'T-01', 'developer'))).toBe('ALREADY_STARTED');
    expect((await first.done).status).toBe('AWAITING_REVIEW');
    expect(await errorCode(() => startTask(p.ctx, 'T-01', 'ai', mock))).toBe('ALREADY_STARTED');
    expect(p.ctx.store.read().tasks['T-01']!.attempt).toBe(1);
  });

  it('can be cancelled while running', async () => {
    const p = await createTestProject();
    await startTask(p.ctx, 'T-01', 'ai', { ...mock, runnerOptions: { behavior: 'hang' } });
    const record = await cancelTask(p.ctx, 'T-01');
    expect(record.status).toBe('FAILED');
    expect(record.failure!.kind).toBe('cancelled');
  });

  it('refuses to run when the plan changed after approval or was never approved', async () => {
    const unapproved = await createTestProject({ approve: false });
    expect(await errorCode(() => startTask(unapproved.ctx, 'T-01', 'ai', mock))).toBe('PLAN_NOT_APPROVED');
    const p = await createTestProject();
    p.ctx.planHash = 'something-else';
    expect(await errorCode(() => startTask(p.ctx, 'T-01', 'ai', mock))).toBe('PLAN_CHANGED');
  });
});

describe('verification', () => {
  it('distinguishes failing tests, static-check failures and a missing command', async () => {
    const failing = await projectWithChecks("console.error('2 tests failed'); process.exit(1);");
    const r1 = await (await startTask(failing.ctx, 'T-01', 'ai', mock)).done;
    expect(r1).toMatchObject({ status: 'FAILED', failure: { kind: 'test_failure' } });
    expect(r1.verification).toMatchObject({ passed: false, exitCode: 1 });
    expect(r1.verification!.outputTail).toContain('2 tests failed');
    expect(r1.verification!.criteria.every((c) => c.status === 'needs_human_review')).toBe(true);

    const typeError = await projectWithChecks("console.error(\"src/a.ts(3,1): error TS2322: Type 'string' is not assignable\"); process.exit(2);");
    expect((await (await startTask(typeError.ctx, 'T-01', 'ai', mock)).done).failure!.kind).toBe('lint_or_type_failure');

    // The foundation task must create the verification command; if it is missing afterwards, the task fails.
    const taskPlan = smallTaskPlan();
    taskPlan.verificationCommand = 'npm run verify';
    taskPlan.tasks[0] = task('T-01', { filesToCreate: ['src/t-01.txt'] });
    const missing = await createTestProject({ taskPlan });
    const r3 = await (await startTask(missing.ctx, 'T-01', 'ai', mock)).done;
    expect(r3.failure!.kind).toBe('missing_tooling');
    expect(r3.failure!.message).toContain('does not exist');
  });

  it('simulated failing checks are a test failure; an explicit retry on the same branch can then pass', async () => {
    const taskPlan = smallTaskPlan();
    taskPlan.verificationCommand = 'npm run verify';
    taskPlan.tasks[0] = task('T-01', { filesToCreate: ['package.json', '.gitignore', 'src/t-01.txt'] });
    const p = await createTestProject({ taskPlan });
    await deliver(p, 'T-01');
    const failedRun = await (await startTask(p.ctx, 'T-02', 'ai', { ...mock, runnerOptions: { behavior: 'broken_checks' } })).done;
    expect(failedRun).toMatchObject({ status: 'FAILED', failure: { kind: 'test_failure' } });
    expect(failedRun.verification!.outputTail).toContain('1 test failed (simulated)');
    expect(failedRun.verification!.outOfScopeFiles).toEqual([]);
    const retried = await (await retryTask(p.ctx, 'T-02', mock)).done;
    expect(retried).toMatchObject({ status: 'AWAITING_REVIEW', attempt: 2, worktree: failedRun.worktree });
  });

  it('fails a task that changes files outside its declared ownership', async () => {
    const p = await createTestProject();
    const record = await (await startTask(p.ctx, 'T-01', 'ai', { ...mock, runnerOptions: { behavior: 'out_of_scope' } })).done;
    expect(record).toMatchObject({ status: 'FAILED', failure: { kind: 'scope_violation' } });
    expect(record.verification!.outOfScopeFiles).toEqual(['UNDECLARED.txt']);
    expect(record.pr).toBeNull();
  });

  it('fails a task that changed nothing', async () => {
    const p = await createTestProject();
    const record = await (await startTask(p.ctx, 'T-01', 'ai', { ...mock, runnerOptions: { behavior: 'no_changes' } })).done;
    expect(record.failure!.kind).toBe('no_changes');
  });

  it('marks acceptance criteria that tests do not cover as needing a human', async () => {
    const taskPlan = smallTaskPlan();
    taskPlan.tasks[0]!.acceptanceCriteria = [
      { text: 'The command passes.', verifiedBy: 'test' },
      { text: 'The page looks tidy.', verifiedBy: 'human' },
    ];
    const p = await createTestProject({ taskPlan });
    await (await startTask(p.ctx, 'T-01', 'ai', mock)).done;
    const review = await getReview(p.ctx, 'T-01');
    expect(review.verification!.criteria.map((c) => c.status)).toEqual(['covered_by_checks', 'needs_human_review']);
    expect(review.criteriaNeedingHuman.map((c) => c.text)).toEqual(['The page looks tidy.']);
    expect(review.diff).toContain('src/t-01.txt');
    expect(review.canMerge).toBe(true);
  });

  it('gives parallel tasks different ports and private temp folders', async () => {
    const dump = tempDir('aidp-dump-');
    const script = `const fs=require('fs');fs.writeFileSync(${JSON.stringify(dump)}+'/'+process.env.AIDP_TASK_ID+'.json',JSON.stringify({port:process.env.PORT,tmp:process.env.TMPDIR,gh:process.env.GH_TOKEN||null}));`;
    const taskPlan = smallTaskPlan();
    taskPlan.tasks[0] = task('T-01', { filesToCreate: ['src/t-01.txt'] });
    const p = await createTestProject({ taskPlan, initialFiles: { 'README.md': '#\n', 'verify.js': script }, env: { GH_TOKEN: 'ghp_parenttoken000000000000000000' } });
    await deliver(p, 'T-01');
    const { started } = await startAllReady(p.ctx, 'S1', { ...mock, runnerOptions: { delayMs: 150 } });
    await Promise.all(started.map((h) => h.done));
    const a = JSON.parse(fs.readFileSync(path.join(dump, 'T-02.json'), 'utf8'));
    const b = JSON.parse(fs.readFileSync(path.join(dump, 'T-03.json'), 'utf8'));
    expect(a.port).not.toBe(b.port);
    expect(a.tmp).not.toBe(b.tmp);
    expect(a.gh).toBeNull(); // verification commands do not see the GitHub token either
  });
});

describe('scheduling', () => {
  it('starts all ready tasks in deterministic order, up to the concurrency limit', async () => {
    const p = await createTestProject();
    await deliver(p, 'T-01');
    const one = await startAllReady(p.ctx, 'S1', { ...mock, maxParallel: 1, runnerOptions: { delayMs: 100 } });
    expect(one.started.map((h) => h.record.taskId)).toEqual(['T-02']);
    expect(statuses(p)['T-03']).toBe('READY'); // with the normal limit of 2 it could still start
    await waitForIdle(p.ctx);

    const q = await createTestProject();
    await deliver(q, 'T-01');
    const two = await startAllReady(q.ctx, 'S1', { ...mock, runnerOptions: { delayMs: 100 } });
    expect(two.started.map((h) => h.record.taskId)).toEqual(['T-02', 'T-03']);
    expect(statuses(q)).toMatchObject({ 'T-02': 'RUNNING', 'T-03': 'RUNNING' });
    const done = await Promise.all(two.started.map((h) => h.done));
    // Each task worked in its own worktree on its own branch.
    expect(done.map((r) => r.branch)).toEqual(['task/T-02', 'task/T-03']);
    expect(done[0]!.worktree).not.toBe(done[1]!.worktree);
    expect(done.map((r) => path.basename(r.worktree!))).toEqual(['T-02', 'T-03']);
    expect(done.map((r) => r.status)).toEqual(['AWAITING_REVIEW', 'AWAITING_REVIEW']);
    expect(done.map((r) => r.pr!.number).sort()).toEqual([2, 3]);
  });

  it('"run all ready" fills free slots but never starts tasks that were not ready at the click', async () => {
    const p = await createTestProject();
    await deliver(p, 'T-01');
    const run = await runAllReady(p.ctx, 'S1', { ...mock, maxParallel: 1, runnerOptions: { delayMs: 50 } });
    expect(run.queued).toEqual(['T-02', 'T-03']);
    expect(run.started).toEqual(['T-02']);
    const finished = await run.done;
    expect(finished.map((r) => `${r.taskId}:${r.status}`)).toEqual(['T-02:AWAITING_REVIEW', 'T-03:AWAITING_REVIEW']);
  });

  it('does not start a second sprint without an explicit action, and only after the first is done', async () => {
    const p = await createTestProject();
    expect(await errorCode(() => startSprint(p.ctx, 'S2'))).toBe('PREVIOUS_SPRINT_OPEN');
    await deliver(p, 'T-01');
    await Promise.all((await startAllReady(p.ctx, 'S1', mock)).started.map((h) => h.done));
    await mergeTask(p.ctx, 'T-02', { confirmed: true });
    await mergeTask(p.ctx, 'T-03', { confirmed: true });
    const status = getStatus(p.ctx);
    expect(status.sprints.map((s) => `${s.id}:${s.status}:${s.canStart}`)).toEqual(['S1:done:false', 'S2:not_started:true']);
    expect(statuses(p)['T-04']).toBe('PENDING'); // all dependencies merged, but the sprint has not been started
    startSprint(p.ctx, 'S2');
    expect(statuses(p)['T-04']).toBe('READY');
    await deliver(p, 'T-04');
    expect(getStatus(p.ctx).sprints.every((s) => s.status === 'done')).toBe(true);
    expect(p.ctx.project.stage).toBe('done');
  });
});

describe('interruption and recovery', () => {
  it('never marks an interrupted task successful and flags it for attention', async () => {
    const p = await createTestProject();
    const dead = spawnSync(process.execPath, ['-e', '']).pid!;
    const worktree = path.join(p.ctx.project.worktreesPath, 'T-01');
    await p.git(p.repoPath, 'worktree', 'add', '-b', 'task/T-01', worktree, 'origin/main');
    fs.writeFileSync(path.join(worktree, 'verify.js'), '// half written');
    p.ctx.store.update((s) => {
      s.tasks['T-01'] = { ...newTaskRecord('T-01', 'VERIFYING'), attempt: 1, assignee: 'ai', tool: 'mock', branch: 'task/T-01', worktree, owner: { pid: dead }, agentPid: dead };
    });
    const report = await reconcile(p.ctx);
    expect(report.interrupted.map((i) => i.taskId)).toEqual(['T-01']);
    const record = p.ctx.store.read().tasks['T-01']!;
    expect(record.status).toBe('FAILED');
    expect(record.failure!.kind).toBe('interrupted');
    expect(record.needsAttention).toContain('interrupted');
    expect(record.needsAttention).toContain('1 uncommitted file change');
    expect(record.pr).toBeNull();
    expect(statuses(p)['T-02']).toBe('BLOCKED');
    expect(fs.existsSync(path.join(worktree, 'verify.js'))).toBe(true); // kept for inspection
    // Recovery is explicit: retry continues on the existing branch.
    const retried = await (await retryTask(p.ctx, 'T-01', mock)).done;
    expect(retried).toMatchObject({ status: 'AWAITING_REVIEW', attempt: 2 });
    expect(retried.history).toHaveLength(1);
  });

  it('leaves a task alone when another live process is running it', async () => {
    const p = await createTestProject();
    p.ctx.store.update((s) => {
      s.tasks['T-01'] = { ...newTaskRecord('T-01', 'RUNNING'), attempt: 1, owner: { pid: process.ppid } };
    });
    expect((await reconcile(p.ctx)).interrupted).toEqual([]);
    expect(p.ctx.store.read().tasks['T-01']!.status).toBe('RUNNING');
  });

  it('retries are explicit and bounded', async () => {
    const p = await createTestProject({ settings: { retryLimit: 1 } });
    const fail = { ...mock, runnerOptions: { behavior: 'fail' } };
    await (await startTask(p.ctx, 'T-01', 'ai', fail)).done;
    expect(p.ctx.store.read().tasks['T-01']!.attempt).toBe(1); // no automatic retry happened
    expect(await errorCode(() => startTask(p.ctx, 'T-01', 'ai', mock))).toBe('USE_RETRY');
    await (await retryTask(p.ctx, 'T-01', fail)).done;
    expect(p.ctx.store.read().tasks['T-01']!.attempt).toBe(2);
    expect(await errorCode(() => retryTask(p.ctx, 'T-01', mock))).toBe('NOT_READY');
    // Handing the task to a developer is still possible.
    expect((await startTask(p.ctx, 'T-01', 'developer')).record.status).toBe('ASSIGNED_TO_DEVELOPER');
  });

  it('"fix it" retry: gets the failed output, may change existing files of earlier tasks, and says which', async () => {
    const p = await createTestProject();
    await deliver(p, 'T-01');
    const also = { ...mock, runnerOptions: { alsoModify: ['README.md'] } };
    // A normal attempt that touches another task's file is a scope violation.
    const first = await (await startTask(p.ctx, 'T-02', 'ai', also)).done;
    expect(first.failure!.kind).toBe('scope_violation');
    // Nothing else may run next to a repair.
    await startTask(p.ctx, 'T-03', 'ai', { ...mock, runnerOptions: { delayMs: 300 } });
    expect(await errorCode(() => retryTask(p.ctx, 'T-02', { ...also, repair: true }))).toBe('NOT_READY');
    await waitForIdle(p.ctx);

    const repaired = await (await retryTask(p.ctx, 'T-02', { ...also, repair: true })).done;
    expect(repaired, repaired.failure?.message).toMatchObject({ status: 'AWAITING_REVIEW', attempt: 2, repair: true });
    expect(repaired.verification!.outsideOwnershipFiles).toEqual(['README.md']);
    const prompt = fs.readFileSync(path.join(repaired.logs!.dir, 'prompt.md'), 'utf8');
    expect(prompt).toContain('This is a repair attempt');
    expect(p.github.pullRequestBody({ owner: 'demo', name: 'app' }, repaired.pr!.number)).toContain('repair attempt');
  });

  it('a repair still may not create files that no task declares', async () => {
    const p = await createTestProject();
    await deliver(p, 'T-01');
    await (await startTask(p.ctx, 'T-02', 'ai', { ...mock, runnerOptions: { behavior: 'fail' } })).done;
    const r = await (await retryTask(p.ctx, 'T-02', { ...mock, repair: true, runnerOptions: { behavior: 'out_of_scope' } })).done;
    expect(r.failure!.kind).toBe('scope_violation');
    expect(r.verification!.outOfScopeFiles).toEqual(['UNDECLARED.txt']);
  });

  it('cleans up a failed task only on request', async () => {
    const p = await createTestProject();
    const record = await (await startTask(p.ctx, 'T-01', 'ai', { ...mock, runnerOptions: { behavior: 'fail' } })).done;
    expect(fs.existsSync(record.worktree!)).toBe(true);
    const cleaned = await cleanupTask(p.ctx, 'T-01');
    expect(cleaned.record).toMatchObject({ worktree: null, branch: null, status: 'FAILED' });
    expect(fs.existsSync(record.worktree!)).toBe(false);
    const again = await (await retryTask(p.ctx, 'T-01', mock)).done;
    expect(again.status).toBe('AWAITING_REVIEW');
    expect(await errorCode(() => cleanupTask(p.ctx, 'T-01'))).toBe('CLEANUP_NOT_ALLOWED');
  });
});

describe('GitHub: publishing, sync, review and merge', () => {
  const repo = { owner: 'demo', name: 'app' };

  it('missing GitHub access: says so, keeps the local result, and can publish later', async () => {
    const p = await createTestProject();
    p.github.options.access = { ok: false, missing: ['A valid token: this one is invalid or expired.'], message: 'GitHub rejected the token.' };
    const record = await (await startTask(p.ctx, 'T-01', 'ai', mock)).done;
    expect(record.status).toBe('FAILED');
    expect(record.failure!.kind).toBe('publish_failed');
    expect(record.failure!.message).toContain('committed locally');
    expect(record.failure!.message).toContain('invalid or expired');
    expect(record.verification!.passed).toBe(true);
    expect(record.pr).toBeNull(); // no pull request URL is ever invented
    expect(await p.git(record.worktree!, 'log', '-1', '--format=%s')).toBe('T-01: Task T-01');

    p.github.options.access = null;
    const published = await republishTask(p.ctx, 'T-01');
    expect(published).toMatchObject({ status: 'AWAITING_REVIEW', attempt: 1, failure: null });
    expect(published.pr!.number).toBe(1);
  });

  it('detects an existing pull request instead of opening a second one', async () => {
    const p = await createTestProject();
    await (await startTask(p.ctx, 'T-01', 'ai', mock)).done;
    const sent = sendBack(p.ctx, 'T-01', 'Please also handle the empty case.');
    expect(sent).toMatchObject({ status: 'FAILED', failure: { kind: 'sent_back' }, reviewNote: 'Please also handle the empty case.' });
    // The second attempt changes a declared file again and pushes to the same branch.
    const retried = await (await retryTask(p.ctx, 'T-01', mock)).done;
    expect(retried.status).toBe('AWAITING_REVIEW');
    expect(retried.pr!.number).toBe(1);
    expect(await p.github.findPullRequestByBranch(repo, 'task/T-01')).toMatchObject({ number: 1, headSha: retried.commit });
    expect(fs.readFileSync(path.join(retried.logs!.dir, 'prompt.md'), 'utf8')).toContain('Please also handle the empty case.');
  });

  it('"Approve and merge" merges through the host, verifies the merge, and unlocks dependents', async () => {
    const p = await createTestProject();
    await (await startTask(p.ctx, 'T-01', 'ai', mock)).done;
    expect(await errorCode(() => mergeTask(p.ctx, 'T-01', { confirmed: false }))).toBe('MERGE_NOT_CONFIRMED');
    expect(statuses(p)['T-01']).toBe('AWAITING_REVIEW');
    const merged = await mergeTask(p.ctx, 'T-01', { confirmed: true });
    expect(merged.status).toBe('MERGED');
    expect(merged.pr).toMatchObject({ merged: true, state: 'closed' });
    // The merge is really in the base branch.
    await p.git(p.repoPath, 'fetch', 'origin');
    expect(await p.git(p.repoPath, 'ls-tree', '-r', '--name-only', 'origin/main')).toContain('src/t-01.txt');
    expect(statuses(p)).toMatchObject({ 'T-02': 'READY', 'T-03': 'READY', 'T-04': 'PENDING' });
  });

  it('after a merge the project folder is fast-forwarded, but never when that could lose or move anything', async () => {
    const p = await createTestProject();
    await deliver(p, 'T-01');
    // The merged work is now visible in the project folder itself.
    expect(fs.existsSync(path.join(p.repoPath, 'src', 't-01.txt'))).toBe(true);
    expect(await p.git(p.repoPath, 'rev-parse', 'HEAD')).toBe(await p.git(p.repoPath, 'rev-parse', 'origin/main'));
    expect(await p.git(p.repoPath, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');

    // Uncommitted work in the folder: left exactly as it is, and the report says why.
    fs.writeFileSync(path.join(p.repoPath, 'my-notes.txt'), 'do not lose me');
    await (await startTask(p.ctx, 'T-02', 'ai', mock)).done;
    await mergeTask(p.ctx, 'T-02', { confirmed: true });
    expect(fs.readFileSync(path.join(p.repoPath, 'my-notes.txt'), 'utf8')).toBe('do not lose me');
    expect(fs.existsSync(path.join(p.repoPath, 'src', 't-02.txt'))).toBe(false);
    expect((await syncSprint(p.ctx, 'S1')).localCopy).toEqual({ updated: false, skipped: expect.stringContaining('not committed') });

    // On another branch: no silent branch switch.
    fs.rmSync(path.join(p.repoPath, 'my-notes.txt'));
    await p.git(p.repoPath, 'checkout', '-q', '-b', 'my-experiment');
    expect((await syncSprint(p.ctx, 'S1')).localCopy.skipped).toContain('my-experiment');
    expect(await p.git(p.repoPath, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('my-experiment');

    // Back on a clean base branch it catches up.
    await p.git(p.repoPath, 'checkout', '-q', 'main');
    expect((await syncSprint(p.ctx, 'S1')).localCopy).toEqual({ updated: true, skipped: null });
    expect(fs.existsSync(path.join(p.repoPath, 'src', 't-02.txt'))).toBe(true);
  });

  it('confirms a merge even when the host does not report the merge commit', async () => {
    const p = await createTestProject();
    p.github.options.hideMergeCommit = true;
    await (await startTask(p.ctx, 'T-01', 'ai', mock)).done;
    const merged = await mergeTask(p.ctx, 'T-01', { confirmed: true });
    expect(merged.status).toBe('MERGED');
    expect(merged.pr!.mergeCommitSha).toBeNull();
    expect(statuses(p)['T-02']).toBe('READY');
  });

  it('a pull request merged on the host is picked up by sync', async () => {
    const p = await createTestProject();
    const record = await (await startTask(p.ctx, 'T-01', 'ai', mock)).done;
    const quiet = await syncSprint(p.ctx, 'S1');
    expect(quiet.changes).toEqual([]);
    await p.github.mergePullRequest(repo, 1, record.commit!);
    const report = await syncSprint(p.ctx, 'S1');
    expect(report.changes).toEqual([{ taskId: 'T-01', from: 'AWAITING_REVIEW', to: 'MERGED', note: expect.stringContaining('#1') }]);
    expect(report.unlocked).toEqual(['T-02', 'T-03']);
    expect(report.sprintDone).toBe(false);
  });

  it('sync unlocks only tasks whose dependencies are all merged', async () => {
    const p = await createTestProject();
    await deliver(p, 'T-01');
    const { started } = await startAllReady(p.ctx, 'S1', mock);
    await Promise.all(started.map((h) => h.done));
    startSprintLater(p);
    await mergeTask(p.ctx, 'T-02', { confirmed: true });
    expect(statuses(p)['T-04']).not.toBe('READY');
    await mergeTask(p.ctx, 'T-03', { confirmed: true });
    startSprint(p.ctx, 'S2');
    expect(statuses(p)['T-04']).toBe('READY');
  });

  it('a pull request closed without merging fails the task', async () => {
    const p = await createTestProject();
    await (await startTask(p.ctx, 'T-01', 'ai', mock)).done;
    await p.github.closePullRequest(repo, 1);
    const report = await syncSprint(p.ctx, 'S1');
    expect(report.changes[0]).toMatchObject({ taskId: 'T-01', to: 'FAILED' });
    expect(p.ctx.store.read().tasks['T-01']!.failure!.kind).toBe('pr_closed');
  });

  it('refuses to merge a task that is not in review', async () => {
    const p = await createTestProject();
    expect(await errorCode(() => mergeTask(p.ctx, 'T-01', { confirmed: true }))).toBe('MERGE_REFUSED');
    await (await startTask(p.ctx, 'T-01', 'ai', { ...mock, runnerOptions: { behavior: 'fail' } })).done;
    expect(await errorCode(() => mergeTask(p.ctx, 'T-01', { confirmed: true }))).toBe('MERGE_REFUSED');
    const review = await getReview(p.ctx, 'T-01');
    expect(review.canMerge).toBe(false);
    expect(review.mergeBlockers.join(' ')).toContain('not waiting for review');
  });

  it('refuses to merge when checks on the host are failing or the pull request changed after verification', async () => {
    const p = await createTestProject();
    const record = await (await startTask(p.ctx, 'T-01', 'ai', mock)).done;
    p.github.options.checks = 'failing';
    expect(await errorCode(() => mergeTask(p.ctx, 'T-01', { confirmed: true }))).toBe('MERGE_REFUSED');
    p.github.options.checks = 'none';
    // Someone pushes an extra, unverified commit to the task branch.
    fs.writeFileSync(path.join(record.worktree!, 'src', 't-01.txt'), 'changed after verification');
    await p.git(record.worktree!, 'commit', '-am', 'sneaky');
    await p.git(record.worktree!, 'push', 'origin', 'task/T-01');
    expect(await errorCode(() => mergeTask(p.ctx, 'T-01', { confirmed: true }))).toBe('MERGE_REFUSED');
    expect(statuses(p)['T-01']).toBe('AWAITING_REVIEW');
    await syncSprint(p.ctx, 'S1');
    expect(p.ctx.store.read().tasks['T-01']!.needsAttention).toContain('new commits');
  });

  it('reports a merge conflict instead of resolving it', async () => {
    const p = await createTestProject();
    await (await startTask(p.ctx, 'T-01', 'ai', mock)).done;
    // Meanwhile the base branch gets a conflicting change to the same file.
    const other = path.join(p.workspace, 'other');
    await p.git(p.workspace, 'clone', p.ctx.project.repo.cloneUrl, other);
    fs.writeFileSync(path.join(other, 'verify.js'), '// a different verify script\n');
    await p.git(other, 'add', '-A');
    await p.git(other, 'commit', '-m', 'conflicting change on main');
    await p.git(other, 'push', 'origin', 'main');
    const mainBefore = await p.git(other, 'rev-parse', 'HEAD');

    let message = '';
    try {
      await mergeTask(p.ctx, 'T-01', { confirmed: true });
    } catch (e) {
      expect(e).toBeInstanceOf(UserError);
      expect((e as UserError).code).toBe('MERGE_CONFLICT');
      message = (e as UserError).message;
    }
    expect(message).toContain('conflicts with main');
    const record = p.ctx.store.read().tasks['T-01']!;
    expect(record.status).toBe('AWAITING_REVIEW');
    expect(record.needsAttention).toContain('conflicts');
    await p.git(other, 'fetch', 'origin');
    expect(await p.git(other, 'rev-parse', 'origin/main')).toBe(mainBefore); // nothing was merged or rewritten
    expect(statuses(p)['T-02']).toBe('BLOCKED');
  });
});

function startSprintLater(_p: TestProject) {
  /* S2 is started explicitly inside the test once S1 is complete. */
}

describe('developer-assigned tasks', () => {
  const repo = { owner: 'demo', name: 'app' };

  async function developerPushes(p: TestProject, taskId: string, files: Record<string, string>) {
    const dev = path.join(p.workspace, `dev-${taskId}`);
    if (!fs.existsSync(dev)) {
      await p.git(p.workspace, 'clone', p.ctx.project.repo.cloneUrl, dev);
      await p.git(dev, 'checkout', '-b', `task/${taskId}`);
    }
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dev, file)), { recursive: true });
      fs.writeFileSync(path.join(dev, file), content);
    }
    await p.git(dev, 'add', '-A');
    await p.git(dev, 'commit', '-m', `${taskId} by a developer`);
    await p.git(dev, 'push', 'origin', `task/${taskId}`);
    return dev;
  }

  it('no agent starts; the pull request is found by branch name, verified, reviewed and merged', async () => {
    const p = await createTestProject();
    await deliver(p, 'T-01');
    const { record } = await startTask(p.ctx, 'T-02', 'developer');
    expect(record).toMatchObject({ status: 'ASSIGNED_TO_DEVELOPER', assignee: 'developer', branch: 'task/T-02', tool: null, worktree: null });
    expect(fs.existsSync(path.join(p.ctx.project.worktreesPath, 'T-02'))).toBe(false);

    // Nothing pushed yet: sync changes nothing.
    expect((await syncSprint(p.ctx, 'S1')).changes).toEqual([]);
    expect(statuses(p)['T-02']).toBe('ASSIGNED_TO_DEVELOPER');

    await developerPushes(p, 'T-02', { 'src/t-02.txt': 'written by a person\n' });
    // Pushed but no pull request yet: still waiting.
    await syncSprint(p.ctx, 'S1');
    expect(statuses(p)['T-02']).toBe('ASSIGNED_TO_DEVELOPER');

    await p.github.createPullRequest(repo, { head: 'task/T-02', base: 'main', title: 'T-02 by hand', body: '' });
    const report = await syncSprint(p.ctx, 'S1');
    expect(report.changes).toEqual([{ taskId: 'T-02', from: 'ASSIGNED_TO_DEVELOPER', to: 'AWAITING_REVIEW', note: expect.stringContaining('verified') }]);
    const inReview = p.ctx.store.read().tasks['T-02']!;
    expect(inReview.pr!.number).toBe(2);
    expect(inReview.verification).toMatchObject({ passed: true, changedFiles: ['src/t-02.txt'] });
    expect((await getReview(p.ctx, 'T-02')).diff).toContain('written by a person');

    const merged = await mergeTask(p.ctx, 'T-02', { confirmed: true });
    expect(merged.status).toBe('MERGED');
    expect(statuses(p)['T-04']).toBe('PENDING');
  });

  it('a developer pull request that fails the checks stays with the developer until it is fixed', async () => {
    const p = await createTestProject();
    await deliver(p, 'T-01');
    await startTask(p.ctx, 'T-02', 'developer');
    await developerPushes(p, 'T-02', { 'src/t-02.txt': 'ok\n', 'unrelated/extra.txt': 'not declared\n' });
    await p.github.createPullRequest(repo, { head: 'task/T-02', base: 'main', title: 'T-02', body: '' });
    await syncSprint(p.ctx, 'S1');
    const record = p.ctx.store.read().tasks['T-02']!;
    expect(record.status).toBe('ASSIGNED_TO_DEVELOPER');
    expect(record.verification).toMatchObject({ passed: false, failureKind: 'scope_violation', outOfScopeFiles: ['unrelated/extra.txt'] });
    expect(record.needsAttention).toContain('does not pass the checks');
    expect(await errorCode(() => mergeTask(p.ctx, 'T-02', { confirmed: true }))).toBe('MERGE_REFUSED');

    const dev = path.join(p.workspace, 'dev-T-02');
    await p.git(dev, 'rm', '-q', 'unrelated/extra.txt');
    await developerPushes(p, 'T-02', {});
    const report = await syncSprint(p.ctx, 'S1');
    expect(report.changes[0]).toMatchObject({ taskId: 'T-02', to: 'AWAITING_REVIEW' });
  });

  it('practice mode: a pushed task branch counts as an opened pull request', async () => {
    const p = await createTestProject();
    p.github.options.autoPullRequests = true;
    await deliver(p, 'T-01');
    await startTask(p.ctx, 'T-02', 'developer');
    expect((await syncSprint(p.ctx, 'S1')).changes).toEqual([]); // nothing pushed yet
    await developerPushes(p, 'T-02', { 'src/t-02.txt': 'by hand\n' });
    const report = await syncSprint(p.ctx, 'S1');
    expect(report.changes[0]).toMatchObject({ taskId: 'T-02', to: 'AWAITING_REVIEW' });
    // AI tasks still get their own, fully described pull request.
    await (await startTask(p.ctx, 'T-03', 'ai', mock)).done;
    expect(p.github.pullRequestBody({ owner: 'demo', name: 'app' }, p.ctx.store.read().tasks['T-03']!.pr!.number)).toContain('Acceptance criteria');
  });

  it('one AI task and one developer task run side by side in separate branches', async () => {
    const p = await createTestProject();
    await deliver(p, 'T-01');
    const ai = await startTask(p.ctx, 'T-02', 'ai', { ...mock, runnerOptions: { delayMs: 100 } });
    const dev = await startTask(p.ctx, 'T-03', 'developer');
    expect(statuses(p)).toMatchObject({ 'T-02': 'RUNNING', 'T-03': 'ASSIGNED_TO_DEVELOPER' });
    expect(dev.record.branch).toBe('task/T-03');
    await ai.done;
    await developerPushes(p, 'T-03', { 'src/t-03.txt': 'by hand\n' });
    await p.github.createPullRequest(repo, { head: 'task/T-03', base: 'main', title: 'T-03', body: '' });
    await syncSprint(p.ctx, 'S1');
    const graph = getGraph(p.ctx, 'S1');
    expect(graph.nodes.map((n) => `${n.id}:${n.status}:${n.assignee}`)).toEqual(['T-01:MERGED:ai', 'T-02:AWAITING_REVIEW:ai', 'T-03:AWAITING_REVIEW:developer']);
    expect(graph.nodes.map((n) => n.prNumber)).toEqual([1, 2, 3]);
  });
});

describe('credentials and billing during a run', () => {
  const GH = 'ghp_storedgithubtoken0000000000000000';
  const KEY = 'sk-ant-api03-storedkey000000000000';
  const STRAY = 'sk-ant-api03-straykey0000000000000';

  function fakeClaude(bin: string, dump: string) {
    return fakeExecutable(
      bin,
      'claude',
      [
        'case "$1" in',
        '  --version) echo "2.1.0 (Claude Code)"; exit 0;;',
        '  auth) echo \'{"authMethod":"claude.ai"}\'; exit 0;;',
        '  --help) echo "usage"; exit 0;;',
        'esac',
        'cat > /dev/null',
        `env > "${dump}/env.txt"`,
        `printf '%s\\n' "$@" > "${dump}/args.txt"`,
        'mkdir -p src && echo "real work" > src/t-01.txt && echo "// checks" > verify.js',
        `echo '{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"I found ${GH} and ${KEY} lying around"}]}}'`,
        `echo "stderr mentions ${GH}" >&2`,
        `echo '{"type":"result","subtype":"success","is_error":false,"result":"Done. Token was ${GH}","num_turns":3,"total_cost_usd":0.25,"usage":{"input_tokens":2000,"output_tokens":300}}'`,
      ].join('\n'),
    );
  }

  async function projectWithFakeClaude(billing: 'subscription' | 'api') {
    const bin = tempDir('aidp-bin-');
    const dump = tempDir('aidp-dump-');
    fakeClaude(bin, dump);
    const secrets = new MemorySecretStore({ 'github-token': GH, ...(billing === 'api' ? { 'anthropic-api-key': KEY } : {}) });
    const p = await createTestProject({
      host: 'github',
      secrets,
      env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, ANTHROPIC_API_KEY: STRAY, GH_TOKEN: GH, GITHUB_TOKEN: GH },
      settings: { codingTool: 'claude', billing: { claude: billing, codex: 'subscription' } },
    });
    return { p, dump };
  }

  it('subscription mode: a stray API key and the GitHub token never reach the agent, and no secret is written anywhere', async () => {
    const { p, dump } = await projectWithFakeClaude('subscription');
    const record = await (await startTask(p.ctx, 'T-01', 'ai')).done;
    expect(record.status, record.failure?.message).toBe('AWAITING_REVIEW');
    expect(record).toMatchObject({ tool: 'claude', model: 'sonnet', billingMode: 'subscription' });
    expect(record.usage).toMatchObject({ inputTokens: 2000, outputTokens: 300, costUsd: 0.25, costSource: 'reported', turns: 3 });

    const env = fs.readFileSync(path.join(dump, 'env.txt'), 'utf8');
    expect(env).not.toContain('ANTHROPIC_API_KEY');
    expect(env).not.toContain(STRAY);
    expect(env).not.toContain(GH);
    expect(env).not.toMatch(/^GH_TOKEN=|^GITHUB_TOKEN=/m);
    const args = fs.readFileSync(path.join(dump, 'args.txt'), 'utf8');
    expect(args).not.toContain('--max-budget-usd'); // a cost budget only applies to API billing
    expect(args).toContain('Bash(node verify.js)');

    // Logs, prompt, state file and pull request text contain no credential.
    const haystack = [
      ...fs.readdirSync(record.logs!.dir).map((f) => fs.readFileSync(path.join(record.logs!.dir, f), 'utf8')),
      fs.readFileSync(p.ctx.store.file, 'utf8'),
      p.github.pullRequestBody({ owner: 'demo', name: 'app' }, 1),
      JSON.stringify(await getReview(p.ctx, 'T-01')),
    ].join('\n');
    for (const secret of [GH, KEY, STRAY]) expect(haystack).not.toContain(secret);
    expect(haystack).toContain('[redacted]');
  });

  it('API mode: the stored key is used (not the stray one), the budget applies and the mode is recorded', async () => {
    const { p, dump } = await projectWithFakeClaude('api');
    const record = await (await startTask(p.ctx, 'T-01', 'ai')).done;
    expect(record.status, record.failure?.message).toBe('AWAITING_REVIEW');
    expect(record.billingMode).toBe('api');
    const env = fs.readFileSync(path.join(dump, 'env.txt'), 'utf8');
    expect(env).toContain(`ANTHROPIC_API_KEY=${KEY}`);
    expect(env).not.toContain(STRAY);
    expect(env).not.toContain(GH);
    expect(fs.readFileSync(path.join(dump, 'args.txt'), 'utf8')).toContain('--max-budget-usd');
    expect(fs.readFileSync(p.ctx.store.file, 'utf8')).not.toContain(KEY);
  });

  it('API mode without a stored key refuses to start instead of falling back', async () => {
    const { p } = await projectWithFakeClaude('subscription');
    p.ctx.settings.billing.claude = 'api';
    expect(await errorCode(() => startTask(p.ctx, 'T-01', 'ai'))).toBe('TOOL_NOT_READY');
    expect(p.ctx.store.read().tasks['T-01']).toBeUndefined();
  });

  it('the practice-mode setting can never switch a real project to the simulated agent', async () => {
    const { p, dump } = await projectWithFakeClaude('subscription');
    p.ctx.settings.practiceMode = true; // toggled in the UI while a real project is running
    const record = await (await startTask(p.ctx, 'T-01', 'ai')).done;
    expect(record.tool).toBe('claude');
    expect(record.status, record.failure?.message).toBe('AWAITING_REVIEW');
    expect(fs.existsSync(path.join(dump, 'args.txt'))).toBe(true); // the real tool was started
    expect(p.github.pullRequestBody({ owner: 'demo', name: 'app' }, 1)).not.toContain('Simulated run');
  });

  it('a practice project always uses the simulated agent, whatever the settings say', async () => {
    const p = await createTestProject({ settings: { practiceMode: false, codingTool: 'claude' } });
    const record = await (await startTask(p.ctx, 'T-01', 'ai', { runner: 'claude' })).done;
    expect(record).toMatchObject({ tool: 'mock', billingMode: 'none', status: 'AWAITING_REVIEW' });
  });

  it('fails the task with the tool\'s own reason when the login has expired, even though the tool exits cleanly', async () => {
    const bin = tempDir('aidp-bin-');
    fakeExecutable(
      bin,
      'claude',
      [
        'case "$1" in --version) echo "2.1.0 (Claude Code)"; exit 0;; auth) echo \'{"loggedIn":true,"authMethod":"claude.ai"}\'; exit 0;; --help) echo usage; exit 0;; esac',
        'cat > /dev/null',
        `echo '{"type":"result","subtype":"success","is_error":true,"result":"Failed to authenticate: this login reached its time limit. Run claude auth login to sign in again","num_turns":1,"total_cost_usd":0,"usage":{"input_tokens":0,"output_tokens":0}}'`,
      ].join('\n'),
    );
    const p = await createTestProject({ host: 'github', env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` }, settings: { codingTool: 'claude' } });
    const record = await (await startTask(p.ctx, 'T-01', 'ai')).done;
    expect(record.status).toBe('FAILED');
    expect(record.failure).toMatchObject({ kind: 'agent_failed' });
    expect(record.failure!.message).toContain('Failed to authenticate');
    expect(record.pr).toBeNull();
  });

  it('refuses to start when the selected tool is not installed', async () => {
    const p = await createTestProject({ host: 'github', env: { PATH: systemPath() }, settings: { codingTool: 'codex' } });
    expect(await errorCode(() => startTask(p.ctx, 'T-01', 'ai'))).toBe('TOOL_NOT_READY');
  });
});
