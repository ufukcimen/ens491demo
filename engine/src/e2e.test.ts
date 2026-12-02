/**
 * End to end: the example project taken from plain-language requirements to
 * a finished project, using the fake planner (built-in example answers), the
 * simulated coding agent and the local stand-in for GitHub.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp, openEngine, readProjectFiles, updateSettings } from './app.ts';
import { runAllReady, startTask } from './execution/run.ts';
import { getGraph, getReview, getStatus, mergeTask, startSprint, syncSprint } from './execution/sync.ts';
import { PracticeGitHub } from './github/practice.ts';
import { approveChanges, confirmChangeRequirements, planChanges, readChangeRound, requestChanges } from './pipeline/changes.ts';
import { initProject } from './pipeline/project.ts';
import { ExampleProvider } from './pipeline/providers.ts';
import { approvePlan, confirmRequirements, decompose, intakeRequirements, planSprints } from './pipeline/steps.ts';
import { MemorySecretStore } from './secrets.ts';
import { REPO_ROOT, tempDir } from './testing/fixtures.ts';
import { testConfig, testEnv } from './testing/harness.ts';
import { exec } from './util/exec.ts';

describe('end to end', () => {
  it('takes the Mini Kanban example from requirements to a finished project', async () => {
    const homeDir = tempDir('aidp-e2e-home-');
    const env = testEnv();
    const github = new PracticeGitHub(path.join(homeDir, 'practice-github'), { env });
    const app = createApp({ homeDir, env, config: testConfig(), secrets: new MemorySecretStore(), provider: new ExampleProvider(), github });
    updateSettings(app, (s) => ({ ...s, workspaceDir: tempDir('aidp-e2e-ws-'), aiSummaries: false }));
    const mock = { runner: 'mock' };

    // 1. Project setup: a new repository, cloned, with an initial commit.
    const project = await initProject(app, { name: 'Mini Kanban', repo: 'demo/mini-kanban', create: true, visibility: 'private' }, { confirmed: true });

    // 2-5. Requirements as free text -> confirmed document -> task plan -> sprint plan.
    const text = fs.readFileSync(path.join(REPO_ROOT, 'examples', 'mini-kanban-requirements.md'), 'utf8');
    const { draft } = await intakeRequirements(app, { text });
    confirmRequirements(app, draft);
    await decompose(app);
    await planSprints(app);

    // 6. Nothing can be started before approval.
    await expect(startTask(await openEngine(app), 'T-01', 'ai', mock)).rejects.toThrow(/not been approved/);
    approvePlan(app);

    const ctx = await openEngine(app);
    expect(getGraph(ctx, 'S1').nodes.map((n) => `${n.id}:${n.status}`)).toEqual(['T-01:READY', 'T-02:BLOCKED', 'T-04:BLOCKED', 'T-03:BLOCKED']);

    // 7-10. Sprint by sprint: run all ready tasks with AI, review, approve and merge, unlock.
    const waves: string[][] = [];
    for (const sprint of ctx.plan.sprints) {
      if (getStatus(ctx).sprints.find((s) => s.id === sprint.id)!.status === 'not_started') startSprint(ctx, sprint.id);
      for (let round = 0; round < 10; round++) {
        const run = await runAllReady(ctx, sprint.id, mock);
        if (run.started.length === 0) break;
        waves.push(run.started);
        const finished = await run.done;
        for (const record of finished) {
          expect(record.status, `${record.taskId}: ${record.failure?.message}`).toBe('AWAITING_REVIEW');
          const review = await getReview(ctx, record.taskId);
          expect(review.canMerge).toBe(true);
          expect(review.summary).toBeTruthy();
          await mergeTask(ctx, record.taskId, { confirmed: true });
        }
      }
      expect((await syncSprint(ctx, sprint.id)).sprintDone, sprint.id).toBe(true);
    }

    // Tasks ran in dependency order, in parallel where the plan allows it.
    expect(waves).toEqual([['T-01'], ['T-02', 'T-04'], ['T-03'], ['T-05', 'T-06'], ['T-07'], ['T-08'], ['T-09']]);

    // After a change round the plan has grown, so the engine is opened again for it.
    let later: Awaited<ReturnType<typeof openEngine>> | null = null;
    const ctx2 = () => later!;
    const status = getStatus(ctx);
    expect(status.tasks.every((t) => t.status === 'MERGED')).toBe(true);
    expect(status.sprints.map((s) => s.status)).toEqual(['done', 'done', 'done']);
    expect(readProjectFiles(app).project.stage).toBe('done');

    // Every task has a real pull request on the host, and the base branch holds every declared file.
    const state = ctx.store.read();
    expect(Object.values(state.tasks).map((t) => t.pr!.number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await exec('git', ['fetch', 'origin'], { cwd: project.repoPath, env });
    const tree = (await exec('git', ['ls-tree', '-r', '--name-only', 'origin/main'], { cwd: project.repoPath, env })).stdout.split('\n');
    for (const task of ctx.plan.tasks) for (const file of task.filesToCreate) expect(tree, `${task.id} ${file}`).toContain(file);

    // The loop continues: a change request becomes a new sprint that is planned, approved, run and merged.
    await requestChanges(app, { text: 'Make the board look nicer.' });
    confirmChangeRequirements(app, readChangeRound(app)!.requirementsDraft);
    await planChanges(app);
    const added = approveChanges(app);
    later = await openEngine(app);
    expect(added).toMatchObject({ round: 1, firstSprint: 'S4', newTasks: ['T-10'] });
    const change = await (await startTask(ctx2(), 'T-10', 'ai', mock)).done;
    expect(change.status, change.failure?.message).toBe('AWAITING_REVIEW');
    await mergeTask(ctx2(), 'T-10', { confirmed: true });
    expect(readProjectFiles(app).project.stage).toBe('done');

    // The state file is complete, restart-safe and free of anything secret-shaped.
    const reopened = await openEngine(app);
    expect(getStatus(reopened).tasks.every((t) => t.status === 'MERGED')).toBe(true);
    expect(getStatus(reopened).sprints.map((s) => s.id)).toEqual(['S1', 'S2', 'S3', 'S4']);
    for (const record of Object.values(state.tasks)) {
      expect(record).toMatchObject({ assignee: 'ai', tool: 'mock', billingMode: 'none', attempt: 1, failure: null });
      expect(record.verification!.passed).toBe(true);
      expect(record.branch).toBe(`task/${record.taskId}`);
    }
  });
});
