/**
 * Project setup: create or connect the repository, clone it into the
 * workspace and make the initial commit. All of it is program code; no model
 * is involved. Creating a repository needs an explicit confirmation that
 * shows owner, name and visibility. Setting up never overwrites or deletes anything.
 *
 * Deleting a project removes only the platform's own records of it, and only
 * once its repository is gone from GitHub; the platform never deletes a
 * repository or the project's folder in the workspace.
 */
import fs from 'node:fs';
import { currentHost, getSettings, githubFor, type App } from '../app.ts';
import { GitHubError, UserError, errorMessage } from '../errors.ts';
import { cloneRepo, ensureIdentity, headSha, initialCommit, listTrackedFiles, remoteBranchExists, type GitAuth } from '../git.ts';
import { listProjectIds, projectPaths, readProjectConfig, removeProject, setActiveProjectId, writeProjectConfig } from '../home.ts';
import type { ProjectConfig } from '../types.ts';
import { readJsonIfExists, writeJsonAtomic } from '../util/fs.ts';
import { resolveInside, slugify } from '../util/paths.ts';
import path from 'node:path';

export interface InitInput {
  name: string;
  /** "owner/name" */
  repo: string;
  /** true: create a new repository. false: use an existing one. */
  create: boolean;
  visibility?: 'private' | 'public';
  baseBranch?: string;
}

export interface InitPreview {
  projectId: string;
  name: string;
  action: 'create' | 'connect';
  owner: string;
  repoName: string;
  visibility: 'private' | 'public';
  baseBranch: string;
  host: 'github' | 'practice';
  login: string | null;
  repoPath: string;
  worktreesPath: string;
  /** What will happen, in plain sentences, for the confirmation dialog. */
  steps: string[];
}

const NAME = /^[A-Za-z0-9_.-]+$/;
const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+(?<!\/)(?<!\.lock)$/;

function parseInput(app: App, input: InitInput) {
  const name = input.name?.trim();
  if (!name) throw new UserError('INVALID_NAME', 'Give the project a name.');
  const parts = (input.repo ?? '').trim().split('/');
  if (parts.length !== 2 || !NAME.test(parts[0]!) || !NAME.test(parts[1]!) || parts[1] === '.' || parts[1] === '..') {
    throw new UserError('INVALID_REPO', 'The repository must be written as owner/name, using letters, digits, ".", "-" and "_" only.');
  }
  const baseBranch = (input.baseBranch ?? 'main').trim();
  if (!BRANCH.test(baseBranch)) throw new UserError('INVALID_BRANCH', `"${baseBranch}" is not a valid branch name.`);
  const projectId = slugify(name);
  if (listProjectIds(app.homeDir).includes(projectId)) {
    throw new UserError('PROJECT_EXISTS', `A project named "${projectId}" already exists on this computer. Choose another project name.`);
  }
  const settings = getSettings(app);
  const repoPath = resolveInside(settings.workspaceDir, projectId, 'repo');
  const worktreesPath = resolveInside(settings.workspaceDir, projectId, 'worktrees');
  if (fs.existsSync(repoPath) && fs.readdirSync(repoPath).length > 0) {
    throw new UserError('WORKSPACE_OCCUPIED', `The folder ${repoPath} already exists and is not empty. Choose another project name or workspace location; nothing was changed.`);
  }
  return { name, owner: parts[0]!, repoName: parts[1]!, baseBranch, projectId, repoPath, worktreesPath, visibility: input.visibility ?? 'private' };
}

/** Shows what `initProject` would do. Changes nothing, creates nothing. */
export async function previewInit(app: App, input: InitInput): Promise<InitPreview> {
  const p = parseInput(app, input);
  const host = currentHost(app);
  const access = await githubFor(app, host).validateAccess();
  const where = host === 'practice' ? 'on this computer (practice mode, not on GitHub)' : 'on GitHub';
  const steps = input.create
    ? [
        `Create a new ${p.visibility} repository ${p.owner}/${p.repoName} ${where}.`,
        `Copy it to ${p.repoPath}.`,
        `Make the first commit on the branch "${p.baseBranch}" and upload it.`,
      ]
    : [`Connect to the existing repository ${p.owner}/${p.repoName} ${where}.`, `Copy it to ${p.repoPath}.`, 'The repository itself is not changed by this step.'];
  return {
    projectId: p.projectId,
    name: p.name,
    action: input.create ? 'create' : 'connect',
    owner: p.owner,
    repoName: p.repoName,
    visibility: p.visibility,
    baseBranch: p.baseBranch,
    host,
    login: access.ok ? access.login : null,
    repoPath: p.repoPath,
    worktreesPath: p.worktreesPath,
    steps,
  };
}

export async function buildOverview(repoPath: string, app: App): Promise<{ fileTree: string[]; readme: string | null; hasCode: boolean }> {
  const files = await listTrackedFiles(repoPath, { env: app.env });
  const trivial = /^(readme(\.\w+)?|license(\.\w+)?|\.gitignore|\.gitattributes)$/i;
  const hasCode = files.some((f) => !trivial.test(f));
  const readmeFile = files.find((f) => /^readme(\.md|\.txt)?$/i.test(f));
  let readme: string | null = null;
  if (readmeFile) {
    try {
      readme = fs.readFileSync(path.join(repoPath, readmeFile), 'utf8').slice(0, 8000);
    } catch {
      readme = null;
    }
  }
  return { fileTree: files.slice(0, 500), readme, hasCode };
}

