import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../testing/fixtures.ts';
import { fakeExecutable, testConfig, testEnv } from '../testing/harness.ts';
import { createRedactor } from '../util/redact.ts';
import { ClaudeRunner } from './claude.ts';
import { CodexRunner } from './codex.ts';
import { createRunnerRegistry } from './index.ts';
import { MockRunner } from './mock.ts';
import type { TaskRunRequest } from './types.ts';

function request(overrides: Partial<TaskRunRequest> = {}): TaskRunRequest {
  const dir = tempDir('aidp-run-');
  const cwd = path.join(dir, 'worktree');
  fs.mkdirSync(cwd);
  return {
    taskId: 'T-06',
    task: { title: 'Card endpoints', filesToCreate: ['src/cards.js'], filesToModify: [] },
    prompt: 'Implement the task. $(echo not-a-shell) `nope`',
    cwd,
    model: 'sonnet',
    env: testEnv(),
    timeoutMs: 10_000,
    maxTurns: 40,
    budgetUsd: 3,
    tokenBudget: null,
    allowedCommands: ['npm run verify', 'npm install'],
    logs: { stdout: path.join(dir, 'logs', 'agent.log'), stderr: path.join(dir, 'logs', 'agent.stderr.log'), events: path.join(dir, 'logs', 'events.jsonl') },
    signal: new AbortController().signal,
    redact: createRedactor(),
    ...overrides,
  };
}

