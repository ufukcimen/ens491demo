/**
 * Git operations, always with argument arrays and always conservative:
 * one worktree and one branch per task, never the base branch, no force-push,
 * no hard reset, no silent branch switching, no overwriting of an existing
 * branch or worktree.
 */
import fs from 'node:fs';
import path from 'node:path';
import { GitError } from './errors.ts';
import { exec, type ExecResult } from './util/exec.ts';
import { ensureDir, writeFileAtomic } from './util/fs.ts';
import { isInside, samePath } from './util/paths.ts';
import { redactTokens } from './util/redact.ts';
import { isWindows } from './util/windows.ts';

export interface GitContext {
  env: NodeJS.ProcessEnv;
  gitPath?: string;
}

/** Credentials for network operations. The token is handed to Git through an askpass helper, never through the URL or arguments. */
export interface GitAuth {
  token: string | null;
  /** Where the askpass helper script may be written (the platform home). */
  helperDir: string;
}

const FORBIDDEN = [/^--force$/, /^-f$/, /^--force-with-lease/, /^--hard$/, /^--mirror$/];

const LOCK_CONTENTION = /could not lock|\.lock': File exists|Unable to create '.*\.lock'|cannot lock ref/;

async function git(dir: string, args: string[], ctx: GitContext, extra: { env?: NodeJS.ProcessEnv; timeoutMs?: number; input?: string } = {}): Promise<ExecResult> {
  const command = args.find((a) => !a.startsWith('-') && !a.includes('=')) ?? args[0];
  if (command === 'push' || command === 'reset') {
    const bad = args.find((a) => FORBIDDEN.some((re) => re.test(a)) || (command === 'push' && /^\+/.test(a)));
    if (bad) throw new GitError('GIT_FORBIDDEN', `Refusing to run "git ${args.join(' ')}": ${bad} is never allowed.`);
  }
  // Another process (the CLI next to the app) may hold one of Git's own lock files for a moment.
  for (let attempt = 0; ; attempt++) {
    const result = await exec(ctx.gitPath ?? 'git', args, {
      cwd: dir,
      env: { ...ctx.env, ...extra.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      timeoutMs: extra.timeoutMs ?? 120_000,
      input: extra.input,
    });
    if (result.code === 0 || attempt >= 5 || !LOCK_CONTENTION.test(result.stderr)) return result;
    await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
  }
}

/**
 * Settings stored in every repository the platform clones on Windows, so they
 * also hold for the coding agent's own Git commands: files keep the line
 * endings of the repository (scripts with Windows line endings do not run in
 * Git Bash), and paths may be longer than 260 characters.
 */
export const WINDOWS_CLONE_CONFIG = isWindows ? ['--config', 'core.autocrlf=input', '--config', 'core.longpaths=true'] : [];

const repoLocks = new Map<string, Promise<unknown>>();

/**
 * Operations that change a repository's shared administrative files
 * (worktree list, refs, config) run one at a time per repository, so that
 * tasks starting at the same moment do not trip over each other.
 */
export function withRepoLock<T>(repo: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(repo);
  const previous = repoLocks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  repoLocks.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}

async function gitOk(dir: string, args: string[], ctx: GitContext, extra: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<string> {
  const r = await git(dir, args, ctx, extra);
  if (r.spawnError) throw new GitError('GIT_NOT_AVAILABLE', `Git could not be started: ${r.spawnError}`);
  if (r.code !== 0) {
    const detail = redactTokens((r.stderr || r.stdout).trim());
    throw new GitError('GIT_FAILED', `git ${args[0]} failed${r.timedOut ? ' (timed out)' : ''}: ${detail || `exit code ${r.code}`}`);
  }
  return r.stdout;
}

export function taskBranchName(taskId: string): string {
  if (!/^T-\d+$/.test(taskId)) throw new GitError('INVALID_TASK_ID', `"${taskId}" is not a valid task id.`);
  return `task/${taskId}`;
}

export function taskWorktreePath(worktreesRoot: string, taskId: string): string {
  if (!/^T-\d+$/.test(taskId)) throw new GitError('INVALID_TASK_ID', `"${taskId}" is not a valid task id.`);
  return path.join(worktreesRoot, taskId);
}

function networkEnv(auth: GitAuth | null): { env: NodeJS.ProcessEnv; configArgs: string[] } {
  if (!auth?.token) return { env: {}, configArgs: [] };
  const helper = path.join(auth.helperDir, 'git-askpass.sh');
  if (!fs.existsSync(helper)) {
    ensureDir(auth.helperDir);
    // The script contains no secret; it prints the token from its own environment.
    writeFileAtomic(helper, '#!/bin/sh\ncase "$1" in\n  Username*) echo "x-access-token" ;;\n  *) echo "$AIDP_GIT_TOKEN" ;;\nesac\n', 0o700);
  }
  return {
    env: { GIT_ASKPASS: helper, AIDP_GIT_TOKEN: auth.token },
    // Ignore credential helpers that may hold a different account.
    configArgs: ['-c', 'credential.helper='],
  };
}

export async function isGitRepo(dir: string, ctx: GitContext): Promise<boolean> {
  if (!fs.existsSync(dir)) return false;
  const r = await git(dir, ['rev-parse', '--git-dir'], ctx);
  return r.code === 0;
}

export async function currentBranch(dir: string, ctx: GitContext): Promise<string | null> {
  const r = await git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], ctx);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function headSha(dir: string, ctx: GitContext): Promise<string | null> {
  const r = await git(dir, ['rev-parse', '--verify', '-q', 'HEAD'], ctx);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function revParse(dir: string, ref: string, ctx: GitContext): Promise<string | null> {
  const r = await git(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], ctx);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function localBranchExists(repo: string, branch: string, ctx: GitContext): Promise<boolean> {
  return (await git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], ctx)).code === 0;
}

