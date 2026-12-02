/**
 * User settings. Stored as `<home>/settings.json`. Never contains secrets.
 * Every limit the engine applies is a setting.
 */
import path from 'node:path';
import { z } from 'zod';
import type { PlatformConfig } from './config.ts';
import { UserError } from './errors.ts';
import { defaultWorkspaceDir } from './home.ts';
import type { ModelRole, ToolId } from './types.ts';
import { readJsonIfExists, writeJsonAtomic } from './util/fs.ts';

const roleModels = z.strictObject({
  requirements: z.string().min(1),
  decomposition: z.string().min(1),
  sprintPlanning: z.string().min(1),
  coding: z.string().min(1),
});

export const SettingsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** First-run setup finished. */
  setupComplete: z.boolean(),
  /**
   * Practice mode: no GitHub account, no AI usage. Uses a stand-in repository
   * host on this computer, the simulated coding agent and the built-in example plan.
   */
  practiceMode: z.boolean(),
  codingTool: z.enum(['claude', 'codex']),
  billing: z.strictObject({ claude: z.enum(['subscription', 'api']), codex: z.enum(['subscription', 'api']) }),
  models: z.strictObject({ claude: roleModels, codex: roleModels }),
  /** How many AI tasks may run at the same time. */
  concurrency: z.number().int().min(1).max(8),
  /** A coding run that takes longer than this fails. */
  timeoutMinutes: z.number().min(0.01).max(24 * 60),
  /** A planning call that takes longer than this fails. */
  planningTimeoutMinutes: z.number().min(0.01).max(120),
  /** Maximum agent turns per coding run. */
  maxTurns: z.number().int().min(1).max(1000),
  /** Cost budget per task in USD (null = no cost budget). */
  budgetUsdPerTask: z.number().positive().nullable(),
  /** Token budget per task (input + output; null = no token budget). */
  tokenBudgetPerTask: z.number().int().positive().nullable(),
  /** How many times a failed task may be retried. Retries are always explicit. */
  retryLimit: z.number().int().min(0).max(10),
  /** How many times invalid planner output is sent back for repair. */
  repairAttempts: z.number().int().min(0).max(5),
  /** Folder that holds the local copies of target projects. */
  workspaceDir: z.string().min(1),
  uiMode: z.enum(['guided', 'expert']),
  /** Let the planning model write the plain-language change summary (otherwise a factual one is generated). */
  aiSummaries: z.boolean(),
});

export type Settings = z.infer<typeof SettingsSchema>;

export function defaultSettings(config: PlatformConfig): Settings {
  return {
    schemaVersion: 1,
    setupComplete: false,
    practiceMode: false,
    codingTool: 'claude',
    billing: { claude: 'subscription', codex: 'subscription' },
    models: {
      claude: { ...config.models.claude.defaults },
      codex: { ...config.models.codex.defaults },
    },
    concurrency: 2,
    timeoutMinutes: 30,
    planningTimeoutMinutes: 10,
    maxTurns: 80,
    budgetUsdPerTask: 5,
    tokenBudgetPerTask: null,
    retryLimit: 2,
    repairAttempts: 2,
    workspaceDir: defaultWorkspaceDir(),
    uiMode: 'guided',
    aiSummaries: true,
  };
}

export function settingsFile(homeDir: string): string {
  return path.join(homeDir, 'settings.json');
}

function check(settings: unknown, config: PlatformConfig): Settings {
  const parsed = SettingsSchema.safeParse(settings);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.') || 'settings'}: ${i.message}`).join('; ');
    throw new UserError('INVALID_SETTINGS', `These settings are not valid: ${detail}`);
  }
  for (const tool of ['claude', 'codex'] as ToolId[]) {
    const known = new Set(config.models[tool].models.map((m) => m.id));
    for (const role of Object.keys(parsed.data.models[tool]) as ModelRole[]) {
      const model = parsed.data.models[tool][role];
      if (!known.has(model)) {
        throw new UserError(
          'UNKNOWN_MODEL',
          `"${model}" is not in the model list for ${tool} (config/models.json). Known models: ${[...known].join(', ')}.`,
        );
      }
    }
  }
  if (!path.isAbsolute(parsed.data.workspaceDir)) {
    throw new UserError('INVALID_SETTINGS', 'The workspace location must be an absolute folder path.');
  }
  return parsed.data;
}

export function loadSettings(homeDir: string, config: PlatformConfig): Settings {
  const stored = readJsonIfExists<Partial<Settings>>(settingsFile(homeDir));
  const defaults = defaultSettings(config);
  if (!stored) return defaults;
  // Fill in settings added by a newer version; unknown keys are rejected by the schema.
  const merged = {
    ...defaults,
    ...stored,
    billing: { ...defaults.billing, ...stored.billing },
    models: {
      claude: { ...defaults.models.claude, ...stored.models?.claude },
      codex: { ...defaults.models.codex, ...stored.models?.codex },
    },
  };
  return check(merged, config);
}

export function saveSettings(homeDir: string, settings: Settings, config: PlatformConfig): Settings {
  const valid = check(settings, config);
  writeJsonAtomic(settingsFile(homeDir), valid);
  return valid;
}

function parseValue(raw: string): unknown {
  const v = raw.trim();
  if (v === 'null' || v === 'none') return null;
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v !== '' && !Number.isNaN(Number(v))) return Number(v);
  return raw;
}

/** `settings set concurrency 3`, `settings set models.claude.coding sonnet`, ... */
export function setSettingByPath(settings: Settings, keyPath: string, rawValue: string, config: PlatformConfig): Settings {
  const keys = keyPath.split('.');
  const next = structuredClone(settings) as unknown as Record<string, unknown>;
  let node = next;
  for (const key of keys.slice(0, -1)) {
    const child = node[key];
    if (typeof child !== 'object' || child === null) throw new UserError('UNKNOWN_SETTING', `There is no setting "${keyPath}".`);
    node = child as Record<string, unknown>;
  }
  const last = keys[keys.length - 1]!;
  if (!(last in node)) throw new UserError('UNKNOWN_SETTING', `There is no setting "${keyPath}".`);
  const current = node[last];
  if (typeof current === 'object' && current !== null) {
    throw new UserError('UNKNOWN_SETTING', `"${keyPath}" is a group of settings; set one of: ${Object.keys(current).map((k) => `${keyPath}.${k}`).join(', ')}.`);
  }
  node[last] = typeof current === 'string' ? rawValue : parseValue(rawValue);
  return check(next, config);
}

export function listSettingKeys(settings: Settings): string[] {
  const out: string[] = [];
  const walk = (node: unknown, prefix: string) => {
    if (typeof node === 'object' && node !== null) {
      for (const [k, v] of Object.entries(node)) walk(v, prefix ? `${prefix}.${k}` : k);
    } else if (prefix !== 'schemaVersion') {
      out.push(prefix);
    }
  };
  walk(settings, '');
  return out;
}
