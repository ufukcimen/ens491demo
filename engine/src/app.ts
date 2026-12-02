/**
 * Application wiring. `createApp` gathers everything that depends on the
 * machine (home folder, environment, configuration, secret store); the
 * functions below turn that into the contexts the pipeline and the execution
 * engine work with. The CLI and the HTTP server are thin wrappers around
 * these functions and the ones in `pipeline/` and `execution/`.
 */
import path from 'node:path';
import { apiKeySecretName } from './billing.ts';
import { loadPlatformConfig, type PlatformConfig } from './config.ts';
import { UserError } from './errors.ts';
import type { EngineContext } from './execution/context.ts';
import { reconcile } from './execution/recover.ts';
import { createTokenProvider } from './github/access.ts';
import { PracticeGitHub } from './github/practice.ts';
import { RestGitHub } from './github/rest.ts';
import type { GitHubClient } from './github/types.ts';
import { projectPaths, readProjectConfig, requireActiveProjectId, resolveHomeDir } from './home.ts';
import { apiProviderFor, ExampleProvider, ToolTextProvider, type TextProvider } from './pipeline/providers.ts';
import { loadPlan } from './plan/loader.ts';
import { createRunnerRegistry, type CodingRunner, type RunnerRegistry } from './runners/index.ts';
import type { RawSprintPlan, RawTaskPlan, RequirementsDoc } from './schemas.ts';
import { createSecretStore, type SecretStore } from './secrets.ts';
import { loadSettings, saveSettings, type Settings } from './settings.ts';
import { StateStore } from './state.ts';
import type { SummaryWriter } from './summary.ts';
import { doctor, type DoctorReport } from './tools/detect.ts';
import type { ProjectConfig } from './types.ts';
import { readJsonIfExists } from './util/fs.ts';

export interface AppOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  config?: PlatformConfig;
  secrets?: SecretStore;
  now?: () => Date;
  /** Test seams. Production code never sets these. */
  github?: GitHubClient;
  runners?: Record<string, CodingRunner>;
  provider?: TextProvider;
}

export interface App {
  homeDir: string;
  env: NodeJS.ProcessEnv;
  config: PlatformConfig;
  secrets: SecretStore;
  now: () => Date;
  overrides: Pick<AppOptions, 'github' | 'runners' | 'provider'>;
}

export function createApp(options: AppOptions = {}): App {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? resolveHomeDir(env);
  return {
    homeDir,
    env,
    config: options.config ?? loadPlatformConfig(),
    secrets: options.secrets ?? createSecretStore(homeDir, env),
    now: options.now ?? (() => new Date()),
    overrides: { github: options.github, runners: options.runners, provider: options.provider },
  };
}

export function getSettings(app: App): Settings {
  return loadSettings(app.homeDir, app.config);
}

export function updateSettings(app: App, change: (settings: Settings) => Settings): Settings {
  return saveSettings(app.homeDir, change(getSettings(app)), app.config);
}

export function githubFor(app: App, host: 'github' | 'practice'): GitHubClient {
  if (app.overrides.github) return app.overrides.github;
  if (host === 'practice') return new PracticeGitHub(path.join(app.homeDir, 'practice-github'), { env: app.env }, { autoPullRequests: true });
  return new RestGitHub(app.config, createTokenProvider({ config: app.config, env: app.env, secrets: app.secrets }));
}

export function currentHost(app: App): 'github' | 'practice' {
  return getSettings(app).practiceMode ? 'practice' : 'github';
}

export function runnersFor(app: App): RunnerRegistry {
  return createRunnerRegistry({ config: app.config, env: app.env }, app.overrides.runners);
}

/**
 * The planning model for the current settings:
 * practice mode -> built-in example; subscription -> the coding tool with all
 * tools disabled; API billing -> the provider API with the stored key.
 */