export async function remoteBranchExists(repo: string, branch: string, ctx: GitContext): Promise<boolean> {
  return (await git(repo, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`], ctx)).code === 0;
}

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  head: string | null;
}

export async function listWorktrees(repo: string, ctx: GitContext): Promise<WorktreeInfo[]> {
  const out = await gitOk(repo, ['worktree', 'list', '--porcelain'], ctx);
  const list: WorktreeInfo[] = [];
  let current: WorktreeInfo | null = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      current = { path: line.slice(9), branch: null, head: null };
      list.push(current);
    } else if (current && line.startsWith('HEAD ')) current.head = line.slice(5);
    else if (current && line.startsWith('branch ')) current.branch = line.slice(7).replace(/^refs\/heads\//, '');
  }
  return list;
}

export async function fetchOrigin(repo: string, ctx: GitContext, auth: GitAuth | null, refs: string[] = []): Promise<{ ok: boolean; error: string | null }> {
  const net = networkEnv(auth);
  return withRepoLock(repo, async () => {
    const r = await git(repo, [...net.configArgs, 'fetch', 'origin', ...refs], ctx, { env: net.env, timeoutMs: 180_000 });
    if (r.code === 0) return { ok: true, error: null };
    return { ok: false, error: redactTokens((r.stderr || r.spawnError || '').trim()) || 'fetch failed' };
  });
}

export interface PrepareWorktreeInput {
  repo: string;
  worktreesRoot: string;
  taskId: string;
  baseBranch: string;
  /** True when this task already owns the branch/worktree from an earlier attempt (recorded in state). */
  ownsExisting: boolean;
}

export interface PreparedWorktree {
  path: string;
  branch: string;
  created: boolean;
  baseRef: string;
}

/**
 * Creates the task's worktree on its own branch, starting from the latest
 * known state of the base branch. An existing branch or worktree is reused
 * only when the state file says it belongs to this task (a retry); anything
 * else is left untouched and reported.
 */
export function prepareTaskWorktree(input: PrepareWorktreeInput, ctx: GitContext): Promise<PreparedWorktree> {
  return withRepoLock(input.repo, () => prepareTaskWorktreeLocked(input, ctx));
}

async function prepareTaskWorktreeLocked(input: PrepareWorktreeInput, ctx: GitContext): Promise<PreparedWorktree> {
  const branch = taskBranchName(input.taskId);
  const wtPath = taskWorktreePath(input.worktreesRoot, input.taskId);
  assertNotBaseBranch(branch, input.baseBranch);
  if (!isInside(input.worktreesRoot, wtPath)) throw new GitError('PATH_OUTSIDE_WORKSPACE', `Worktree path ${wtPath} leaves the workspace.`);

  const baseRef = (await remoteBranchExists(input.repo, input.baseBranch, ctx)) ? `origin/${input.baseBranch}` : input.baseBranch;
  if (!(await revParse(input.repo, baseRef, ctx))) {
    throw new GitError('NO_BASE_BRANCH', `The base branch "${input.baseBranch}" does not exist in ${input.repo}.`);
  }

  const worktrees = await listWorktrees(input.repo, ctx);
  const registered = worktrees.find((w) => samePath(w.path, wtPath));
  const branchExists = await localBranchExists(input.repo, branch, ctx);
  const elsewhere = worktrees.find((w) => w.branch === branch && !samePath(w.path, wtPath));
  if (elsewhere) {
    throw new GitError('BRANCH_IN_USE', `Branch ${branch} is already checked out in ${elsewhere.path}. Nothing was changed.`);
  }

  if (registered) {
    if (!input.ownsExisting) {
      throw new GitError('WORKTREE_EXISTS', `A worktree already exists at ${wtPath} and does not belong to a recorded attempt of ${input.taskId}. Nothing was changed; inspect it or clean it up first.`);
    }
    await assertWorktreeOnBranch(wtPath, branch, ctx);
    return { path: wtPath, branch, created: false, baseRef };
  }
  if (fs.existsSync(wtPath) && fs.readdirSync(wtPath).length > 0) {
    throw new GitError('WORKTREE_PATH_OCCUPIED', `The folder ${wtPath} already exists and is not a Git worktree of this project. Nothing was changed.`);
  }
  ensureDir(input.worktreesRoot);
  if (branchExists) {
    if (!input.ownsExisting) {
      throw new GitError('BRANCH_EXISTS', `Branch ${branch} already exists and does not belong to a recorded attempt of ${input.taskId}. It was not overwritten.`);
    }
    await gitOk(input.repo, ['worktree', 'add', wtPath, branch], ctx);
  } else {
    // --no-track: the task branch must not be configured to follow the base branch.
    await gitOk(input.repo, ['worktree', 'add', '--no-track', '-b', branch, wtPath, baseRef], ctx);
  }
  await assertWorktreeOnBranch(wtPath, branch, ctx);
  return { path: wtPath, branch, created: true, baseRef };
}

export function assertNotBaseBranch(branch: string, baseBranch: string): void {
  if (branch === baseBranch || branch === 'main' || branch === 'master') {
    throw new GitError('BASE_BRANCH_PROTECTED', `Agents never work on the base branch (${branch}).`);
  }
}

export async function assertWorktreeOnBranch(worktree: string, expected: string, ctx: GitContext): Promise<void> {
  const actual = await currentBranch(worktree, ctx);
  if (actual !== expected) {
    throw new GitError('BRANCH_MISMATCH', `The worktree ${worktree} is on "${actual ?? 'a detached commit'}" but must be on "${expected}".`);
  }
}

export interface FileChange {
  path: string;
  status: string;
}

/** Uncommitted changes, including untracked files (ignored files are not listed). */
export async function workingTreeChanges(dir: string, ctx: GitContext): Promise<FileChange[]> {
  const out = await gitOk(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], ctx);
  const changes: FileChange[] = [];
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    changes.push({ path: entry.slice(3), status: status.trim() });
    // Renames and copies carry the original path as the next entry; it changed too.
    if (status[0] === 'R' || status[0] === 'C') {
      const from = parts[++i];
      if (from) changes.push({ path: from, status: 'D' });
    }
  }
  return changes;
}

export async function mergeBase(dir: string, a: string, b: string, ctx: GitContext): Promise<string | null> {
  const r = await git(dir, ['merge-base', a, b], ctx);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** Every file that differs from the base: committed on the branch plus uncommitted. */
export async function changedFilesAgainstBase(dir: string, baseRef: string, ctx: GitContext, headRef = 'HEAD'): Promise<string[]> {
  const base = (await mergeBase(dir, baseRef, headRef, ctx)) ?? baseRef;
  const committed = (await gitOk(dir, ['diff', '--name-only', '-z', base, headRef], ctx)).split('\0').filter(Boolean);
  const uncommitted = headRef === 'HEAD' ? (await workingTreeChanges(dir, ctx)).map((c) => c.path) : [];
  return [...new Set([...committed, ...uncommitted])].sort();
}

export async function diffAgainstBase(dir: string, baseRef: string, ctx: GitContext, headRef = 'HEAD', maxBytes = 400_000): Promise<{ diff: string; stat: string; truncated: boolean }> {
  const base = (await mergeBase(dir, baseRef, headRef, ctx)) ?? baseRef;
  const range = headRef === 'HEAD' ? [base] : [base, headRef];
  let diff = await gitOk(dir, ['diff', '--no-color', ...range], ctx);
  const stat = await gitOk(dir, ['diff', '--no-color', '--stat', ...range], ctx);
  if (headRef === 'HEAD') {
    // New files that are not committed yet are not part of `git diff`; show their content too,
    // without touching the index (this function is also used by read-only previews).
    const untracked = (await workingTreeChanges(dir, ctx)).filter((c) => c.status === '??').map((c) => c.path);
    for (const file of untracked.slice(0, 80)) {
      let size = 0;
      try {
        size = fs.statSync(path.join(dir, file)).size;
      } catch {
        continue;
      }
      if (size > 200_000) {
        diff += `\n# New file (too large to show): ${file}\n`;
        continue;
      }
      // Exit code 1 only means "the files differ", which is always the case here.
      const added = await git(dir, ['diff', '--no-color', '--no-index', '--', '/dev/null', file], ctx);
      if (added.stdout) diff += (diff.endsWith('\n') || diff === '' ? '' : '\n') + added.stdout;
    }
    if (untracked.length > 80) diff += `\n# ... and ${untracked.length - 80} more new files\n`;
  }
  const truncated = diff.length > maxBytes;
  return { diff: truncated ? diff.slice(0, maxBytes) + '\n… (diff truncated)\n' : diff, stat, truncated };
}

