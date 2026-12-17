import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp, getSettings, updateSettings } from './app.ts';
import { runCli, type CliIo } from './cli.ts';
import { MemorySecretStore } from './secrets.ts';
import { REPO_ROOT, tempDir } from './testing/fixtures.ts';
import { testConfig, testEnv } from './testing/harness.ts';
import { exec } from './util/exec.ts';

function setup() {
  const app = createApp({ homeDir: tempDir('aidp-cli-home-'), env: testEnv(), config: testConfig(), secrets: new MemorySecretStore() });
  updateSettings(app, (s) => ({ ...s, workspaceDir: tempDir('aidp-cli-ws-') }));
  const output: string[] = [];
  const questions: string[] = [];
  let secretAnswer = '';
  const io: CliIo = {
    out: (t) => void output.push(t),
    err: (t) => void output.push(t),
    ask: async (q) => {
      questions.push(q);
      return 'n';
    },
    askSecret: async (q) => {
      questions.push(q);
      return secretAnswer;
    },
  };
  const run = async (...args: string[]) => {
    output.length = 0;
    const code = await runCli(args, io, app);
    return { code, text: output.join('') };
  };
  return { app, run, questions, setSecretAnswer: (v: string) => (secretAnswer = v) };
}

describe('command line', () => {
  it('starts as a program of its own and prints everything before it ends', async () => {
    const r = await exec(process.execPath, [path.join(REPO_ROOT, 'bin', 'aidp.mjs'), '--help'], { env: { ...process.env, AIDP_HOME: tempDir('aidp-cli-home-') } });
    expect(r, r.stderr).toMatchObject({ code: 0 });
    expect(r.stdout).toContain('AI Delivery Platform - command line');
    expect(r.stdout).toContain('Global options:');
  });

  it('drives the whole flow in practice mode: init, plan, approve, run, review, merge, sync', async () => {
    const { run, questions } = setup();
    expect((await run('settings', 'set', 'practiceMode', 'true')).code).toBe(0);
    expect((await run('doctor')).text).toContain('Practice mode: no GitHub account is needed');

    // Preview and declined confirmation change nothing.
    const dry = await run('init', '--name', 'Mini Kanban', '--repo', 'me/mini-kanban', '--create', '--dry-run');
    expect(dry.text).toContain('Create a new private repository me/mini-kanban');
    expect((await run('init', '--name', 'Mini Kanban', '--repo', 'me/mini-kanban', '--create')).code).toBe(1);
    expect(questions.at(-1)).toContain('Create the private repository me/mini-kanban?');
    expect((await run('projects')).text).toContain('No project yet');

    expect((await run('init', '--name', 'Mini Kanban', '--repo', 'me/mini-kanban', '--create', '--yes')).code).toBe(0);
    const reqs = await run('requirements', '--file', path.join(REPO_ROOT, 'examples', 'mini-kanban-requirements.md'), '--yes');
    expect(reqs.text).toContain('R-1 [must]');
    expect(reqs.text).toContain('Requirements confirmed');
    expect((await run('decompose')).text).toContain('T-09');
    expect((await run('plan-sprints')).text).toContain('[T-02, T-04]');

    // Nothing can be started before approval.
    const early = await run('start', '--task', 'T-01', '--assignee', 'ai');
    expect(early.code).toBe(1);
    expect(early.text).toContain('not been approved');
    expect((await run('approve')).code).toBe(0);

    expect((await run('graph', '--sprint', 'S1')).text).toMatch(/T-01\s+Ready/);
    const dryRun = await run('run', '--sprint', 'S1', '--dry-run');
    expect(dryRun.text).toContain('Would start, in this order: T-01');
    expect((await run('graph', '--sprint', 'S1')).text).toMatch(/T-01\s+Ready/); // the preview started nothing

    const started = await run('run', '--sprint', 'S1');
    expect(started.code).toBe(0);
    expect(started.text).toContain('T-01: Awaiting review');
    const review = await run('review', '--task', 'T-01');
    expect(review.text).toContain('All automatic checks passed');
    expect(review.text).toContain('Please check these yourself');

    // Merging asks a person every time.
    expect((await run('merge', '--task', 'T-01')).code).toBe(1);
    expect(questions.at(-1)).toContain('Merge pull request #1 of T-01');
    expect((await run('merge', '--task', 'T-01', '--yes')).text).toContain('Approved and merged');

    const dev = await run('start', '--task', 'T-04', '--assignee', 'developer');
    expect(dev.text).toContain('task/T-04');
    expect((await run('start', '--task', 'T-02', '--assignee', 'ai')).code).toBe(0);
    expect((await run('sync', '--sprint', 'S1')).text).toContain('Nothing has changed');
    const status = await run('status', '--sprint', 'S1');
    expect(status.text).toContain('1 of 4 tasks finished, 1 waiting for your approval, 1 with a developer');
    expect((await run('start-sprint', '--sprint', 'S2')).text).toContain('can start only after S1');
    expect((await run('estimate')).text).toContain('estimate');
  }, 120_000);

  it('reads secrets from a prompt, never from a command-line argument', async () => {
    const { app, run, setSecretAnswer, questions } = setup();
    const refused = await run('settings', 'set', 'github-token', 'ghp_typedonthecommandline0000000000000');
    expect(refused.code).toBe(1);
    expect(refused.text).toContain('never read from the command line');
    expect(await app.secrets.get('github-token')).toBeNull();

    setSecretAnswer('ghp_typedatthehiddenprompt000000000000');
    const stored = await run('settings', 'set', 'github-token');
    expect(stored.code).toBe(0);
    expect(questions.at(-1)).toContain('input is hidden');
    expect(stored.text).not.toContain('ghp_');
    expect(await app.secrets.get('github-token')).toBe('ghp_typedatthehiddenprompt000000000000');
    const shown = await run('settings', 'show');
    expect(shown.text).toContain('github-token: stored');
    expect(shown.text).not.toContain('ghp_');
    expect(JSON.stringify(getSettings(app))).not.toContain('ghp_');
  });

  it('settings set validates values and model names', async () => {
    const { app, run } = setup();
    expect((await run('settings', 'set', 'concurrency', '3')).code).toBe(0);
    expect((await run('settings', 'set', 'codingTool', 'codex')).code).toBe(0);
    expect((await run('settings', 'set', 'models.codex.coding', 'not-a-model')).code).toBe(1);
    expect((await run('settings', 'set', 'billing.codex', 'api')).code).toBe(0);
    expect(getSettings(app)).toMatchObject({ concurrency: 3, codingTool: 'codex', billing: { codex: 'api' } });
  });
});
