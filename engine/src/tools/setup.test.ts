import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildChildEnv, estimateCosts } from '../billing.ts';
import { UserError } from '../errors.ts';
import { FileSecretStore, MemorySecretStore, normaliseSecret } from '../secrets.ts';
import { defaultSettings, loadSettings, saveSettings, setSettingByPath } from '../settings.ts';
import { tempDir } from '../testing/fixtures.ts';
import { fakeExecutable, systemPath, testConfig, testEnv } from '../testing/harness.ts';
import { exec } from '../util/exec.ts';
import { createRedactor } from '../util/redact.ts';
import { isWindows } from '../util/windows.ts';
import { detectCodingTool, doctor } from './detect.ts';
import { installPlan, installTool } from './install.ts';
import { runLogin } from './login.ts';

function setup(extraEnv: Record<string, string> = {}) {
  const bin = tempDir('aidp-bin-');
  const config = testConfig();
  // Only the fake bin folder plus the system shell are on PATH.
  const env = { ...testEnv(), PATH: systemPath(bin), ...extraEnv };
  const settings = defaultSettings(config);
  const secrets = new MemorySecretStore();
  return { bin, config, env, settings, secrets, ctx: { config, env, settings, secrets } };
}

describe('tool detection', () => {
  it('reports a tool that is not installed', async () => {
    const s = setup();
    const status = await detectCodingTool('claude', s.ctx);
    expect(status).toMatchObject({ state: 'not_installed', path: null, version: null });
  });

  it('reports installed but not logged in', async () => {
    const s = setup();
    const exe = fakeExecutable(s.bin, 'claude', 'case "$1" in --version) echo "2.1.0 (Claude Code)";; auth) echo \'{"authMethod":"none"}\'; exit 1;; *) exit 0;; esac');
    const status = await detectCodingTool('claude', s.ctx);
    expect(status).toMatchObject({ state: 'not_logged_in', version: '2.1.0 (Claude Code)' });
    expect(status.path).toBe(exe);
  });

  it('reports ready when logged in with a subscription', async () => {
    const s = setup();
    fakeExecutable(s.bin, 'claude', 'case "$1" in --version) echo "2.1.0 (Claude Code)";; auth) echo \'{"authMethod":"claude.ai"}\';; *) exit 0;; esac');
    expect(await detectCodingTool('claude', s.ctx)).toMatchObject({ state: 'ready', loginKind: 'subscription', billingMode: 'subscription' });
    fakeExecutable(s.bin, 'codex', 'case "$1" in --version) echo "codex-cli 0.160.0";; login) echo "Logged in using ChatGPT" >&2;; *) exit 0;; esac');
    expect(await detectCodingTool('codex', s.ctx)).toMatchObject({ state: 'ready', loginKind: 'subscription' });
  });

  it('does not accept an API-key login as a subscription login', async () => {
    const s = setup();
    fakeExecutable(s.bin, 'codex', 'case "$1" in --version) echo "codex-cli 0.160.0";; login) echo "API key configured - sk-***" >&2;; *) exit 0;; esac');
    const status = await detectCodingTool('codex', s.ctx);
    expect(status.state).toBe('not_logged_in');
    expect(status.loginKind).toBe('api_key');
  });

  it('in API mode needs a stored key instead of a login', async () => {
    const s = setup();
    s.settings.billing.claude = 'api';
    fakeExecutable(s.bin, 'claude', 'case "$1" in --version) echo "2.1.0";; auth) exit 1;; *) exit 0;; esac');
    expect((await detectCodingTool('claude', s.ctx)).state).toBe('not_logged_in');
    await s.secrets.set('anthropic-api-key', 'sk-ant-test-key-000000000000');
    expect(await detectCodingTool('claude', s.ctx)).toMatchObject({ state: 'ready', loginKind: 'api_key', billingMode: 'api' });
  });

  it('checks login without a stray API key from the parent environment', async () => {
    const s = setup({ ANTHROPIC_API_KEY: 'sk-ant-stray-parent-key-0000' });
    const seen = path.join(s.bin, 'seen-env');
    fakeExecutable(s.bin, 'claude', `case "$1" in --version) echo "2.1.0";; auth) env > "${seen}"; echo '{"authMethod":"claude.ai"}';; *) exit 0;; esac`);
    await detectCodingTool('claude', s.ctx);
    expect(fs.readFileSync(seen, 'utf8')).not.toContain('ANTHROPIC_API_KEY');
  });

  it('doctor lists Git, Node.js, GitHub access, Codex CLI and Claude Code', async () => {
    const s = setup();
    fakeExecutable(s.bin, 'git', 'echo "git version 2.44.0"');
    fakeExecutable(s.bin, 'node', 'echo "v22.0.0"');
    const report = await doctor(s.ctx, async () => ({ ok: false, login: null, source: 'none', missing: ['a token'], message: 'GitHub access is not set up yet.' }));
    expect(report.tools.map((t) => `${t.id}:${t.state}`)).toEqual(['git:ready', 'node:ready', 'github:not_logged_in', 'codex:not_installed', 'claude:not_installed']);
    expect(report.ready).toBe(false);
    expect(report.problems.join(' ')).toContain('Claude Code');
  });
});

