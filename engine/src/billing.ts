/**
 * Billing: which account pays for a coding tool, and what it is likely to cost.
 *
 * Both coding tools prefer an API key found in the environment over the
 * subscription login. To prevent surprise charges the child environment is
 * built explicitly: provider key variables are removed, and a key is added
 * only when the user chose API billing for that tool.
 */
import { findModel, providerOf, type ModelPrice, type PlatformConfig } from './config.ts';
import { UserError } from './errors.ts';
import type { SecretName, SecretStore } from './secrets.ts';
import type { Settings } from './settings.ts';
import type { BillingMode, ExecutionState, ToolId, Usage } from './types.ts';
import { assignEnv, isWindows } from './util/windows.ts';

export function apiKeySecretName(config: PlatformConfig, tool: ToolId): SecretName {
  return providerOf(config, tool) === 'anthropic' ? 'anthropic-api-key' : 'openai-api-key';
}

export interface ChildEnvInput {
  parentEnv: NodeJS.ProcessEnv;
  config: PlatformConfig;
  tool: ToolId | null;
  billingMode: BillingMode | 'none';
  /** Required when billingMode is `api`. */
  apiKey?: string | null;
  extra?: Record<string, string>;
}

/**
 * The environment a coding tool (or anything running on its behalf) gets.
 * - GitHub tokens are always removed.
 * - Provider API key variables of *both* tools are always removed.
 * - In API mode the selected tool's key variable is set from the secret store.
 */
export function buildChildEnv(input: ChildEnvInput): NodeJS.ProcessEnv {
  const { config, parentEnv } = input;
  const env: NodeJS.ProcessEnv = { ...parentEnv };
  const remove = new Set<string>(config.tools.githubTokenEnv);
  const prefixes: string[] = [];
  const keep = new Set<string>();
  for (const id of ['claude', 'codex'] as ToolId[]) {
    const tool = config.tools.tools[id];
    for (const name of tool.stripEnvAlways ?? []) remove.add(name);
    if (tool.apiKeyEnv) remove.add(tool.apiKeyEnv);
    if (input.billingMode === 'api' || id !== input.tool) for (const name of tool.stripEnvInApiMode ?? []) remove.add(name);
    if (id === input.tool) {
      prefixes.push(...(tool.stripEnvPrefixes ?? []));
      if (input.billingMode === 'subscription') for (const name of tool.keepEnv ?? []) keep.add(name);
    }
  }
  for (const key of Object.keys(env)) {
    // Windows does not distinguish upper and lower case here: `github_token` reaches a program as GITHUB_TOKEN.
    const name = isWindows ? key.toUpperCase() : key;
    if (keep.has(name)) continue;
    if (remove.has(name) || prefixes.some((p) => name.startsWith(p))) delete env[key];
  }
  if (input.billingMode === 'api') {
    if (!input.tool) throw new Error('API billing needs a tool');
    const keyVar = config.tools.tools[input.tool].apiKeyEnv;
    if (!input.apiKey || !keyVar) {
      throw new UserError(
        'MISSING_API_KEY',
        `API billing is selected for ${config.tools.tools[input.tool].displayName}, but no API key is stored. Add one in Settings or switch to subscription billing.`,
      );
    }
    assignEnv(env, { [keyVar]: input.apiKey });
  }
  assignEnv(env, input.extra ?? {});
  return env;
}

/** Resolves billing for a tool from settings + secret store and builds the child environment. */
export async function childEnvFor(
  tool: ToolId,
  ctx: { settings: Settings; config: PlatformConfig; secrets: SecretStore; env: NodeJS.ProcessEnv },
  extra: Record<string, string> = {},
): Promise<{ env: NodeJS.ProcessEnv; billingMode: BillingMode; apiKey: string | null }> {
  const billingMode = ctx.settings.billing[tool];
  const apiKey = billingMode === 'api' ? await ctx.secrets.get(apiKeySecretName(ctx.config, tool)) : null;
  return {
    env: buildChildEnv({ parentEnv: ctx.env, config: ctx.config, tool, billingMode, apiKey, extra }),
    billingMode,
    apiKey,
  };
}