export async function commitAll(dir: string, message: string, ctx: GitContext): Promise<string> {
  await gitOk(dir, ['add', '--all'], ctx);
  const staged = await git(dir, ['diff', '--cached', '--quiet'], ctx);
  if (staged.code === 0) throw new GitError('NOTHING_TO_COMMIT', 'There is nothing to commit.');
  await gitOk(dir, ['commit', '--no-verify', '-m', message], ctx);
  return (await headSha(dir, ctx))!;
}

/** A plain push of one branch. Never forced: if the remote has diverged, this fails and says so. */
export async function pushBranch(dir: string, branch: string, ctx: GitContext, auth: GitAuth | null): Promise<void> {
  const net = networkEnv(auth);
  await gitOk(dir, [...net.configArgs, 'push', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], ctx, { env: net.env, timeoutMs: 180_000 });
}

export async function isAncestor(repo: string, ancestor: string, descendant: string, ctx: GitContext): Promise<boolean> {
  return (await git(repo, ['merge-base', '--is-ancestor', ancestor, descendant], ctx)).code === 0;
}

export async function cloneRepo(url: string, target: string, ctx: GitContext, auth: GitAuth | null): Promise<void> {
  if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
    throw new GitError('CLONE_TARGET_EXISTS', `The folder ${target} already exists and is not empty. Nothing was changed.`);
  }
  ensureDir(path.dirname(target));
  const net = networkEnv(auth);
  await gitOk(path.dirname(target), [...net.configArgs, 'clone', ...WINDOWS_CLONE_CONFIG, url, target], ctx, { env: net.env, timeoutMs: 300_000 });
}

