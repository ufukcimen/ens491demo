/**
 * Installing a coding tool (or the GitHub CLI).
 *
 * The exact command is taken from `config/tools.json` (official install
 * method, with a last-checked date), shown to the user first, and run only
 * after they confirm. Nothing here ever uses sudo.
 */
import type { InstallMethod, PlatformConfig } from '../config.ts';
import { UserError } from '../errors.ts';
import { exec, resolveExecutable } from '../util/exec.ts';
import { redactTokens } from '../util/redact.ts';
import { findTool } from './detect.ts';

export type InstallableTool = 'claude' | 'codex' | 'gh';

export interface InstallPlan {
  tool: InstallableTool;
  displayName: string;
  /** The exact command that would run, for display. Null when the app cannot install on this system. */
  command: string | null;
  methodId: string | null;
  docsUrl: string;
  lastChecked: string;
  manualSteps: string[];
}

export interface InstallResult {
  status: 'installed' | 'declined' | 'failed' | 'unsupported';
  command: string | null;
  version: string | null;
  path: string | null;
  error: string | null;
  manualSteps: string[];
}

function displayCommand(method: InstallMethod): string {
  return method.shell ?? (method.argv ?? []).join(' ');
}

function pickMethod(config: PlatformConfig, tool: InstallableTool, env: NodeJS.ProcessEnv, platform: string): InstallMethod | null {
  const methods = (config.tools.tools[tool].install ?? []).filter((m) => m.platforms.includes(platform));
  const usable = methods.filter((m) => {
    if (/\bsudo\b/.test(displayCommand(m))) return false; // never
    if (m.requires && !resolveExecutable(m.requires, env, config.tools.extraSearchPaths)) return false;
    if (m.shell && !resolveExecutable('sh', env)) return false;
    return Boolean(m.shell || m.argv?.length);
  });
  return usable.find((m) => m.recommended) ?? usable[0] ?? null;
}

export function installPlan(
  tool: InstallableTool,
  ctx: { config: PlatformConfig; env: NodeJS.ProcessEnv; platform?: string },
): InstallPlan {
  const cfg = ctx.config.tools.tools[tool];
  if (!cfg) throw new UserError('UNKNOWN_TOOL', `Unknown tool "${tool}".`);
  const method = pickMethod(ctx.config, tool, ctx.env, ctx.platform ?? process.platform);
  return {
    tool,
    displayName: cfg.displayName,
    command: method ? displayCommand(method) : null,
    methodId: method?.id ?? null,
    docsUrl: cfg.docsUrl,
    lastChecked: ctx.config.tools.lastChecked,
    manualSteps: cfg.manualSteps,
  };
}

export async function installTool(
  tool: InstallableTool,
  ctx: {
    config: PlatformConfig;
    env: NodeJS.ProcessEnv;
    platform?: string;
    /** Must be true: the user saw the command and agreed. */
    confirmed: boolean;
    onOutput?: (chunk: string) => void;
    timeoutMs?: number;
  },
): Promise<InstallResult> {
  const plan = installPlan(tool, ctx);
  const cfg = ctx.config.tools.tools[tool];
  const base = { command: plan.command, manualSteps: plan.manualSteps };
  if (!plan.command) {
    return { ...base, status: 'unsupported', version: null, path: null, error: 'The app cannot install this tool automatically on this system.' };
  }
  if (!ctx.confirmed) {
    return { ...base, status: 'declined', version: null, path: null, error: null };
  }
  const method = pickMethod(ctx.config, tool, ctx.env, ctx.platform ?? process.platform)!;
  const env = { ...ctx.env, ...(method.env ?? {}) };
  const emit = (chunk: string) => ctx.onOutput?.(redactTokens(chunk));
  emit(`$ ${plan.command}\n`);
  const result = method.shell
    ? await exec(resolveExecutable('sh', env) ?? 'sh', ['-c', method.shell], { env, onStdout: emit, onStderr: emit, timeoutMs: ctx.timeoutMs ?? 15 * 60_000 })
    : await exec(resolveExecutable(method.argv![0]!, env, ctx.config.tools.extraSearchPaths) ?? method.argv![0]!, method.argv!.slice(1), {
        env,
        onStdout: emit,
        onStderr: emit,
        timeoutMs: ctx.timeoutMs ?? 15 * 60_000,
      });

  // Verify by looking for the executable again and reading its version.
  const path = findTool(ctx.config, ctx.env, cfg.executable);
  let version: string | null = null;
  if (path) {
    const v = await exec(path, cfg.versionArgs, { env: ctx.env, timeoutMs: 15_000 });
    if (v.code === 0) version = (v.stdout || v.stderr).split(/\r?\n/)[0]!.trim() || null;
  }
  if (result.code === 0 && path && version) {
    emit(`\nInstalled: ${version}\n`);
    return { ...base, status: 'installed', version, path, error: null };
  }
  const why = result.spawnError
    ? `The installer could not be started: ${result.spawnError}`
    : result.timedOut
      ? 'The installer did not finish in time.'
      : result.code !== 0
        ? `The installer exited with code ${result.code}. ${redactTokens(result.stderr).trim().split('\n').slice(-3).join(' ')}`.trim()
        : `The installer finished, but "${cfg.executable}" still cannot be found or started. You may need to open a new terminal or add its folder to PATH.`;
  emit(`\n${why}\n`);
  return { ...base, status: 'failed', version, path, error: why };
}