export async function providerFor(app: App, settings: Settings = getSettings(app), host?: 'github' | 'practice'): Promise<TextProvider> {
  if (app.overrides.provider) return app.overrides.provider;
  // For an existing project its own kind decides; the practice-mode setting only matters before a project exists.
  if ((host ?? (settings.practiceMode ? 'practice' : 'github')) === 'practice') return new ExampleProvider();
  const tool = settings.codingTool;
  if (settings.billing[tool] === 'api') {
    const key = await app.secrets.get(apiKeySecretName(app.config, tool));
    if (!key) {
      throw new UserError(
        'MISSING_API_KEY',
        `API billing is selected for ${app.config.tools.tools[tool].displayName}, but no API key is stored. Add one in Setup or switch to subscription billing.`,
      );
    }
    return apiProviderFor(app.config, tool, key);
  }
  return new ToolTextProvider(runnersFor(app).get(tool), tool, { settings, config: app.config, secrets: app.secrets, env: app.env });
}

export async function runDoctor(app: App): Promise<DoctorReport> {
  const settings = getSettings(app);
  const github = githubFor(app, settings.practiceMode ? 'practice' : 'github');
  return doctor({ config: app.config, env: app.env, settings, secrets: app.secrets }, () => github.validateAccess());
}

export interface ProjectFiles {
  project: ProjectConfig;
  requirementsDraft: RequirementsDoc | null;
  requirements: RequirementsDoc | null;
  taskPlan: RawTaskPlan | null;
  sprintPlan: RawSprintPlan | null;
  overview: { fileTree: string[]; readme: string | null } | null;
}

export function resolveProjectId(app: App, projectId?: string | null): string {
  return projectId ?? requireActiveProjectId(app.homeDir);
}

export function readProjectFiles(app: App, projectId?: string | null): ProjectFiles {
  const id = resolveProjectId(app, projectId);
  const paths = projectPaths(app.homeDir, id);
  return {
    project: readProjectConfig(app.homeDir, id),
    requirementsDraft: readJsonIfExists<RequirementsDoc>(paths.requirementsDraft),
    requirements: readJsonIfExists<RequirementsDoc>(paths.requirements),
    taskPlan: readJsonIfExists<RawTaskPlan>(paths.taskPlan),
    sprintPlan: readJsonIfExists<RawSprintPlan>(paths.sprintPlan),
    overview: readJsonIfExists<{ fileTree: string[]; readme: string | null }>(paths.overview),
  };
}

/** The execution engine for a project whose task plan and sprint plan exist and are valid. */
export async function openEngine(app: App, projectId?: string | null, options: { recover?: boolean } = {}): Promise<EngineContext> {
  const id = resolveProjectId(app, projectId);
  const files = readProjectFiles(app, id);
  if (!files.taskPlan || !files.sprintPlan) {
    throw new UserError('NO_PLAN', 'This project has no complete plan yet. Finish the requirements, decomposition and sprint planning steps first.');
  }
  const settings = getSettings(app);
  const loaded = loadPlan(files.taskPlan, files.sprintPlan, { requirements: files.requirements });
  const paths = projectPaths(app.homeDir, id);
  const summaryWriter: SummaryWriter = async ({ system, payload }) => {
    const provider = await providerFor(app, settings, files.project.repo.host);
    const model = settings.models[settings.codingTool].requirements;
    return (await provider.complete({ system, input: payload, model, purpose: 'summary' })).text;
  };
  const ctx: EngineContext = {
    homeDir: app.homeDir,
    config: app.config,
    settings,
    project: files.project,
    paths,
    plan: loaded.plan,
    planHash: loaded.hash,
    requirements: files.requirements,
    store: new StateStore(paths.state, id, { now: app.now }),
    github: githubFor(app, files.project.repo.host),
    runners: runnersFor(app),
    secrets: app.secrets,
    env: app.env,
    now: app.now,
    summaryWriter: files.project.repo.host === 'practice' ? null : summaryWriter,
  };
  if (options.recover !== false) await reconcile(ctx);
  return ctx;
}
