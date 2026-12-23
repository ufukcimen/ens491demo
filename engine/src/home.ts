/**
 * Where the platform keeps its own data. Nothing here lives inside the
 * platform repository or inside a target project's repository.
 *
 *   <home>/settings.json                 user settings (no secrets)
 *   <home>/secrets.json                  only when no OS keychain is available (mode 0600)
 *   <home>/active-project.json           which project the CLI/UI is working on
 *   <home>/projects/<id>/project.json    project configuration and stage
 *   <home>/projects/<id>/requirements*.json, task-plan.json, sprint-plan.json
 *   <home>/projects/<id>/state.json      execution state
 *   <home>/projects/<id>/logs/<task>/attempt-<n>/...
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UserError } from './errors.ts';
import type { ProjectConfig } from './types.ts';
import { ensureDir, readJsonIfExists, writeJsonAtomic } from './util/fs.ts';
import { resolveInside } from './util/paths.ts';

export function resolveHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.AIDP_HOME && env.AIDP_HOME.trim() ? env.AIDP_HOME : path.join(os.homedir(), '.ai-delivery'));
}

export function defaultWorkspaceDir(): string {
  return path.join(os.homedir(), 'ai-delivery-workspace');
}

export interface ProjectPaths {
  dir: string;
  config: string;
  requirementsInput: string;
  requirementsDraft: string;
  requirements: string;
  taskPlan: string;
  sprintPlan: string;
  state: string;
  logs: string;
  overview: string;
}

export function projectPaths(homeDir: string, projectId: string): ProjectPaths {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(projectId)) throw new UserError('INVALID_PROJECT_ID', `"${projectId}" is not a valid project id.`);
  const dir = resolveInside(homeDir, 'projects', projectId);
  return {
    dir,
    config: path.join(dir, 'project.json'),
    requirementsInput: path.join(dir, 'requirements-input.txt'),
    requirementsDraft: path.join(dir, 'requirements.draft.json'),
    requirements: path.join(dir, 'requirements.json'),
    taskPlan: path.join(dir, 'task-plan.json'),
    sprintPlan: path.join(dir, 'sprint-plan.json'),
    state: path.join(dir, 'state.json'),
    logs: path.join(dir, 'logs'),
    overview: path.join(dir, 'repo-overview.json'),
  };
}

export function listProjectIds(homeDir: string): string[] {
  const dir = path.join(homeDir, 'projects');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'project.json')))
    .map((e) => e.name)
    .sort();
}

export function readProjectConfig(homeDir: string, projectId: string): ProjectConfig {
  const config = readJsonIfExists<ProjectConfig>(projectPaths(homeDir, projectId).config);
  if (!config) throw new UserError('NO_PROJECT', `There is no project "${projectId}". Create one first.`);
  return config;
}

export function writeProjectConfig(homeDir: string, config: ProjectConfig): void {
  const paths = projectPaths(homeDir, config.id);
  ensureDir(paths.dir);
  writeJsonAtomic(paths.config, config);
}

export function getActiveProjectId(homeDir: string): string | null {
  const data = readJsonIfExists<{ projectId?: string }>(path.join(homeDir, 'active-project.json'));
  const id = data?.projectId;
  if (!id) return null;
  return listProjectIds(homeDir).includes(id) ? id : null;
}

export function setActiveProjectId(homeDir: string, projectId: string): void {
  readProjectConfig(homeDir, projectId);
  writeJsonAtomic(path.join(homeDir, 'active-project.json'), { projectId });
}

/**
 * Removes the platform's own records of a project (configuration, plans, state, logs).
 * The project's folder in the workspace and its repository are not touched.
 */
export function removeProject(homeDir: string, projectId: string): void {
  const { dir } = projectPaths(homeDir, projectId);
  const activeFile = path.join(homeDir, 'active-project.json');
  if (readJsonIfExists<{ projectId?: string }>(activeFile)?.projectId === projectId) fs.rmSync(activeFile, { force: true });
  // Retries: on Windows a file that was just read can be locked for a moment.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export function requireActiveProjectId(homeDir: string): string {
  const id = getActiveProjectId(homeDir);
  if (!id) throw new UserError('NO_ACTIVE_PROJECT', 'There is no project yet. Create one first (Project screen, or "aidp init").');
  return id;
}