export async function ensureIdentity(repo: string, ctx: GitContext, fallback: { name: string; email: string }): Promise<void> {
  const name = await git(repo, ['config', 'user.name'], ctx);
  if (name.code !== 0 || !name.stdout.trim()) await gitOk(repo, ['config', 'user.name', fallback.name], ctx);
  const email = await git(repo, ['config', 'user.email'], ctx);
  if (email.code !== 0 || !email.stdout.trim()) await gitOk(repo, ['config', 'user.email', fallback.email], ctx);
}

/** First commit of a new, empty repository on the base branch. */
export async function initialCommit(repo: string, baseBranch: string, files: Record<string, string>, message: string, ctx: GitContext, auth: GitAuth | null): Promise<string> {
  if (await headSha(repo, ctx)) throw new GitError('REPO_NOT_EMPTY', 'The repository already has commits; no initial commit was made.');
  await gitOk(repo, ['checkout', '-b', baseBranch], ctx).catch(async () => {
    // An empty clone may already be "on" the unborn base branch.
    if ((await currentBranch(repo, ctx)) !== baseBranch) await gitOk(repo, ['symbolic-ref', 'HEAD', `refs/heads/${baseBranch}`], ctx);
  });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repo, rel);
    ensureDir(path.dirname(abs));
    fs.writeFileSync(abs, content);
  }
  await gitOk(repo, ['add', '--all'], ctx);
  await gitOk(repo, ['commit', '--no-verify', '-m', message], ctx);
  await pushBranch(repo, baseBranch, ctx, auth);
  return (await headSha(repo, ctx))!;
}