export async function initProject(app: App, input: InitInput, options: { confirmed: boolean }): Promise<ProjectConfig> {
  const p = parseInput(app, input);
  const host = currentHost(app);
  const github = githubFor(app, host);
  const git = { env: app.env };

  const access = await github.validateAccess();
  if (!access.ok) {
    throw new GitHubError('no_access', `${access.message}${access.missing.length ? ` Missing: ${access.missing.join(' ')}` : ''}`);
  }
  if (input.create && options.confirmed !== true) {
    throw new UserError('CONFIRMATION_REQUIRED', `Creating the ${p.visibility} repository ${p.owner}/${p.repoName} needs your confirmation.`, await previewInit(app, input));
  }

  const ref = { owner: p.owner, name: p.repoName };
  let info = await github.getRepo(ref);
  let created = false;
  if (input.create) {
    if (info) throw new GitHubError('name_taken', `A repository named ${p.owner}/${p.repoName} already exists. Choose another name; nothing was changed.`);
    info = await github.createRepo({ ...ref, private: p.visibility === 'private', description: `${p.name} (built with the AI Delivery Platform)` });
    created = true;
  } else {
    if (!info) throw new GitHubError('not_found', `The repository ${p.owner}/${p.repoName} was not found, or your GitHub access cannot see it.`);
    const repoAccess = await github.validateAccess(ref);
    if (!repoAccess.ok) throw new GitHubError('insufficient_permissions', `${repoAccess.message}`);
  }

  const auth: GitAuth = { token: (await github.gitAuth()).token, helperDir: path.join(app.homeDir, 'bin') };
  const createdNote = created ? ` The repository ${p.owner}/${p.repoName} was created and has been left as it is.` : '';
  let hadExistingCode = false;
  let baseBranch = p.baseBranch;
  try {
    await cloneRepo(info.cloneUrl, p.repoPath, git, auth);
    const login = access.login ?? 'user';
    await ensureIdentity(p.repoPath, git, { name: login, email: `${login}@users.noreply.github.com` });
    if (!(await headSha(p.repoPath, git))) {
      // An empty repository (new, or existing without commits): make the first commit.
      await initialCommit(p.repoPath, baseBranch, { 'README.md': `# ${p.name}\n\nThis project is built with the AI Delivery Platform.\n` }, 'Initial commit', git, auth);
    } else {
      if (!input.baseBranch) baseBranch = info.defaultBranch;
      if (!(await remoteBranchExists(p.repoPath, baseBranch, git))) {
        throw new UserError('NO_BASE_BRANCH', `The repository has no branch named "${baseBranch}". Choose its existing base branch (its default branch is "${info.defaultBranch}").`);
      }
    }
  } catch (e) {
    throw new UserError('PROJECT_SETUP_FAILED', `The local copy could not be prepared: ${errorMessage(e)}${createdNote}`);
  }

  const overview = await buildOverview(p.repoPath, app);
  hadExistingCode = overview.hasCode;
  const project: ProjectConfig = {
    schemaVersion: 1,
    id: p.projectId,
    name: p.name,
    repo: { owner: p.owner, name: p.repoName, url: info.htmlUrl, cloneUrl: info.cloneUrl, visibility: info.private ? 'private' : 'public', host },
    baseBranch,
    repoPath: p.repoPath,
    worktreesPath: p.worktreesPath,
    verificationCommand: null,
    alwaysAllowedFiles: ['package-lock.json'],
    hadExistingCode,
    stage: 'set_up',
    createdAt: app.now().toISOString(),
  };
  writeProjectConfig(app.homeDir, project);
  // Planning agents get an overview of existing code so the plan builds on what is there.
  if (hadExistingCode) writeJsonAtomic(projectPaths(app.homeDir, project.id).overview, { fileTree: overview.fileTree, readme: overview.readme });
  setActiveProjectId(app.homeDir, project.id);
  return project;
}

export type DeleteProjectResult =
  /** The repository still exists on GitHub: nothing was deleted. */
  | { deleted: false; name: string; repo: string; repoUrl: string }
  | {
      deleted: true;
      name: string;
      repo: string;
      host: 'github' | 'practice';
      /** The project's folder in the workspace, which is left as it is (null when there is none). */
      keptFolder: string | null;
    };

/**
 * Deletes a project from the platform, but only when its repository no longer
 * exists on GitHub. While the repository exists, nothing is changed and its
 * address is returned so the user can delete it there first. A practice
 * project has no repository on GitHub and is deleted straight away.
 *
 * When GitHub cannot be asked (no sign-in, no connection), this fails and
 * nothing is deleted.
 */
export async function deleteProject(app: App, projectId: string): Promise<DeleteProjectResult> {
  const project = readProjectConfig(app.homeDir, projectId);
  const repo = `${project.repo.owner}/${project.repo.name}`;
  if (project.repo.host === 'github') {
    const info = await githubFor(app, 'github').getRepo({ owner: project.repo.owner, name: project.repo.name });
    if (info) return { deleted: false, name: project.name, repo: `${info.owner}/${info.name}`, repoUrl: info.htmlUrl };
  }
  const state = readJsonIfExists<{ tasks?: Record<string, { status?: string }> }>(projectPaths(app.homeDir, projectId).state);
  const busy = Object.entries(state?.tasks ?? {}).filter(([, t]) => t.status === 'RUNNING' || t.status === 'VERIFYING').map(([id]) => id);
  if (busy.length) {
    throw new UserError('PROJECT_BUSY', `"${project.name}" has work in progress (${busy.join(', ')}). Cancel it first, then delete the project; nothing was deleted.`);
  }
  removeProject(app.homeDir, projectId);
  return { deleted: true, name: project.name, repo, host: project.repo.host, keptFolder: fs.existsSync(project.repoPath) ? project.repoPath : null };
}