describe('Claude Code runner', () => {
  const config = testConfig();
  const runner = new ClaudeRunner(config, '/opt/tools/claude');

  it('builds the expected argument array for a coding run', () => {
    const req = request();
    const inv = runner.buildTaskInvocation(req);
    expect(inv.command).toBe('/opt/tools/claude');
    expect(inv.cwd).toBe(req.cwd);
    expect(inv.stdin).toBe(req.prompt); // the prompt is never part of the command line
    expect(inv.args.slice(0, 12)).toEqual([
      '--print',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      'sonnet',
      '--max-turns',
      '40',
      '--max-budget-usd',
      '3',
      '--permission-mode',
      'acceptEdits',
    ]);
    const allowed = inv.args.slice(inv.args.indexOf('--allowedTools') + 1, inv.args.indexOf('--disallowedTools'));
    expect(allowed).toEqual(expect.arrayContaining(['Read', 'Edit', 'Write', 'Bash(npm run verify)', 'Bash(npm install)']));
    const denied = inv.args.slice(inv.args.indexOf('--disallowedTools') + 1, inv.args.indexOf('--setting-sources'));
    expect(denied).toEqual(expect.arrayContaining(['Bash(git push *)', 'Bash(git merge *)', 'Bash(git checkout *)', 'Bash(gh *)']));
    expect(inv.args).not.toContain('--dangerously-skip-permissions');
    expect(inv.args.join(' ')).not.toContain('bypassPermissions');
    expect(inv.args.slice(-3)).toEqual(['--setting-sources', 'user', '--strict-mcp-config']);
  });

  it('omits model, turn and budget flags when they are not set', () => {
    const inv = runner.buildTaskInvocation(request({ model: 'default', maxTurns: null, budgetUsd: null }));
    expect(inv.args).not.toContain('--model');
    expect(inv.args).not.toContain('--max-turns');
    expect(inv.args).not.toContain('--max-budget-usd');
  });

  it('builds a planning call with every tool disabled', () => {
    const inv = runner.buildTextInvocation({ system: 'You are a planner.', input: '{"x":1}', model: 'opus' }, '/tmp/empty');
    expect(inv.args).toEqual(['--print', '--output-format', 'json', '--model', 'opus', '--system-prompt', 'You are a planner.', '--tools', '', '--strict-mcp-config', '--setting-sources', 'user']);
    expect(inv.stdin).toBe('{"x":1}');
  });

  it('runs the tool, parses the event stream, records usage and logs', async () => {
    const bin = tempDir('aidp-bin-');
    const exe = fakeExecutable(
      bin,
      'claude',
      [
        'cat > "$PWD/prompt-received.txt"',
        'printf "%s\\n" "$@" > "$PWD/args.txt"',
        `echo '{"type":"system","subtype":"init","model":"claude-sonnet-5-5","permissionMode":"acceptEdits","apiKeySource":"none"}'`,
        `echo '{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"Working on it"},{"type":"tool_use","name":"Write","input":{"file_path":"src/cards.js"}}],"usage":{"input_tokens":100,"output_tokens":20,"cache_read_input_tokens":50}}}'`,
        `echo '{"type":"result","subtype":"success","is_error":false,"result":"Done. One thing is unfinished.","num_turns":4,"total_cost_usd":0.0375,"usage":{"input_tokens":900,"output_tokens":120,"cache_creation_input_tokens":10,"cache_read_input_tokens":90}}'`,
      ].join('\n'),
    );
    const req = request();
    const result = await new ClaudeRunner(config, exe).runTask(req);
    expect(result).toMatchObject({ exitCode: 0, timedOut: false, cancelled: false, limitHit: null, finalMessage: 'Done. One thing is unfinished.' });
    expect(result.usage).toEqual({ inputTokens: 1000, cachedInputTokens: 90, outputTokens: 120, turns: 4, costUsd: 0.0375, costSource: 'reported' });
    expect(fs.readFileSync(path.join(req.cwd, 'prompt-received.txt'), 'utf8')).toBe(req.prompt);
    expect(fs.readFileSync(req.logs.events, 'utf8').trim().split('\n')).toHaveLength(3);
    const readable = fs.readFileSync(req.logs.stdout, 'utf8');
    expect(readable).toContain('[assistant] Working on it');
    expect(readable).toContain('[tool] Write');
  });

  it('treats a turn limit and a budget limit as a failure signal', async () => {
    const bin = tempDir('aidp-bin-');
    const exe = fakeExecutable(bin, 'claude', `cat > /dev/null; echo '{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":40,"errors":["max turns"]}'; exit 1`);
    const result = await new ClaudeRunner(config, exe).runTask(request());
    expect(result.limitHit).toBe('turns');
    expect(result.exitCode).toBe(1);
    const exe2 = fakeExecutable(bin, 'claude2', `cat > /dev/null; echo '{"type":"result","subtype":"error_max_budget_usd","is_error":true}'; exit 1`);
    expect((await new ClaudeRunner(config, exe2).runTask(request())).limitHit).toBe('budget');
  });

  it('reports a failure the tool announces with a clean exit code, such as an expired login', async () => {
    const bin = tempDir('aidp-bin-');
    const exe = fakeExecutable(bin, 'claude', `cat > /dev/null; echo '{"type":"result","subtype":"success","is_error":true,"result":"Failed to authenticate: this login reached its time limit. Run claude auth login to sign in again","num_turns":1,"total_cost_usd":0,"usage":{"input_tokens":0,"output_tokens":0}}'`);
    const result = await new ClaudeRunner(config, exe).runTask(request());
    expect(result.exitCode).toBe(0);
    expect(result.toolReportedFailure).toBe(true);
    expect(result.errorMessage).toContain('Failed to authenticate');
    expect(result.errorMessage).not.toContain('reported: success');
  });

  it('stops the run when the token budget is exceeded', async () => {
    const bin = tempDir('aidp-bin-');
    const exe = fakeExecutable(bin, 'claude', `cat > /dev/null; echo '{"type":"assistant","message":{"id":"m1","content":[],"usage":{"input_tokens":5000,"output_tokens":900}}}'; sleep 20`);
    const started = Date.now();
    const result = await new ClaudeRunner(config, exe).runTask(request({ tokenBudget: 1000 }));
    expect(result.limitHit).toBe('tokens');
    expect(result.cancelled).toBe(false);
    expect(Date.now() - started).toBeLessThan(8000);
  });

  it('times out and can be cancelled', async () => {
    const bin = tempDir('aidp-bin-');
    const exe = fakeExecutable(bin, 'claude', 'cat > /dev/null; sleep 30');
    const timedOut = await new ClaudeRunner(config, exe).runTask(request({ timeoutMs: 300 }));
    expect(timedOut).toMatchObject({ timedOut: true, exitCode: null });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const cancelled = await new ClaudeRunner(config, exe).runTask(request({ signal: controller.signal }));
    expect(cancelled).toMatchObject({ cancelled: true, timedOut: false });
  });

  it('keeps secrets out of the logs', async () => {
    const bin = tempDir('aidp-bin-');
    const exe = fakeExecutable(bin, 'claude', `cat > /dev/null; echo '{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"token is super-secret-value-123"}]}}'; echo "also super-secret-value-123" >&2`);
    const req = request({ redact: createRedactor(['super-secret-value-123']) });
    await new ClaudeRunner(config, exe).runTask(req);
    for (const file of Object.values(req.logs)) expect(fs.readFileSync(file, 'utf8')).not.toContain('super-secret-value-123');
  });

  it('answers a planning question through the tool', async () => {
    const bin = tempDir('aidp-bin-');
    const exe = fakeExecutable(bin, 'claude', `cat > /dev/null; echo '{"type":"result","subtype":"success","is_error":false,"result":"{\\"ok\\":true}","num_turns":1,"total_cost_usd":0.01,"usage":{"input_tokens":10,"output_tokens":5}}'`);
    const r = await new ClaudeRunner(config, exe).runText({ system: 's', input: 'i', model: null, env: testEnv(), timeoutMs: 5000, redact: createRedactor() });
    expect(r).toMatchObject({ ok: true, text: '{"ok":true}' });
    const failing = fakeExecutable(bin, 'claude-fail', 'cat > /dev/null; echo "Not logged in" >&2; exit 1');
    const bad = await new ClaudeRunner(config, failing).runText({ system: 's', input: 'i', model: null, env: testEnv(), timeoutMs: 5000, redact: createRedactor() });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('Not logged in');
  });
});

