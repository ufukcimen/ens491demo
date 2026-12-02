/**
 * Tool detection: is it installed (resolve the executable, read the version)
 * and is it logged in. Used on first run, on the settings screen and before
 * every coding run.
 */
import { apiKeySecretName, buildChildEnv } from '../billing.ts';
import type { PlatformConfig, ToolConfig } from '../config.ts';
import type { SecretStore } from '../secrets.ts';
import type { Settings } from '../settings.ts';
import type { BillingMode, ToolId } from '../types.ts';
import { exec, resolveExecutable } from '../util/exec.ts';
import { redactTokens } from '../util/redact.ts';

export type ToolState = 'not_installed' | 'not_logged_in' | 'ready';
export type DoctorId = 'git' | 'node' | 'github' | 'codex' | 'claude';

export interface ToolStatus {
  id: DoctorId;
  displayName: string;
  state: ToolState;
  path: string | null;
  version: string | null;
  /** How the tool is authenticated right now, when that can be told. */
  loginKind: 'subscription' | 'api_key' | 'token' | 'cli' | 'unknown' | null;
  billingMode: BillingMode | null;
  detail: string;
  /** Flags the adapter uses that the installed version's help output does not mention. */
  missingFlags: string[];
}

export interface DetectContext {
  config: PlatformConfig;
  env: NodeJS.ProcessEnv;
  settings: Settings;
  secrets: SecretStore;
}

export function findTool(config: PlatformConfig, env: NodeJS.ProcessEnv, executable: string): string | null {
  return resolveExecutable(executable, env, config.tools.extraSearchPaths);
}

function firstLine(text: string): string {
  return (text.split(/\r?\n/).find((l) => l.trim()) ?? '').trim().slice(0, 120);
}

async function readVersion(path: string, tool: ToolConfig, env: NodeJS.ProcessEnv): Promise<string | null> {
  const r = await exec(path, tool.versionArgs, { env, timeoutMs: 15_000 });
  if (r.spawnError || r.code !== 0) return null;
  return firstLine(r.stdout || r.stderr) || null;
}

async function detectBasic(id: 'git' | 'node', ctx: DetectContext): Promise<ToolStatus> {
  const tool = ctx.config.tools.tools[id];
  const base = { id, displayName: tool.displayName, loginKind: null, billingMode: null, missingFlags: [] as string[] };
  const path = findTool(ctx.config, ctx.env, tool.executable);
  if (!path) return { ...base, state: 'not_installed', path: null, version: null, detail: `${tool.displayName} was not found on this computer.` };
  const version = await readVersion(path, tool, ctx.env);
  if (!version) return { ...base, state: 'not_installed', path, version: null, detail: `${tool.displayName} was found at ${path} but could not be started.` };
  return { ...base, state: 'ready', path, version, detail: 'Ready.' };
}