describe('tool installation', () => {
  it('shows the exact command and does nothing when the user declines', async () => {
    const s = setup();
    const marker = path.join(s.bin, 'ran');
    s.config.tools.tools.claude.install = [{ id: 'test', platforms: [process.platform], shell: `touch "${marker}"` }];
    const plan = installPlan('claude', s.ctx);
    expect(plan.command).toBe(`touch "${marker}"`);
    const result = await installTool('claude', { ...s.ctx, confirmed: false });
    expect(result.status).toBe('declined');
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('installs after confirmation, streams output and verifies the version', async () => {
    const s = setup();
    const target = path.join(s.bin, isWindows ? 'claude.cmd' : 'claude');
    const content = isWindows ? '@echo 9.9.9 (Claude Code)\\r\\n' : '#!/bin/sh\\necho "9.9.9 (Claude Code)"\\n';
    s.config.tools.tools.claude.install = [
      { id: 'test', platforms: [process.platform], shell: `echo "downloading..."; printf '${content}' > "${target}"; chmod +x "${target}"` },
    ];
    let output = '';
    const result = await installTool('claude', { ...s.ctx, confirmed: true, onOutput: (c) => (output += c) });
    expect(result).toMatchObject({ status: 'installed', version: '9.9.9 (Claude Code)', path: target });
    expect(output).toContain('downloading...');
    expect(output).toContain('Installed: 9.9.9');
  });

  it('reports a failed installation with the error and manual steps', async () => {
    const s = setup();
    s.config.tools.tools.codex.install = [{ id: 'test', platforms: [process.platform], shell: 'echo "network unreachable" >&2; exit 7' }];
    const result = await installTool('codex', { ...s.ctx, confirmed: true });
    expect(result.status).toBe('failed');
    expect(result.error).toContain('code 7');
    expect(result.manualSteps.length).toBeGreaterThan(0);
  });

  it('never offers a command that uses sudo', () => {
    const s = setup();
    s.config.tools.tools.codex.install = [{ id: 'bad', platforms: [process.platform], shell: 'sudo npm install -g @openai/codex' }];
    expect(installPlan('codex', s.ctx).command).toBeNull();
  });

  it('the shipped configuration offers the official installers without sudo', () => {
    const s = setup();
    for (const tool of ['claude', 'codex'] as const) {
      for (const platform of ['darwin', 'linux']) {
        const plan = installPlan(tool, { ...s.ctx, platform });
        expect(plan.command, `${tool} on ${platform}`).toMatch(/^curl -fsSL https:\/\/(claude\.ai|chatgpt\.com)\//);
        expect(plan.command).not.toContain('sudo');
      }
    }
  });
});

describe('login flow', () => {
  it("runs the tool's own login command and confirms the result", async () => {
    const s = setup();
    const flag = path.join(s.bin, 'logged-in');
    fakeExecutable(s.bin, 'codex', `case "$1 $2" in "login status") test -f "${flag}" && echo "Logged in using ChatGPT" >&2 || exit 1;; "login ") echo "Opening browser..."; touch "${flag}";; *) echo "codex-cli 0.160.0";; esac`);
    let output = '';
    const result = await runLogin('codex', { config: s.config, env: s.env, onOutput: (c) => (output += c) });
    expect(result.ok).toBe(true);
    expect(output).toContain('Opening browser...');
  });
});

describe('billing environment', () => {
  const parent = {
    PATH: '/usr/bin',
    ANTHROPIC_API_KEY: 'sk-ant-parent-000000000000000',
    ANTHROPIC_AUTH_TOKEN: 'parent-auth-token',
    OPENAI_API_KEY: 'sk-parent-openai-0000000000000',
    CODEX_API_KEY: 'sk-parent-codex-00000000000000',
    GH_TOKEN: 'ghp_parenttoken000000000000000000',
    GITHUB_TOKEN: 'ghp_parenttoken111111111111111111',
    CLAUDE_CODE_OAUTH_TOKEN: 'subscription-oauth-token',
    UNRELATED: 'kept',
  };

  it('subscription mode: stray provider keys and GitHub tokens never reach the child', () => {
    const config = testConfig();
    for (const tool of ['claude', 'codex'] as const) {
      const env = buildChildEnv({ parentEnv: parent, config, tool, billingMode: 'subscription' });
      for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN']) {
        expect(env[name], `${tool} ${name}`).toBeUndefined();
      }
      expect(env.UNRELATED).toBe('kept');
    }
    // The subscription token of the selected tool is kept; it is not a per-use key.
    expect(buildChildEnv({ parentEnv: parent, config, tool: 'claude', billingMode: 'subscription' }).CLAUDE_CODE_OAUTH_TOKEN).toBe('subscription-oauth-token');
  });

  it('API mode: only the chosen key is passed, under the right variable', () => {
    const config = testConfig();
    const claude = buildChildEnv({ parentEnv: parent, config, tool: 'claude', billingMode: 'api', apiKey: 'sk-ant-chosen-key-0000000000' });
    expect(claude.ANTHROPIC_API_KEY).toBe('sk-ant-chosen-key-0000000000');
    expect(claude.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(claude.OPENAI_API_KEY).toBeUndefined();
    const codex = buildChildEnv({ parentEnv: parent, config, tool: 'codex', billingMode: 'api', apiKey: 'sk-chosen-openai-00000000000' });
    expect(codex.CODEX_API_KEY).toBe('sk-chosen-openai-00000000000');
    expect(codex.ANTHROPIC_API_KEY).toBeUndefined();
    expect(codex.GH_TOKEN).toBeUndefined();
  });

  it('API mode without a stored key is an error, not a silent fallback', () => {
    const config = testConfig();
    expect(() => buildChildEnv({ parentEnv: parent, config, tool: 'claude', billingMode: 'api', apiKey: null })).toThrow(UserError);
  });

  it('estimates costs as ranges from the price file, then from recorded usage', () => {
    const config = testConfig();
    const settings = defaultSettings(config);
    settings.billing.claude = 'api';
    const typical = estimateCosts(config, settings, null, 4);
    expect(typical.basis).toBe('typical_assumptions');
    expect(typical.perTaskUsd[0]).toBeGreaterThan(0);
    expect(typical.perTaskUsd[1]).toBeGreaterThan(typical.perTaskUsd[0]);
    expect(typical.perSprintUsd[1]).toBeCloseTo(typical.perTaskUsd[1] * 4, 1);
    expect(typical.lastChecked).toBe(config.pricing.lastChecked);
    const state = { tasks: { 'T-01': { usage: { inputTokens: 1000, outputTokens: 10, cachedInputTokens: 0, turns: 3, costUsd: 0.42, costSource: 'reported' } } } };
    const recorded = estimateCosts(config, settings, state as never);
    expect(recorded.basis).toBe('recorded_usage');
    expect(recorded.perTaskUsd).toEqual([0.42, 0.42]);
  });
});

describe('secrets', () => {
  it('stores secrets in an owner-only file outside the repository', async () => {
    const home = tempDir();
    const store = new FileSecretStore(home);
    await store.set('github-token', 'ghp_abcdefghijklmnopqrstuvwxyz012345');
    expect(await store.get('github-token')).toBe('ghp_abcdefghijklmnopqrstuvwxyz012345');
    if (isWindows) {
      // Every account with access: the current user, Windows itself and administrators, but no other user.
      const acl = await exec('icacls', [store.file]);
      const accounts = [...acl.stdout.replace(store.file, '').matchAll(/(\S.*):\(.*\)/g)].map((m) => m[1]!.split('\\').pop()!.toLowerCase());
      expect(accounts.filter((a) => !['system', 'administrators'].includes(a)), acl.stdout).toEqual([os.userInfo().username.toLowerCase()]);
    } else {
      expect(fs.statSync(store.file).mode & 0o777).toBe(0o600);
    }
    await store.delete('github-token');
    expect(fs.existsSync(store.file)).toBe(false);
  });

  it('rejects values that cannot be a token', () => {
    expect(() => normaliseSecret('  ')).toThrow(UserError);
    expect(() => normaliseSecret('two words')).toThrow(UserError);
    expect(normaliseSecret(' ghp_ok123456 \n')).toBe('ghp_ok123456');
  });

  it('redacts stored values and token-shaped strings', () => {
    const redact = createRedactor(['my-custom-secret-value']);
    const out = redact('a my-custom-secret-value b ghp_abcdefghijklmnopqrstuvwxyz012345 c sk-ant-api03-abcdefghijklmnop d');
    expect(out).not.toContain('my-custom-secret-value');
    expect(out).not.toContain('ghp_');
    expect(out).not.toContain('sk-ant-');
  });
});

describe('settings', () => {
  it('saves, reloads and validates settings; model names come from the configurable list', () => {
    const home = tempDir();
    const config = testConfig();
    let settings = loadSettings(home, config);
    expect(settings).toMatchObject({ codingTool: 'claude', uiMode: 'guided', concurrency: 2, billing: { claude: 'subscription', codex: 'subscription' } });
    settings = setSettingByPath(settings, 'concurrency', '3', config);
    settings = setSettingByPath(settings, 'models.claude.coding', 'opus', config);
    settings = setSettingByPath(settings, 'budgetUsdPerTask', 'null', config);
    saveSettings(home, settings, config);
    expect(loadSettings(home, config)).toMatchObject({ concurrency: 3, budgetUsdPerTask: null, models: { claude: { coding: 'opus' } } });
    expect(() => setSettingByPath(settings, 'models.claude.coding', 'gpt-made-up', config)).toThrow(/not in the model list/);
    expect(() => setSettingByPath(settings, 'concurrency', '0', config)).toThrow(UserError);
    expect(() => setSettingByPath(settings, 'nope', '1', config)).toThrow(/no setting/);
    // Settings have no place for credentials at all.
    expect(JSON.stringify(settings)).not.toMatch(/github|apiKey|secret|password/i);
  });
});
