/**
 * Test harness: a complete project in temporary folders, with a local
 * stand-in for GitHub, the simulated agent and in-memory secrets. No network,
 * no real coding tools, no real GitHub.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadPlatformConfig, type PlatformConfig } from '../config.ts';
import type { EngineContext } from '../execution/context.ts';
import { cloneRepo, initialCommit } from '../git.ts';
import { PracticeGitHub } from '../github/practice.ts';
import { projectPaths, writeProjectConfig } from '../home.ts';
import { loadPlan } from '../plan/loader.ts';
import { findGitBash } from '../runners/claude.ts';
import { createRunnerRegistry, type CodingRunner } from '../runners/index.ts';
import type { RawSprintPlan, RawTaskPlan, RequirementsDoc } from '../schemas.ts';
import { MemorySecretStore } from '../secrets.ts';
import { defaultSettings, type Settings } from '../settings.ts';
import { approveInState, StateStore } from '../state.ts';
import type { ProjectConfig } from '../types.ts';
import { exec } from '../util/exec.ts';
import { writeJsonAtomic } from '../util/fs.ts';
import { envValue, isWindows } from '../util/windows.ts';
import { smallSprintPlan, smallTaskPlan, tempDir } from './fixtures.ts';

/** A clean environment for child processes: fixed Git identity, no user or system Git config, no stray credentials. */
export function testEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const emptyConfig = path.join(tempDir('aidp-gitconfig-'), 'gitconfig');
  fs.writeFileSync(emptyConfig, '');
  return {
    PATH: envValue(process.env, 'PATH'),
    HOME: tempDir('aidp-home-'),
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test User',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test User',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    ...extra,
  };
}

export function testConfig(): PlatformConfig {
  const config = loadPlatformConfig();
  // Only what the test puts on PATH may be found.
  config.tools.extraSearchPaths = [];
  return config;
}

export interface TestProject {
  ctx: EngineContext;
  homeDir: string;
  workspace: string;
  github: PracticeGitHub;
  repoPath: string;
  git: (cwd: string, ...args: string[]) => Promise<string>;
}

export interface TestProjectOptions {
  taskPlan?: RawTaskPlan;
  sprintPlan?: RawSprintPlan;
  requirements?: RequirementsDoc | null;
  settings?: Partial<Settings>;
  env?: Record<string, string>;
  runners?: Record<string, CodingRunner>;
  approve?: boolean;
  /** Files of the initial commit on the base branch. */
  initialFiles?: Record<string, string>;
  secrets?: MemorySecretStore;
  /** Kind of project. `github` behaves like a real project (the injected host client is still the local stand-in). */
  host?: 'github' | 'practice';
}

export async function createTestProject(options: TestProjectOptions = {}): Promise<TestProject> {
  const homeDir = tempDir('aidp-home-');
  const workspace = tempDir('aidp-ws-');
  const env = testEnv(options.env);
  const config = testConfig();
  const settings: Settings = { ...defaultSettings(config), workspaceDir: workspace, timeoutMinutes: 0.5, aiSummaries: false, ...options.settings };
  const gitCtx = { env };
  const github = new PracticeGitHub(path.join(homeDir, 'practice-github'), gitCtx);
  const info = await github.createRepo({ owner: 'demo', name: 'app', private: true });
  const repoPath = path.join(workspace, 'app', 'repo');
  await cloneRepo(info.cloneUrl, repoPath, gitCtx, null);
  await initialCommit(repoPath, 'main', options.initialFiles ?? { 'README.md': '# app\n', '.gitignore': 'node_modules/\n' }, 'Initial commit', gitCtx, null);

  const project: ProjectConfig = {
    schemaVersion: 1,
    id: 'app',
    name: 'App',
    repo: { owner: 'demo', name: 'app', url: info.htmlUrl, cloneUrl: info.cloneUrl, visibility: 'private', host: options.host ?? 'practice' },
    baseBranch: 'main',
    repoPath,
    worktreesPath: path.join(workspace, 'app', 'worktrees'),
    verificationCommand: null,
    alwaysAllowedFiles: ['package-lock.json'],
    hadExistingCode: false,
    stage: 'planned',
    createdAt: new Date().toISOString(),
  };
  writeProjectConfig(homeDir, project);
  const paths = projectPaths(homeDir, project.id);
  const taskPlan = options.taskPlan ?? smallTaskPlan();
  const sprintPlan = options.sprintPlan ?? smallSprintPlan();
  writeJsonAtomic(paths.taskPlan, taskPlan);
  writeJsonAtomic(paths.sprintPlan, sprintPlan);
  const requirements = options.requirements ?? null;
  if (requirements) writeJsonAtomic(paths.requirements, requirements);
  const loaded = loadPlan(taskPlan, sprintPlan, { requirements });
  const store = new StateStore(paths.state, project.id);
  if (options.approve !== false) {
    store.update((s) =>
      approveInState(
        s,
        loaded.plan.sprints.map((sp) => sp.id),
        loaded.hash,
        new Date(),
      ),
    );
  }
  const ctx: EngineContext = {
    homeDir,
    config,
    settings,
    project,
    paths,
    plan: loaded.plan,
    planHash: loaded.hash,
    requirements,
    store,
    github,
    runners: createRunnerRegistry({ config, env }, options.runners),
    secrets: options.secrets ?? new MemorySecretStore(),
    env,
    now: () => new Date(),
    summaryWriter: null,
  };
  const git = async (cwd: string, ...args: string[]) => {
    const r = await exec('git', args, { cwd, env });
    if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  return { ctx, homeDir, workspace, github, repoPath, git };
}

/** The folder of the Git installation on Windows; its Unix tools run the fake executables there. */
function gitForWindows(): string {
  const bash = findGitBash(process.env);
  if (!bash) throw new Error('The tests need Git for Windows.');
  return path.dirname(path.dirname(bash));
}

/** A PATH with the given folders, Git and the basic system tools, and nothing else (no coding tools). */
export function systemPath(...dirs: string[]): string {
  const system = isWindows ? [path.join(gitForWindows(), 'cmd'), path.join(gitForWindows(), 'usr', 'bin'), path.join(process.env.SystemRoot!, 'System32')] : ['/usr/bin', '/bin'];
  return [...dirs, ...system].join(path.delimiter);
}

/** Creates a fake executable (a small shell script) in `dir` and returns its path. On Windows a wrapper starts the script, as with tools installed by npm. */
export function fakeExecutable(dir: string, name: string, script: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  if (!isWindows) return file;
  fs.writeFileSync(`${file}.cmd`, `@"${path.join(gitForWindows(), 'bin', 'sh.exe')}" "%~dp0${name}" %*\r\n`);
  return `${file}.cmd`;
}
