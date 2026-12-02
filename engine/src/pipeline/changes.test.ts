import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp, openEngine, readProjectFiles, updateSettings, type App } from '../app.ts';
import { PlanValidationError, UserError } from '../errors.ts';
import { startTask } from '../execution/run.ts';
import { getGraph, getStatus, mergeTask } from '../execution/sync.ts';
import { PracticeGitHub } from '../github/practice.ts';
import type { RawSprintPlan, RawTaskPlan, RequirementsDoc } from '../schemas.ts';
import { MemorySecretStore } from '../secrets.ts';
import { task, tempDir } from '../testing/fixtures.ts';
import { testConfig, testEnv } from '../testing/harness.ts';
import { approveChanges, checkChangePlan, confirmChangeRequirements, discardChanges, finishedRounds, planChanges, readChangeRound, requestChanges } from './changes.ts';
import { PlanningError } from './planner.ts';
import { initProject } from './project.ts';
import { ScriptedProvider, type TextRequest } from './providers.ts';
import { approvePlan, confirmRequirements, decompose, planSprints } from './steps.ts';

const json = (v: unknown) => JSON.stringify(v);
const payloadOf = (request: TextRequest) => JSON.parse(/<input>\n([\s\S]*?)\n<\/input>/.exec(request.input)![1]!) as Record<string, any>;

const requirements: RequirementsDoc = {
  schemaVersion: 1,
  projectSummary: 'A tiny product.',
  requirements: [
    { id: 'R-1', text: 'It can be verified.', priority: 'must' },
    { id: 'R-2', text: 'It has a feature.', priority: 'must' },
  ],
  assumptions: ['Single user.'],
  preferredStack: null,
};
const taskPlan: RawTaskPlan = {
  schemaVersion: 1,
  verificationCommand: 'node verify.js',
  setupCommand: null,
  tasks: [task('T-01', { requirementIds: ['R-1'], filesToCreate: ['verify.js'] }), task('T-02', { requirementIds: ['R-2'], dependencies: ['T-01'] })],
};
const sprintPlan: RawSprintPlan = { schemaVersion: 1, sprints: [{ id: 'S1', goal: 'It works.', taskIds: ['T-01', 'T-02'], waves: [['T-01'], ['T-02']] }] };

/** A provider whose answers for change rounds are set by each test. */
function setup() {
  const answers: { requirements: (string | Error)[]; decomposition: (string | Error)[]; sprintPlanning: (string | Error)[] } = { requirements: [], decomposition: [], sprintPlanning: [] };
  const provider = new ScriptedProvider((request) => {
    const payload = payloadOf(request);
    const isChange = payload.existingRequirements || payload.existingPlan || payload.existingSprintIds;
    if (!isChange) return json({ requirements, decomposition: taskPlan, sprintPlanning: sprintPlan, summary: {} }[request.purpose]);
    const next = answers[request.purpose as 'requirements'].shift();
    return next ?? new Error(`no scripted answer for ${request.purpose}`);
  });
  const homeDir = tempDir('aidp-chg-home-');
  const env = testEnv();
  const app = createApp({ homeDir, env, config: testConfig(), secrets: new MemorySecretStore(), provider, github: new PracticeGitHub(path.join(homeDir, 'practice-github'), { env }) });
  updateSettings(app, (s) => ({ ...s, workspaceDir: tempDir('aidp-chg-ws-'), aiSummaries: false, repairAttempts: 1 }));
  return { app, provider, answers };
}

async function plannedProject(app: App) {
  await initProject(app, { name: 'Tiny', repo: 'demo/tiny', create: true }, { confirmed: true });
  confirmRequirements(app, requirements);
  await decompose(app);
  await planSprints(app);
  approvePlan(app);
}

async function deliver(app: App, taskId: string) {
  const ctx = await openEngine(app);
  const record = await (await startTask(ctx, taskId, 'ai', { runner: 'mock' })).done;
  expect(record.status, `${taskId}: ${record.failure?.message}`).toBe('AWAITING_REVIEW');
  return mergeTask(ctx, taskId, { confirmed: true });
}

async function code(fn: () => Promise<unknown> | unknown): Promise<string> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof UserError) return e.code;
    throw e;
  }
  return 'NO_ERROR';
}

const round1Requirements: RequirementsDoc = {
  schemaVersion: 1,
  projectSummary: 'Make the page nicer.',
  requirements: [{ id: 'R-3', text: 'The list is shown as a table with aligned amounts.', priority: 'should' }],
  assumptions: ['"Nicer" means a clearer layout.'],
  preferredStack: null,
};
const round1Tasks: RawTaskPlan = {
  schemaVersion: 1,
  verificationCommand: 'node verify.js',
  setupCommand: null,
  tasks: [
    task('T-03', { requirementIds: ['R-3'], filesToCreate: [], filesToModify: ['README.md'] }),
    task('T-04', { requirementIds: ['R-3'], dependencies: ['T-03'], filesToCreate: ['src/table.txt'] }),
  ],
};
const round1Sprints: RawSprintPlan = { schemaVersion: 1, sprints: [{ id: 'S2', goal: 'The page is nicer.', taskIds: ['T-03', 'T-04'], waves: [['T-03'], ['T-04']] }] };

