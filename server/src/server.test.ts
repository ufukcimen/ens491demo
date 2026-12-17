import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, updateSettings, type App } from '../../engine/src/app.ts';
import { MemorySecretStore } from '../../engine/src/secrets.ts';
import { tempDir } from '../../engine/src/testing/fixtures.ts';
import { testConfig, testEnv } from '../../engine/src/testing/harness.ts';
import { isWindows } from '../../engine/src/util/windows.ts';
import { createApiServer } from './server.ts';

let server: http.Server;
let base: string;
let app: App;

async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  // Like the web UI: every state-changing request is JSON, even when it carries no data.
  const payload = body !== undefined ? body : method === 'GET' ? undefined : {};
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  });
  return { status: res.status, data: (await res.json()) as any };
}

async function job(path: string, body: unknown = {}) {
  const started = await api('POST', path, body);
  expect(started.status, JSON.stringify(started.data)).toBe(200);
  for (let i = 0; i < 400; i++) {
    const j = (await api('GET', `/api/jobs/${started.data.id}`)).data;
    if (j.status !== 'running') return j;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('job did not finish');
}

async function waitForStatus(taskId: string, wanted: string) {
  for (let i = 0; i < 400; i++) {
    const { data } = await api('GET', `/api/tasks/${taskId}`);
    if (data.view.status === wanted) return data;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`${taskId} did not reach ${wanted}`);
}

beforeAll(async () => {
  app = createApp({ homeDir: tempDir('aidp-srv-home-'), env: testEnv(), config: testConfig(), secrets: new MemorySecretStore() });
  updateSettings(app, (s) => ({ ...s, workspaceDir: tempDir('aidp-srv-ws-'), practiceMode: true }));
  server = createApiServer(app, { port: 0 });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('local HTTP API', () => {
  it('only answers local, same-origin JSON requests', async () => {
    const rebinding = await new Promise<number>((resolve) => {
      const { port } = server.address() as AddressInfo;
      http.get({ host: '127.0.0.1', port, path: '/api/app', headers: { Host: 'evil.example' } }, (res) => resolve(res.statusCode ?? 0));
    });
    expect(rebinding).toBe(403);
    expect((await api('PUT', '/api/settings', { concurrency: 3 }, { Origin: 'https://evil.example' })).status).toBe(403);
    const form = await fetch(`${base}/api/plan/approve`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    expect(form.status).toBe(415);
    expect((await api('GET', '/api/nope')).status).toBe(404);
    expect((server.address() as AddressInfo).address).toBe('127.0.0.1');
  });

  it('stores secrets but never returns them', async () => {
    const token = 'ghp_servertesttoken00000000000000000000';
    expect((await api('POST', '/api/secrets/github-token', { value: token })).data).toEqual({ stored: true });
    const view = await api('GET', '/api/app');
    expect(view.data.secrets['github-token']).toBe(true);
    expect(JSON.stringify(view.data)).not.toContain(token);
    expect((await api('POST', '/api/secrets/github-token', { value: 'two words' })).status).toBe(400);
    expect((await api('DELETE', '/api/secrets/github-token')).data).toEqual({ stored: false });
    expect((await api('POST', '/api/secrets/other', { value: 'x' })).status).toBe(400);
  });

  it('validates settings and refuses to install without confirmation', async () => {
    expect((await api('PUT', '/api/settings', { uiMode: 'expert', concurrency: 2 })).data).toMatchObject({ uiMode: 'expert', concurrency: 2 });
    expect((await api('PUT', '/api/settings', { concurrency: 99 })).status).toBe(400);
    expect((await api('PUT', '/api/settings', { models: { claude: { coding: 'made-up' } } })).status).toBe(400);
    const refused = await api('POST', '/api/tools/claude/install', {});
    expect(refused.status).toBe(400);
    expect(refused.data.error.code).toBe('CONFIRMATION_REQUIRED');
    expect(refused.data.error.details.command).toMatch(isWindows ? /^(winget install --id Anthropic\.ClaudeCode|npm install -g @anthropic-ai\/claude-code)/ : /https:\/\/claude\.ai\/install\.sh/);
    expect((await api('GET', '/api/doctor')).data.tools.map((t: any) => t.id)).toEqual(['git', 'node', 'github', 'codex', 'claude']);
  });

  it('runs the guided flow end to end through the API (practice mode)', async () => {
    const input = { name: 'Mini Kanban', repo: 'me/mini-kanban', create: true, visibility: 'private' };
    const preview = await api('POST', '/api/projects/preview', input);
    expect(preview.data).toMatchObject({ action: 'create', host: 'practice', visibility: 'private' });

    // Creating a repository without the confirmation is refused.
    const unconfirmed = await job('/api/projects', { input, confirmed: false });
    expect(unconfirmed).toMatchObject({ status: 'failed', error: { code: 'CONFIRMATION_REQUIRED' } });
    expect((await job('/api/projects', { input, confirmed: true })).status).toBe('done');

    const intake = await job('/api/requirements/intake', { text: 'A small kanban board.' });
    expect(intake.result.draft.requirements).toHaveLength(8);
    expect((await api('GET', '/api/app')).data.project.project.stage).toBe('set_up');
    expect((await api('PUT', '/api/requirements', { doc: intake.result.draft })).status).toBe(200);

    const plan = await job('/api/plan/generate', {});
    expect(plan.status).toBe('done');
    expect(plan.output).toContain('Creating tasks');
    let view = (await api('GET', '/api/app')).data;
    expect(view.project.project.stage).toBe('planned');
    expect(view.status.approved).toBe(false);

    // Expert editing: an invalid edit is rejected with the issues, a valid one is saved.
    const bad = structuredClone(view.project.taskPlan);
    bad.tasks[2].dependencies = ['T-08'];
    const rejected = await api('PUT', '/api/plan', { taskPlan: bad, sprintPlan: view.project.sprintPlan });
    expect(rejected.status).toBe(422);
    expect(rejected.data.error.issues.map((i: any) => i.code)).toContain('DEPENDENCY_CYCLE');
    expect((await api('POST', '/api/plan/check', { taskPlan: bad, sprintPlan: view.project.sprintPlan })).data.issues.length).toBeGreaterThan(0);

    // Nothing starts before approval.
    expect((await api('POST', '/api/tasks/T-01/start', { assignee: 'ai' })).data.error.code).toBe('PLAN_NOT_APPROVED');
    expect((await api('POST', '/api/plan/approve', {})).status).toBe(200);

    const graph = (await api('GET', '/api/sprints/S1/graph')).data;
    expect(graph.nodes.map((n: any) => `${n.id}:${n.status}`)).toEqual(['T-01:READY', 'T-02:BLOCKED', 'T-04:BLOCKED', 'T-03:BLOCKED']);
    expect(graph.nodes[1].blockReasons[0].code).toBe('DEPENDENCY_NOT_MERGED');

    const run = await api('POST', '/api/sprints/S1/run-all', {});
    expect(run.data.started).toEqual(['T-01']);
    await waitForStatus('T-01', 'AWAITING_REVIEW');
    expect((await api('GET', '/api/tasks/T-01/logs?which=stdout')).data.text).toContain('[simulated agent] finished');

    const review = (await api('GET', '/api/tasks/T-01/review')).data;
    expect(review.canMerge).toBe(true);
    expect(review.summary).toContain('simulated agent');
    expect(review.criteriaNeedingHuman.length).toBe(2);

    // The app never merges on its own: without the explicit confirmation the request is refused.
    const noConfirm = await api('POST', '/api/tasks/T-01/merge', {});
    expect(noConfirm.data.error.code).toBe('MERGE_NOT_CONFIRMED');
    expect((await api('GET', '/api/tasks/T-01')).data.view.status).toBe('AWAITING_REVIEW');
    expect((await api('POST', '/api/tasks/T-01/merge', { confirmed: true })).data.status).toBe('MERGED');

    // Two independent tasks: one with AI, one with a developer.
    expect((await api('POST', '/api/tasks/T-02/start', { assignee: 'ai' })).data.status).toBe('RUNNING');
    expect((await api('POST', '/api/tasks/T-04/start', { assignee: 'developer' })).data).toMatchObject({ status: 'ASSIGNED_TO_DEVELOPER', branch: 'task/T-04' });
    await waitForStatus('T-02', 'AWAITING_REVIEW');
    expect((await api('POST', '/api/tasks/T-02/send-back', { note: '' })).status).toBe(400);
    expect((await api('POST', '/api/tasks/T-02/send-back', { note: 'Use a transaction.' })).data.status).toBe('FAILED');
    expect((await api('POST', '/api/tasks/T-02/retry', {})).data).toMatchObject({ status: 'RUNNING', attempt: 2 });
    await waitForStatus('T-02', 'AWAITING_REVIEW');

    view = (await api('GET', '/api/app')).data;
    expect(view.status.stage).toBe('sprint_running');
    expect(view.status.sprints[0].progress).toMatchObject({ total: 4, merged: 1, awaitingReview: 1, assignedToDeveloper: 1 });
    expect((await api('POST', '/api/sprints/S2/start', {})).data.error.code).toBe('PREVIOUS_SPRINT_OPEN');
    expect((await api('GET', '/api/estimate?sprint=S1')).data).toMatchObject({ basis: 'typical_assumptions', billingMode: 'subscription' });
  }, 120_000);
});
