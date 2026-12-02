/** Where the GitHub token comes from: the local secret store first, then the GitHub CLI login. */
import type { PlatformConfig } from '../config.ts';
import type { SecretStore } from '../secrets.ts';
import { findTool } from '../tools/detect.ts';
import { exec } from '../util/exec.ts';
import type { TokenProvider } from './rest.ts';

export function createTokenProvider(ctx: { config: PlatformConfig; env: NodeJS.ProcessEnv; secrets: SecretStore }): TokenProvider {
  return async () => {
    const stored = await ctx.secrets.get('github-token');
    if (stored) return { token: stored, source: 'token' };
    const gh = ctx.config.tools.tools.gh;
    const path = findTool(ctx.config, ctx.env, gh.executable);
    if (!path || !gh.auth?.tokenArgs) return null;
    const r = await exec(path, gh.auth.tokenArgs, { env: ctx.env, timeoutMs: 15_000 });
    const token = r.stdout.trim();
    if (r.code !== 0 || !token) return null;
    return { token, source: 'gh' };
  };
}