/** Coding tool status for the billing mode chosen in settings. */
export async function detectCodingTool(id: ToolId, ctx: DetectContext): Promise<ToolStatus> {
  const tool = ctx.config.tools.tools[id];
  const billingMode = ctx.settings.billing[id];
  const base = { id, displayName: tool.displayName, billingMode, missingFlags: [] as string[] };
  const path = findTool(ctx.config, ctx.env, tool.executable);
  if (!path) {
    return { ...base, state: 'not_installed', path: null, version: null, loginKind: null, detail: `${tool.displayName} is not installed.` };
  }
  // Ask the tool the same way a run would: without stray provider keys in the environment.
  const env = buildChildEnv({ parentEnv: ctx.env, config: ctx.config, tool: id, billingMode: 'none' });
  const version = await readVersion(path, tool, env);
  if (!version) {
    return { ...base, state: 'not_installed', path, version: null, loginKind: null, detail: `${tool.displayName} was found at ${path} but could not be started.` };
  }

  if (tool.helpArgs && tool.requiredFlags?.length) {
    const help = await exec(path, tool.helpArgs, { env, timeoutMs: 15_000 });
    const text = help.stdout + help.stderr;
    if (help.code === 0 && text.length > 200) base.missingFlags = tool.requiredFlags.filter((f) => !text.includes(f));
  }
  const flagNote = base.missingFlags.length
    ? ` Note: this version's help does not list ${base.missingFlags.join(', ')}; adjust config/tools.json if runs fail.`
    : '';

  if (billingMode === 'api') {
    const key = await ctx.secrets.get(apiKeySecretName(ctx.config, id));
    if (!key) {
      return { ...base, state: 'not_logged_in', path, version, loginKind: null, detail: `API billing is selected but no API key is stored.${flagNote}` };
    }
    return { ...base, state: 'ready', path, version, loginKind: 'api_key', detail: `Ready. Billed per use through your API key.${flagNote}` };
  }

  const auth = tool.auth;
  if (!auth) return { ...base, state: 'ready', path, version, loginKind: 'unknown', detail: `Ready.${flagNote}` };
  const status = await exec(path, auth.statusArgs, { env, timeoutMs: 20_000 });
  const output = `${status.stdout}\n${status.stderr}`;
  let reportedLoggedOut = false;
  try {
    // Claude Code answers in JSON: { "loggedIn": false, "authMethod": "none", ... }
    reportedLoggedOut = (JSON.parse(status.stdout) as { loggedIn?: boolean }).loggedIn === false;
  } catch {
    /* not JSON: the exit code and the markers below decide */
  }
  if (status.spawnError || status.code !== 0 || reportedLoggedOut) {
    return { ...base, state: 'not_logged_in', path, version, loginKind: null, detail: `Installed, but not signed in to your subscription.${flagNote}` };
  }
  const isSub = (auth.subscriptionMarkers ?? []).some((m) => output.includes(m));
  const isKey = (auth.apiKeyMarkers ?? []).some((m) => output.includes(m));
  if (isKey && !isSub) {
    return {
      ...base,
      state: 'not_logged_in',
      path,
      version,
      loginKind: 'api_key',
      detail: `The tool is signed in with an API key, not with a subscription. Sign in with your subscription account, or switch this tool to API billing.${flagNote}`,
    };
  }
  return {
    ...base,
    state: 'ready',
    path,
    version,
    loginKind: isSub ? 'subscription' : 'unknown',
    detail: `Ready. Uses your subscription login.${flagNote}`,
  };
}

export interface GitHubAccessProbe {
  /** Returns the outcome of validating access (login + missing permissions). */
  (): Promise<{ ok: boolean; login: string | null; source: string; missing: string[]; message: string }>;
}

async function detectGitHub(ctx: DetectContext, probe: GitHubAccessProbe | null): Promise<ToolStatus> {
  const gh = ctx.config.tools.tools.gh;
  const base = { id: 'github' as const, displayName: 'GitHub access', billingMode: null, missingFlags: [] };
  if (ctx.settings.practiceMode) {
    return { ...base, state: 'ready', path: null, version: null, loginKind: null, detail: 'Practice mode: no GitHub account is needed.' };
  }
  const ghPath = findTool(ctx.config, ctx.env, gh.executable);
  const version = ghPath ? await readVersion(ghPath, gh, ctx.env) : null;
  if (!probe) {
    return { ...base, state: 'not_logged_in', path: ghPath, version, loginKind: null, detail: 'GitHub access has not been checked.' };
  }
  try {
    const access = await probe();
    if (access.ok) {
      return {
        ...base,
        state: 'ready',
        path: ghPath,
        version,
        loginKind: access.source === 'gh' ? 'cli' : 'token',
        detail: `Signed in as ${access.login}.`,
      };
    }
    return { ...base, state: 'not_logged_in', path: ghPath, version, loginKind: null, detail: redactTokens(access.message) };
  } catch (e) {
    return { ...base, state: 'not_logged_in', path: ghPath, version, loginKind: null, detail: redactTokens(e instanceof Error ? e.message : String(e)) };
  }
}

export interface DoctorReport {
  checkedAt: string;
  tools: ToolStatus[];
  selectedTool: ToolId;
  ready: boolean;
  problems: string[];
}

export async function doctor(ctx: DetectContext, githubProbe: GitHubAccessProbe | null = null): Promise<DoctorReport> {
  const tools = await Promise.all([
    detectBasic('git', ctx),
    detectBasic('node', ctx),
    detectGitHub(ctx, githubProbe),
    detectCodingTool('codex', ctx),
    detectCodingTool('claude', ctx),
  ]);
  const needed: DoctorId[] = ctx.settings.practiceMode ? ['git', 'node'] : ['git', 'node', 'github', ctx.settings.codingTool];
  const problems = tools.filter((t) => needed.includes(t.id) && t.state !== 'ready').map((t) => `${t.displayName}: ${t.detail}`);
  return { checkedAt: new Date().toISOString(), tools, selectedTool: ctx.settings.codingTool, ready: problems.length === 0, problems };
}