describe('Codex CLI runner', () => {
  const config = testConfig();
  const runner = new CodexRunner(config, '/opt/tools/codex');

  it('builds the expected argument array for a coding run', () => {
    const req = request({ model: 'gpt-6.1-sol' });
    const inv = runner.buildTaskInvocation(req);
    expect(inv.command).toBe('/opt/tools/codex');
    expect(inv.args).toEqual(['exec', '--json', '--sandbox', 'workspace-write', '--cd', req.cwd, '--model', 'gpt-6.1-sol', '--config', 'sandbox_workspace_write.network_access=true', '-']);
    expect(inv.stdin).toBe(req.prompt);
    expect(inv.args.join(' ')).not.toMatch(/danger|yolo|bypass/);
  });

  it('builds a planning call in a read-only sandbox with shell and web search off', () => {
    const inv = runner.buildTextInvocation({ system: 'SYSTEM', input: 'INPUT', model: 'default' }, '/tmp/empty', '/tmp/out/answer.txt');
    expect(inv.args).toEqual([
      'exec',
      '--sandbox',
      'read-only',
      '--skip-git-repo-check',
      '--ephemeral',
      '--config',
      'web_search="disabled"',
      '--config',
      'features.shell_tool=false',
      '--output-last-message',
      '/tmp/out/answer.txt',
      '-',
    ]);
    expect(inv.stdin).toBe('SYSTEM\n\nINPUT');
  });

  it('runs the tool, parses JSONL events and estimates cost from the price file', async () => {
    const bin = tempDir('aidp-bin-');
    const exe = fakeExecutable(
      bin,
      'codex',
      [
        'cat > /dev/null',
        `echo '{"type":"thread.started","thread_id":"th_1"}'`,
        `echo '{"type":"item.completed","item":{"type":"command_execution","command":"npm test","exit_code":0,"status":"completed"}}'`,
        `echo '{"type":"item.completed","item":{"type":"file_change","changes":[{"path":"src/cards.js","kind":"add"}],"status":"completed"}}'`,
        `echo '{"type":"item.completed","item":{"type":"agent_message","text":"Implemented the endpoints."}}'`,
        `echo '{"type":"turn.completed","usage":{"input_tokens":1000000,"cached_input_tokens":500000,"output_tokens":100000}}'`,
      ].join('\n'),
    );
    const req = request({ model: 'gpt-6.1-sol' });
    const result = await new CodexRunner(config, exe).runTask(req);
    expect(result).toMatchObject({ exitCode: 0, limitHit: null, finalMessage: 'Implemented the endpoints.' });
    // 0.5M uncached * $2 + 0.5M cached * $0.10 + 0.1M output * $10 = 1 + 0.05 + 1 = 2.05
    expect(result.usage).toEqual({ inputTokens: 1_000_000, cachedInputTokens: 500_000, outputTokens: 100_000, turns: 2, costUsd: 2.05, costSource: 'estimated' });
    expect(fs.readFileSync(req.logs.stdout, 'utf8')).toContain('[tool] command (completed, exit 0): npm test');
  });

  it('enforces the turn limit by counting tool steps, and reports failed turns', async () => {
    const bin = tempDir('aidp-bin-');
    const step = `echo '{"type":"item.completed","item":{"type":"command_execution","command":"ls","exit_code":0,"status":"completed"}}'`;
    const exe = fakeExecutable(bin, 'codex', ['cat > /dev/null', step, step, step, 'sleep 20'].join('\n'));
    const limited = await new CodexRunner(config, exe).runTask(request({ maxTurns: 2 }));
    expect(limited.limitHit).toBe('turns');
    const failing = fakeExecutable(bin, 'codex-fail', `cat > /dev/null; echo '{"type":"turn.failed","error":{"message":"usage limit reached"}}'; exit 1`);
    const failed = await new CodexRunner(config, failing).runTask(request());
    expect(failed).toMatchObject({ exitCode: 1, errorMessage: 'usage limit reached' });
  });

  it('answers a planning question through the tool', async () => {
    const bin = tempDir('aidp-bin-');
    // The fake writes its answer to the file given after --output-last-message.
    const exe = fakeExecutable(bin, 'codex', 'cat > /dev/null; while [ $# -gt 0 ]; do if [ "$1" = "--output-last-message" ]; then out="$2"; fi; shift; done; printf \'{"ok":true}\' > "$out"');
    const r = await new CodexRunner(config, exe).runText({ system: 's', input: 'i', model: null, env: testEnv(), timeoutMs: 5000, redact: createRedactor() });
    expect(r).toMatchObject({ ok: true, text: '{"ok":true}' });
  });
});