export async function listTrackedFiles(repo: string, ctx: GitContext, ref = 'HEAD'): Promise<string[]> {
  const r = await git(repo, ['ls-tree', '-r', '--name-only', '-z', ref], ctx);
  return r.code === 0 ? r.stdout.split('\0').filter(Boolean) : [];
}

export interface CleanupResult {
  worktreeRemoved: boolean;
  branchDeleted: boolean;
  notes: string[];
}

/**
 * Explicit cleanup of a task's worktree. The local branch is deleted only
 * with Git's safe delete (it refuses when the branch holds unmerged work).
 */
export function removeTaskWorktree(repo: string, worktree: string, branch: string, ctx: GitContext): Promise<CleanupResult> {
  return withRepoLock(repo, () => removeTaskWorktreeLocked(repo, worktree, branch, ctx));
}

/** A detached, throw-away checkout of one commit (used to verify a developer's pull request). */
export function addDetachedWorktree(repo: string, worktree: string, sha: string, ctx: GitContext): Promise<void> {
  return withRepoLock(repo, async () => {
    if (fs.existsSync(worktree)) await removeWorktreeFolder(repo, worktree, ctx).catch(() => undefined);
    await git(repo, ['worktree', 'prune'], ctx);
    await gitOk(repo, ['worktree', 'add', '--detach', worktree, sha], ctx);
  });
}

export function removeDetachedWorktree(repo: string, worktree: string, ctx: GitContext): Promise<void> {
  return withRepoLock(repo, async () => {
    await removeWorktreeFolder(repo, worktree, ctx).catch(() => undefined);
    await git(repo, ['worktree', 'prune'], ctx);
  });
}