describe('change rounds: the development loop after a project is finished', () => {
  it('cannot be requested before the project is finished', async () => {
    const { app } = setup();
    await plannedProject(app);
    expect(await code(() => requestChanges(app, { text: 'Make it nicer.' }))).toBe('PROJECT_NOT_FINISHED');
    await deliver(app, 'T-01');
    expect(await code(() => requestChanges(app, { text: 'Make it nicer.' }))).toBe('PROJECT_NOT_FINISHED');
    expect(readChangeRound(app)).toBeNull();
  });

  it('request -> confirmed requirements -> new tasks and sprints -> approval appends them -> they run -> finished again -> next round', async () => {
    const { app, provider, answers } = setup();
    await plannedProject(app);
    await deliver(app, 'T-01');
    await deliver(app, 'T-02');
    expect(readProjectFiles(app).project.stage).toBe('done');

    // 1. The request becomes new, numbered requirements. A reused ID is sent back for repair, never renumbered in code.
    const reused = { ...round1Requirements, requirements: [{ ...round1Requirements.requirements[0]!, id: 'R-1' }] };
    answers.requirements.push(json(reused), json(round1Requirements));
    const before = provider.requests.length;
    const draft = await requestChanges(app, { text: 'The page is ugly. Make the list a table.' });
    expect(draft.attempts).toBe(2);
    const first = payloadOf(provider.requests[before]!);
    expect(first).toMatchObject({ userText: 'The page is ugly. Make the list a table.', nextRequirementId: 'R-3', existingSummary: 'A tiny product.' });
    expect(first.existingRequirements.map((r: { id: string }) => r.id)).toEqual(['R-1', 'R-2']);
    expect(first.existingRepository.fileTree).toEqual(expect.arrayContaining(['verify.js', 'src/t-02.txt']));
    expect(provider.requests[before + 1]!.input).toContain('[REQUIREMENT_ID_TAKEN]');
    expect(readChangeRound(app)).toMatchObject({ number: 1, requirements: null, requirementsDraft: { requirements: [{ id: 'R-3' }] } });

    // 2. Nothing is planned from a draft; the user confirms first.
    expect(await code(() => planChanges(app))).toBe('REQUIREMENTS_NOT_CONFIRMED');
    expect(() => confirmChangeRequirements(app, reused)).toThrow(PlanValidationError);
    confirmChangeRequirements(app, round1Requirements);

    // 3. New tasks and sprints. A plan that changes the verification command is rejected and repaired.
    answers.decomposition.push(json({ ...round1Tasks, verificationCommand: 'npm test' }), json(round1Tasks));
    answers.sprintPlanning.push(json(round1Sprints));
    const taskRequestIndex = provider.requests.length;
    await planChanges(app);
    const decompositionPayload = payloadOf(provider.requests[taskRequestIndex]!);
    expect(decompositionPayload).toMatchObject({ nextTaskId: 'T-03', existingPlan: { verificationCommand: 'node verify.js', setupCommand: null } });
    expect(decompositionPayload.requirements.requirements.map((r: { id: string }) => r.id)).toEqual(['R-3']); // only the new requirements
    expect(provider.requests[taskRequestIndex + 1]!.input).toContain('[COMMAND_CHANGED]');
    expect(payloadOf(provider.requests.at(-1)!)).toMatchObject({ nextSprintId: 'S2', existingSprintIds: ['S1'] });

    // The approved plan is untouched while the round is being prepared, and edits are validated against the whole.
    expect(readProjectFiles(app).taskPlan!.tasks.map((t) => t.id)).toEqual(['T-01', 'T-02']);
    expect(getStatus(await openEngine(app)).sprints.map((s) => s.id)).toEqual(['S1']);
    const withOldTask = { schemaVersion: 1, sprints: [{ id: 'S2', goal: 'x', taskIds: ['T-03', 'T-04', 'T-02'], waves: [['T-03'], ['T-04', 'T-02']] }] };
    expect(checkChangePlan(app, round1Tasks, withOldTask).map((i) => i.code)).toContain('TASK_ALREADY_PLANNED');
    const uncovered = { ...round1Tasks, tasks: round1Tasks.tasks.map((t) => ({ ...t, requirementIds: [] })) };
    expect(checkChangePlan(app, uncovered, round1Sprints).map((i) => i.code)).toContain('UNCOVERED_REQUIREMENT');
    const cyclic = { ...round1Tasks, tasks: [{ ...round1Tasks.tasks[0]!, dependencies: ['T-04'] }, round1Tasks.tasks[1]!] };
    expect(checkChangePlan(app, cyclic, round1Sprints).map((i) => i.code)).toContain('DEPENDENCY_CYCLE');
    expect(checkChangePlan(app, round1Tasks, round1Sprints)).toEqual([]);

    // 4. Approval appends the round and makes its first sprint startable.
    const approval = approveChanges(app);
    expect(approval).toEqual({ round: 1, firstSprint: 'S2', newTasks: ['T-03', 'T-04'] });
    const files = readProjectFiles(app);
    expect(files.project.stage).toBe('approved');
    expect(files.requirements!.requirements.map((r) => r.id)).toEqual(['R-1', 'R-2', 'R-3']);
    expect(files.requirements!.assumptions).toEqual(['Single user.', '"Nicer" means a clearer layout.']);
    expect(files.taskPlan!.tasks.map((t) => t.id)).toEqual(['T-01', 'T-02', 'T-03', 'T-04']);
    expect(files.sprintPlan!.sprints.map((s) => s.id)).toEqual(['S1', 'S2']);
    expect(readChangeRound(app)).toBeNull();
    expect(finishedRounds(app, 'tiny')).toBe(1);

    // 5. The new sprint runs like any other: earlier work stays merged, dependencies still gate.
    const ctx = await openEngine(app);
    expect(getGraph(ctx, 'S1').nodes.map((n) => n.status)).toEqual(['MERGED', 'MERGED']);
    expect(getGraph(ctx, 'S2').nodes.map((n) => `${n.id}:${n.status}`)).toEqual(['T-03:READY', 'T-04:BLOCKED']);
    expect(await code(() => requestChanges(app, { text: 'More.' }))).toBe('PROJECT_NOT_FINISHED');
    await deliver(app, 'T-03');
    await deliver(app, 'T-04');
    expect(readProjectFiles(app).project.stage).toBe('done');
    expect(getStatus(await openEngine(app)).sprints.map((s) => `${s.id}:${s.status}`)).toEqual(['S1:done', 'S2:done']);

    // 6. And again: the loop has no end. IDs keep counting.
    answers.requirements.push(json({ ...round1Requirements, requirements: [{ id: 'R-4', text: 'There is a dark mode.', priority: 'could' }] }));
    await requestChanges(app, { text: 'Add a dark mode.' });
    expect(payloadOf(provider.requests.at(-1)!)).toMatchObject({ nextRequirementId: 'R-4' });
    expect(readChangeRound(app)!.number).toBe(2);
    confirmChangeRequirements(app, readChangeRound(app)!.requirementsDraft);
    answers.decomposition.push(json({ ...round1Tasks, tasks: [task('T-05', { requirementIds: ['R-4'], filesToCreate: ['src/dark.txt'] })] }));
    answers.sprintPlanning.push(json({ schemaVersion: 1, sprints: [{ id: 'S3', goal: 'Dark mode.', taskIds: ['T-05'], waves: [['T-05']] }] }));
    await planChanges(app);
    expect(approveChanges(app)).toMatchObject({ round: 2, firstSprint: 'S3' });
    await deliver(app, 'T-05');
    expect(readProjectFiles(app).project.stage).toBe('done');
  }, 120_000);

  it('a round can be discarded, and an invalid round is never appended', async () => {
    const { app, answers } = setup();
    await plannedProject(app);
    await deliver(app, 'T-01');
    await deliver(app, 'T-02');
    const hashBefore = (await openEngine(app)).planHash;

    // The planner keeps returning a task ID that already exists: the step stops, nothing is saved.
    answers.requirements.push(json(round1Requirements));
    await requestChanges(app, { text: 'Make it nicer.' });
    confirmChangeRequirements(app, round1Requirements);
    const clash = json({ ...round1Tasks, tasks: [task('T-02', { requirementIds: ['R-3'] })] });
    answers.decomposition.push(clash, clash);
    await expect(planChanges(app)).rejects.toBeInstanceOf(PlanningError);
    expect(readChangeRound(app)).toMatchObject({ taskPlan: null, sprintPlan: null });
    expect(await code(() => approveChanges(app))).toBe('NO_PLAN');

    discardChanges(app);
    expect(readChangeRound(app)).toBeNull();
    const ctx = await openEngine(app);
    expect(ctx.planHash).toBe(hashBefore);
    expect(readProjectFiles(app).project.stage).toBe('done');
    expect(finishedRounds(app, 'tiny')).toBe(0);
  }, 60_000);
});