describe('simulated agent', () => {
  it('writes placeholder files and reports honestly', async () => {
    const req = request({ task: { title: 'Foundation', filesToCreate: ['package.json', '.gitignore', 'src/a.js', 'package-lock.json'], filesToModify: ['README.md'] } });
    fs.writeFileSync(path.join(req.cwd, 'README.md'), '# hi\n');
    const result = await new MockRunner().runTask(req);
    expect(result).toMatchObject({ exitCode: 0, usage: null });
    expect(result.finalMessage).toContain('No real implementation');
    expect(JSON.parse(fs.readFileSync(path.join(req.cwd, 'package.json'), 'utf8')).scripts.verify).toBeTruthy();
    expect(fs.readFileSync(path.join(req.cwd, 'README.md'), 'utf8')).toContain('Simulated change for T-06');
    expect(fs.existsSync(path.join(req.cwd, 'package-lock.json'))).toBe(false);
  });

  it('can fail, change nothing, leave the declared scope, and time out', async () => {
    expect((await new MockRunner().runTask(request({ options: { behavior: 'fail' } }))).exitCode).toBe(1);
    const nothing = request({ options: { behavior: 'no_changes' } });
    await new MockRunner().runTask(nothing);
    expect(fs.readdirSync(nothing.cwd)).toEqual([]);
    const outside = request({ options: { behavior: 'out_of_scope' } });
    await new MockRunner().runTask(outside);
    expect(fs.existsSync(path.join(outside.cwd, 'UNDECLARED.txt'))).toBe(true);
    const hung = await new MockRunner().runTask(request({ options: { behavior: 'hang' }, timeoutMs: 100 }));
    expect(hung).toMatchObject({ timedOut: true, exitCode: null });
  });

  it('refuses to write outside the worktree', async () => {
    const req = request({ task: { title: 'x', filesToCreate: ['../escape.txt'], filesToModify: [] } });
    await expect(new MockRunner().runTask(req)).rejects.toThrow(/leaves the allowed folder/);
  });
});

describe('runner registry', () => {
  it('offers mock, claude and codex behind one interface and rejects unknown ids', () => {
    const registry = createRunnerRegistry({ config: testConfig(), env: testEnv() });
    expect(registry.ids().sort()).toEqual(['claude', 'codex', 'mock']);
    expect(registry.get('mock').tool).toBeNull();
    expect(registry.get('claude').tool).toBe('claude');
    expect(registry.get('codex').tool).toBe('codex');
    expect(() => registry.get('other')).toThrow(/no coding runner/);
  });
});
