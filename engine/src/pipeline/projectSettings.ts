/** Per-project settings: base branch, verification command override, files every task may touch. */
import type { App } from '../app.ts';
import { UserError } from '../errors.ts';
import { readProjectConfig, writeProjectConfig } from '../home.ts';
import type { ProjectConfig } from '../types.ts';
import { commandProblem } from '../util/command.ts';
import { unsafeRelativePathReason } from '../util/paths.ts';

export interface ProjectSettingsPatch {
  baseBranch?: string;
  verificationCommand?: string | null;
  alwaysAllowedFiles?: string[];
  startCommand?: string | null;
}

export function saveProjectSettings(app: App, projectId: string, patch: ProjectSettingsPatch): ProjectConfig {
  const project = readProjectConfig(app.homeDir, projectId);
  const next = { ...project };
  if (patch.baseBranch !== undefined) {
    const branch = patch.baseBranch.trim();
    if (!/^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/.test(branch)) throw new UserError('INVALID_BRANCH', `"${branch}" is not a valid branch name.`);
    // Changing the base branch while work is in flight would move the ground under open pull requests.
    if (branch !== project.baseBranch && (project.stage === 'sprint_running' || project.stage === 'done')) {
      throw new UserError('BASE_BRANCH_LOCKED', 'The main branch cannot be changed once tasks have been started.');
    }
    next.baseBranch = branch;
  }
  if (patch.verificationCommand !== undefined) {
    const command = patch.verificationCommand?.trim() || null;
    if (command) {
      const problem = commandProblem(command);
      if (problem) throw new UserError('INVALID_COMMAND', `The check command cannot be used: ${problem}.`);
    }
    next.verificationCommand = command;
  }
  if (patch.startCommand !== undefined) {
    const command = patch.startCommand?.trim() || null;
    if (command) {
      const problem = commandProblem(command);
      if (problem) throw new UserError('INVALID_COMMAND', `The start command cannot be used: ${problem}.`);
    }
    next.startCommand = command;
  }
  if (patch.alwaysAllowedFiles !== undefined) {
    const files = patch.alwaysAllowedFiles.map((f) => f.trim()).filter(Boolean);
    for (const f of files) {
      const reason = unsafeRelativePathReason(f);
      if (reason) throw new UserError('UNSAFE_PATH', `"${f}" is not allowed: ${reason}.`);
    }
    next.alwaysAllowedFiles = files;
  }
  writeProjectConfig(app.homeDir, next);
  return next;
}
