/**
 * Loads the editable configuration files under `config/`:
 * tools (executables, install/login commands, flags, links), models and prices.
 * The engine reads commands, model names and prices from here, never from code.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelRole, ToolId } from './types.ts';
import { readJson } from './util/fs.ts';

export const PLATFORM_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface InstallMethod {
  id: string;
  platforms: string[];
  recommended?: boolean;
  /** Executable that must already exist for this method (npm, brew, winget). */
  requires?: string;
  /** Run directly as an argument array. */
  argv?: string[];
  /** The official one-line installer, run through `sh -c` exactly as documented. */
  shell?: string;
  env?: Record<string, string>;
}

export interface ToolAuthConfig {
  statusArgs: string[];
  loginArgs: string[];
  tokenArgs?: string[];
  subscriptionMarkers?: string[];
  apiKeyMarkers?: string[];
}

export interface ToolConfig {
  displayName: string;
  provider?: 'anthropic' | 'openai';
  executable: string;
  versionArgs: string[];
  helpArgs?: string[];
  docsUrl: string;
  sourceUrl?: string;
  auth?: ToolAuthConfig;
  install?: InstallMethod[];
  manualSteps: string[];
  apiKeyEnv?: string;
  stripEnvAlways?: string[];
  stripEnvInApiMode?: string[];
  stripEnvPrefixes?: string[];
  keepEnv?: string[];
  coding?: Record<string, unknown>;
  planning?: Record<string, unknown>;
  requiredFlags?: string[];
}

export interface ToolsConfig {
  lastChecked: string;
  extraSearchPaths: string[];
  githubTokenEnv: string[];
  tools: Record<'git' | 'node' | 'gh' | ToolId, ToolConfig>;
  providers: {
    anthropic: { baseUrl: string; messagesPath: string; modelsPath: string; version: string; maxOutputTokens: number; docsUrl: string };
    openai: { baseUrl: string; responsesPath: string; modelsPath: string; docsUrl: string };
  };
  github: {
    tokenPages: { fineGrained: string; classic: string; docs: string };
    classicScopes: string[];
    fineGrainedPermissions: { permission: string; level: string; why: string }[];
    apiBaseUrl: string;
    apiVersion: string;
  };
}

export interface ModelEntry {
  id: string;
  label: string;
  apiId: string;
  priceKey: string;
}

export interface ModelsConfig {
  lastChecked: string;
  sources: Record<string, string>;
  claude: { models: ModelEntry[]; defaults: Record<ModelRole, string> };
  codex: { models: ModelEntry[]; defaults: Record<ModelRole, string> };
}

export interface ModelPrice {
  inputPerMTok: number;
  cachedInputPerMTok: number | null;
  outputPerMTok: number;
  note?: string;
}

export interface PricingConfig {
  lastChecked: string;
  currency: string;
  providers: Record<
    'anthropic' | 'openai',
    { displayName: string; pricingUrl: string; apiKeysUrl: string; spendLimitUrl: string; models: Record<string, ModelPrice> }
  >;
  subscriptions: Record<
    ToolId,
    {
      provider: 'anthropic' | 'openai';
      subscribeUrl: string;
      usageUrl: string;
      plans: { name: string; price: string }[];
      notIncluded: string;
      limitsNote: string;
    }
  >;
  typicalUsage: {
    codingTask: { inputTokens: [number, number]; cachedShare: number; outputTokens: [number, number] };
    planningCall: { inputTokens: [number, number]; cachedShare: number; outputTokens: [number, number] };
    tasksPerSprint: [number, number];
  };
}

export interface PlatformConfig {
  dir: string;
  tools: ToolsConfig;
  models: ModelsConfig;
  pricing: PricingConfig;
}

export function defaultConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.AIDP_CONFIG_DIR ? path.resolve(env.AIDP_CONFIG_DIR) : path.join(PLATFORM_ROOT, 'config');
}

export function loadPlatformConfig(dir: string = defaultConfigDir()): PlatformConfig {
  return {
    dir,
    tools: readJson<ToolsConfig>(path.join(dir, 'tools.json')),
    models: readJson<ModelsConfig>(path.join(dir, 'models.json')),
    pricing: readJson<PricingConfig>(path.join(dir, 'pricing.json')),
  };
}

export function providerOf(config: PlatformConfig, tool: ToolId): 'anthropic' | 'openai' {
  return config.tools.tools[tool].provider ?? (tool === 'claude' ? 'anthropic' : 'openai');
}

export function findModel(config: PlatformConfig, tool: ToolId, modelId: string): ModelEntry | null {
  return config.models[tool].models.find((m) => m.id === modelId) ?? null;
}