// ---------------------------------------------------------------- estimates

export function priceFor(config: PlatformConfig, tool: ToolId, modelId: string | null): { price: ModelPrice; key: string } | null {
  const entry = findModel(config, tool, modelId ?? 'default') ?? findModel(config, tool, 'default');
  if (!entry) return null;
  const price = config.pricing.providers[providerOf(config, tool)].models[entry.priceKey];
  return price ? { price, key: entry.priceKey } : null;
}

export function costOfUsage(price: ModelPrice, usage: Pick<Usage, 'inputTokens' | 'outputTokens' | 'cachedInputTokens'>): number {
  const cachedRate = price.cachedInputPerMTok ?? price.inputPerMTok;
  const uncached = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  return (uncached * price.inputPerMTok + usage.cachedInputTokens * cachedRate + usage.outputTokens * price.outputPerMTok) / 1_000_000;
}

export interface CostEstimate {
  /** Always an estimate; shown as a range. */
  perTaskUsd: [number, number];
  perSprintUsd: [number, number];
  perPlanningCallUsd: [number, number];
  basis: 'recorded_usage' | 'typical_assumptions';
  recordedTasks: number;
  model: string;
  priceKey: string | null;
  lastChecked: string;
  pricingUrl: string;
  budgetUsdPerTask: number | null;
  billingMode: BillingMode;
  tool: ToolId;
}

const round = (n: number) => Math.round(n * 100) / 100;

export function estimateCosts(config: PlatformConfig, settings: Settings, state: ExecutionState | null, tasksInSprint?: number): CostEstimate {
  const tool = settings.codingTool;
  const model = settings.models[tool].coding;
  const priced = priceFor(config, tool, model);
  const provider = config.pricing.providers[providerOf(config, tool)];
  const typical = config.pricing.typicalUsage;
  const zero: [number, number] = [0, 0];

  let perTask: [number, number] = zero;
  let basis: CostEstimate['basis'] = 'typical_assumptions';
  // Real runs only: the simulated agent records no usage.
  const recorded = Object.values(state?.tasks ?? {})
    .map((t) => t.usage)
    .filter((u): u is Usage => !!u && u.inputTokens + u.outputTokens > 0);

  if (priced) {
    if (recorded.length > 0) {
      const costs = recorded.map((u) => (u.costSource === 'reported' && u.costUsd !== null ? u.costUsd : costOfUsage(priced.price, u))).sort((a, b) => a - b);
      perTask = [round(costs[0]!), round(costs[costs.length - 1]!)];
      basis = 'recorded_usage';
    } else {
      const t = typical.codingTask;
      const cost = (i: number) =>
        costOfUsage(priced.price, {
          inputTokens: t.inputTokens[i]!,
          cachedInputTokens: Math.round(t.inputTokens[i]! * t.cachedShare),
          outputTokens: t.outputTokens[i]!,
        });
      perTask = [round(cost(0)), round(cost(1))];
    }
  }
  const planning = typical.planningCall;
  const perPlanning: [number, number] = priced
    ? [
        round(costOfUsage(priced.price, { inputTokens: planning.inputTokens[0], cachedInputTokens: 0, outputTokens: planning.outputTokens[0] })),
        round(costOfUsage(priced.price, { inputTokens: planning.inputTokens[1], cachedInputTokens: 0, outputTokens: planning.outputTokens[1] })),
      ]
    : zero;
  const sprintTasks: [number, number] = tasksInSprint ? [tasksInSprint, tasksInSprint] : typical.tasksPerSprint;
  return {
    perTaskUsd: perTask,
    perSprintUsd: [round(perTask[0] * sprintTasks[0]), round(perTask[1] * sprintTasks[1])],
    perPlanningCallUsd: perPlanning,
    basis,
    recordedTasks: recorded.length,
    model,
    priceKey: priced?.key ?? null,
    lastChecked: config.pricing.lastChecked,
    pricingUrl: provider.pricingUrl,
    budgetUsdPerTask: settings.budgetUsdPerTask,
    billingMode: settings.billing[tool],
    tool,
  };
}