/**
 * Removes a worktree folder and Git's record of it. Windows refuses to delete
 * a folder while a program uses a file in it, and `git worktree remove` then
 * forgets the worktree but leaves half of the folder. So there the folder goes
 * first (repeatedly, a stopped program lets go a moment later) and the record
 * only after that; when it fails, cleaning up again is possible.
 */
async function removeWorktreeFolder(repo: string, worktree: string, ctx: GitContext): Promise<void> {
  if (!isWindows) {
    await gitOk(repo, ['worktree', 'remove', '--force', worktree], ctx);
    return;
  }
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.promises.rm(worktree, { recursive: true, force: true });
      break;
    } catch {
      if (attempt < 8) {
        await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
        continue;
      }
    }
    throw new GitError('FOLDER_IN_USE', `Windows could not delete ${worktree} because another program is using it. Close editors, terminals and Explorer windows that are open in that folder, then try again.`);
  }
  await git(repo, ['worktree', 'prune'], ctx);
}

async function removeTaskWorktreeLocked(repo: string, worktree: string, branch: string, ctx: GitContext): Promise<CleanupResult> {
  const notes: string[] = [];
  let worktreeRemoved = false;
  const registered = (await listWorktrees(repo, ctx)).some((w) => samePath(w.path, worktree));
  if (registered) {
    // The user asked for cleanup explicitly; uncommitted leftovers of the attempt are discarded with it.
    await removeWorktreeFolder(repo, worktree, ctx);
    worktreeRemoved = true;
  } else {
    notes.push('There was no worktree to remove.');
  }
  await git(repo, ['worktree', 'prune'], ctx);
  let branchDeleted = false;
  if (await localBranchExists(repo, branch, ctx)) {
    const del = await git(repo, ['branch', '-d', branch], ctx);
    branchDeleted = del.code === 0;
    if (!branchDeleted) notes.push(`The local branch ${branch} was kept because it contains work that is not merged.`);
  }
  return { worktreeRemoved, branchDeleted, notes };
}

export interface LocalCopyUpdate {
  updated: boolean;
  /** Why the local copy was left as it is (null when it was updated or already current). */
  skipped: string | null;
}

/**
 * Brings the project's own checkout up to date with the base branch after a
 * fetch, so the user sees the merged work in the project folder.
 *
 * Only ever a fast-forward of a clean checkout that is already on the base
 * branch: no branch switch, no reset, nothing overwritten. In every other
 * situation the folder is left exactly as it is and the reason is returned.
 */
export function fastForwardLocalCopy(repo: string, baseBranch: string, ctx: GitContext): Promise<LocalCopyUpdate> {
  return withRepoLock(repo, async () => {
    const remote = `origin/${baseBranch}`;
    const target = await revParse(repo, remote, ctx);
    if (!target) return { updated: false, skipped: `The host has no "${baseBranch}" branch yet.` };
    const branch = await currentBranch(repo, ctx);
    if (branch !== baseBranch) return { updated: false, skipped: `The project folder is on "${branch ?? 'a detached commit'}", not on "${baseBranch}".` };
    const head = await headSha(repo, ctx);
    if (head === target) return { updated: false, skipped: null };
    if ((await workingTreeChanges(repo, ctx)).length > 0) return { updated: false, skipped: 'The project folder has changes that are not committed.' };
    if (head && !(await isAncestor(repo, head, remote, ctx))) {
      return { updated: false, skipped: `The local "${baseBranch}" has commits that are not on the host.` };
    }
    const r = await git(repo, ['merge', '--ff-only', remote], ctx);
    if (r.code !== 0) return { updated: false, skipped: redactTokens((r.stderr || r.stdout).trim()) || 'The fast-forward did not work.' };
    return { updated: true, skipped: null };
  });
}
