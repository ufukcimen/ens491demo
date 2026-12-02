/**
 * Runner registry. This file is the only place that knows which runners
 * exist. To add another coding tool: write its adapter in this folder and add
 * one entry to `FACTORIES` (plus its entry in config/tools.json).
 */
import type { PlatformConfig } from '../config.ts';
import { UserError } from '../errors.ts';
import { resolveExecutable } from '../util/exec.ts';
import { ClaudeRunner } from './claude.ts';
import { CodexRunner } from './codex.ts';
import { MockRunner } from './mock.ts';
import type { CodingRunner } from './types.ts';

export type { CodingRunner, TaskRunRequest, TaskRunResult, TextRunRequest, TextRunResult, Invocation } from './types.ts';

interface RunnerContext {
  config: PlatformConfig;
  env: NodeJS.ProcessEnv;
}

function executableFor(ctx: RunnerContext, tool: 'claude' | 'codex'): string {
  const name = ctx.config.tools.tools[tool].executable;
  // Fall back to the bare name: starting it then fails with a clear "not found", which detection reports first anyway.
  return resolveExecutable(name, ctx.env, ctx.config.tools.extraSearchPaths) ?? name;
}

const FACTORIES: Record<string, (ctx: RunnerContext) => CodingRunner> = {
  // AIDP_MOCK_DELAY_MS lets the app show a simulated task as "running" for a moment.
  mock: (ctx) => new MockRunner({ delayMs: Number(ctx.env.AIDP_MOCK_DELAY_MS ?? 0) || 0 }),
  claude: (ctx) => new ClaudeRunner(ctx.config, executableFor(ctx, 'claude')),
  codex: (ctx) => new CodexRunner(ctx.config, executableFor(ctx, 'codex')),
};

export interface RunnerRegistry {
  ids(): string[];
  get(id: string): CodingRunner;
}

export function createRunnerRegistry(ctx: RunnerContext, overrides: Record<string, CodingRunner> = {}): RunnerRegistry {
  const cache = new Map<string, CodingRunner>(Object.entries(overrides));
  return {
    ids: () => [...new Set([...Object.keys(FACTORIES), ...cache.keys()])],
    get(id: string) {
      const cached = cache.get(id);
      if (cached) return cached;
      const factory = FACTORIES[id];
      if (!factory) throw new UserError('UNKNOWN_RUNNER', `There is no coding runner "${id}". Available: ${Object.keys(FACTORIES).join(', ')}.`);
      const runner = factory(ctx);
      cache.set(id, runner);
      return runner;
    },
  };
}
