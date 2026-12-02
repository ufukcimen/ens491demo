/**
 * Starts a tool's own login flow and waits for it to finish. The login itself
 * (browser sign-in) stays with the user: the app never sees a password.
 */
import { buildChildEnv } from '../billing.ts';
import type { PlatformConfig } from '../config.ts';
import { UserError } from '../errors.ts';
import { exec } from '../util/exec.ts';
import { redactTokens } from '../util/redact.ts';
import { findTool } from './detect.ts';

export type LoginTool = 'claude' | 'codex' | 'gh';

export function loginCommand(tool: LoginTool, config: PlatformConfig): string {
  const cfg = config.tools.tools[tool];
  return [cfg.executable, ...(cfg.auth?.loginArgs ?? [])].join(' ');
}

export async function runLogin(
  tool: LoginTool,
  ctx: { config: PlatformConfig; env: NodeJS.ProcessEnv; onOutput?: (chunk: string) => void; signal?: AbortSignal; timeoutMs?: number },
): Promise<{ ok: boolean; message: string }> {
  const cfg = ctx.config.tools.tools[tool];
  if (!cfg.auth) throw new UserError('NO_LOGIN', `${cfg.displayName} has no login flow.`);
  const path = findTool(ctx.config, ctx.env, cfg.executable);
  if (!path) throw new UserError('TOOL_NOT_INSTALLED', `${cfg.displayName} is not installed yet.`);
  // A subscription login must not be shadowed by a stray API key; the GitHub CLI keeps the normal environment.
  const env = tool === 'gh' ? ctx.env : buildChildEnv({ parentEnv: ctx.env, config: ctx.config, tool, billingMode: 'none' });
  const emit = (chunk: string) => ctx.onOutput?.(redactTokens(chunk));
  emit(
    `$ ${loginCommand(tool, ctx.config)}\nA browser window should open. If it does not, open the address shown below yourself and enter the code if one is shown. This screen continues on its own once you have signed in.\n\n`,
  );
  const result = await exec(path, cfg.auth.loginArgs, {
    env,
    // Some login flows wait for Enter before opening the browser.
    input: '\n',
    onStdout: emit,
    onStderr: emit,
    signal: ctx.signal,
    timeoutMs: ctx.timeoutMs ?? 10 * 60_000,
  });
  if (result.cancelled) return { ok: false, message: 'Sign-in was cancelled.' };
  if (result.timedOut) return { ok: false, message: 'Sign-in was not finished in time. Please try again.' };
  if (result.spawnError || result.code !== 0) {
    return {
      ok: false,
      message: `Sign-in did not complete (${result.spawnError ?? `exit code ${result.code}`}). If the tool asked you to paste a code, it needs a terminal: run "${loginCommand(tool, ctx.config)}" there, then press "Check again" here.`,
    };
  }
  const status = await exec(path, cfg.auth.statusArgs, { env, timeoutMs: 20_000 });
  if (status.code !== 0) return { ok: false, message: 'The sign-in command finished, but the tool still reports that it is not signed in.' };
  return { ok: true, message: 'Signed in.' };
}
