import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GitError } from './errors.ts';
import {
  assertNotBaseBranch,
  assertWorktreeOnBranch,
  changedFilesAgainstBase,
  diffAgainstBase,
  commitAll,
  currentBranch,
  listWorktrees,
  prepareTaskWorktree,
  pushBranch,
  removeTaskWorktree,
  taskBranchName,
  taskWorktreePath,
  workingTreeChanges,
} from './git.ts';
import { createTestProject } from './testing/harness.ts';

async function code(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof GitError) return e.code;
    throw e;
  }
  return 'NO_ERROR';
}

describe('git safety', () => {
  it('names branches and worktree paths per task and rejects odd task ids', () => {
    expect(taskBranchName('T-06')).toBe('task/T-06');
    expect(taskWorktreePath('/ws/app/worktrees', 'T-06')).toBe(path.join('/ws/app/worktrees', 'T-06'));
    expect(() => taskBranchName('../main')).toThrow(GitError);
    expect(() => taskWorktreePath('/ws', 'T-1/../../etc')).toThrow(GitError);
  });

  it('creates one worktree on one branch from the base branch', async () => {
    const p = await createTestProject();
    const input = { repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-02', baseBranch: 'main', ownsExisting: false };
    const wt = await prepareTaskWorktree(input, { env: p.ctx.env });
    expect(wt).toMatchObject({ branch: 'task/T-02', created: true, baseRef: 'origin/main' });
    expect(await currentBranch(wt.path, { env: p.ctx.env })).toBe('task/T-02');
    // The main checkout is untouched and still on the base branch.
    expect(await currentBranch(p.repoPath, { env: p.ctx.env })).toBe('main');
    expect((await listWorktrees(p.repoPath, { env: p.ctx.env })).map((w) => w.branch)).toEqual(['main', 'task/T-02']);
  });

  it('never overwrites an existing branch that the task does not own', async () => {
    const p = await createTestProject();
    await p.git(p.repoPath, 'branch', 'task/T-02');
    const before = await p.git(p.repoPath, 'rev-parse', 'task/T-02');
    const input = { repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-02', baseBranch: 'main', ownsExisting: false };
    expect(await code(() => prepareTaskWorktree(input, { env: p.ctx.env }))).toBe('BRANCH_EXISTS');
    expect(await p.git(p.repoPath, 'rev-parse', 'task/T-02')).toBe(before);
    expect(fs.existsSync(path.join(p.ctx.project.worktreesPath, 'T-02'))).toBe(false);
  });

  it('never overwrites an existing worktree or a foreign folder at the worktree path', async () => {
    const p = await createTestProject();
    const git = { env: p.ctx.env };
    const input = { repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-02', baseBranch: 'main', ownsExisting: false };
    const wt = await prepareTaskWorktree(input, git);
    fs.writeFileSync(path.join(wt.path, 'work-in-progress.txt'), 'keep me');
    expect(await code(() => prepareTaskWorktree(input, git))).toBe('WORKTREE_EXISTS');
    expect(fs.readFileSync(path.join(wt.path, 'work-in-progress.txt'), 'utf8')).toBe('keep me');

    const foreign = path.join(p.ctx.project.worktreesPath, 'T-03');
    fs.mkdirSync(foreign, { recursive: true });
    fs.writeFileSync(path.join(foreign, 'notes.txt'), 'not ours');
    expect(await code(() => prepareTaskWorktree({ ...input, taskId: 'T-03' }, git))).toBe('WORKTREE_PATH_OCCUPIED');
    expect(fs.readFileSync(path.join(foreign, 'notes.txt'), 'utf8')).toBe('not ours');
  });

  it('reuses a dirty worktree on retry without discarding the uncommitted work', async () => {
    const p = await createTestProject();
    const git = { env: p.ctx.env };
    const input = { repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-02', baseBranch: 'main', ownsExisting: false };
    const first = await prepareTaskWorktree(input, git);
    fs.writeFileSync(path.join(first.path, 'half-done.txt'), 'from attempt 1');
    const second = await prepareTaskWorktree({ ...input, ownsExisting: true }, git);
    expect(second).toMatchObject({ path: first.path, created: false });
    expect((await workingTreeChanges(second.path, git)).map((c) => c.path)).toEqual(['half-done.txt']);
  });

  it('detects a worktree that is on the wrong branch', async () => {
    const p = await createTestProject();
    const git = { env: p.ctx.env };
    const wt = await prepareTaskWorktree({ repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-02', baseBranch: 'main', ownsExisting: false }, git);
    await p.git(wt.path, 'checkout', '-b', 'something-else');
    expect(await code(() => assertWorktreeOnBranch(wt.path, 'task/T-02', git))).toBe('BRANCH_MISMATCH');
    // A retry must not silently switch the branch back either.
    expect(await code(() => prepareTaskWorktree({ repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-02', baseBranch: 'main', ownsExisting: true }, git))).toBe('BRANCH_MISMATCH');
    expect(await currentBranch(wt.path, git)).toBe('something-else');
  });

  it('protects the base branch', async () => {
    expect(() => assertNotBaseBranch('main', 'main')).toThrow(/never work on the base branch/);
    expect(() => assertNotBaseBranch('develop', 'develop')).toThrow(GitError);
    expect(() => assertNotBaseBranch('task/T-01', 'main')).not.toThrow();
  });

  it('pushes with a plain push only: a diverged remote is reported, never overwritten', async () => {
    const p = await createTestProject();
    const git = { env: p.ctx.env };
    const wt = await prepareTaskWorktree({ repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-02', baseBranch: 'main', ownsExisting: false }, git);
    fs.writeFileSync(path.join(wt.path, 'a.txt'), 'one');
    await commitAll(wt.path, 'first', git);
    await pushBranch(wt.path, 'task/T-02', git, null);
    // Someone else rewrites the remote branch.
    const other = path.join(p.workspace, 'other');
    await p.git(p.workspace, 'clone', p.ctx.project.repo.cloneUrl, other);
    await p.git(other, 'checkout', 'task/T-02');
    fs.writeFileSync(path.join(other, 'b.txt'), 'theirs');
    await p.git(other, 'add', '-A');
    await p.git(other, 'commit', '-m', 'theirs');
    await p.git(other, 'push', 'origin', 'task/T-02');
    const remoteBefore = await p.git(other, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(wt.path, 'c.txt'), 'ours');
    await commitAll(wt.path, 'ours', git);
    await expect(pushBranch(wt.path, 'task/T-02', git, null)).rejects.toThrow(/push failed/);
    await p.git(other, 'fetch', 'origin');
    expect(await p.git(other, 'rev-parse', 'origin/task/T-02')).toBe(remoteBefore);
  });

  it('lists changed files against the base, including untracked files and renames', async () => {
    const p = await createTestProject();
    const git = { env: p.ctx.env };
    const wt = await prepareTaskWorktree({ repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-02', baseBranch: 'main', ownsExisting: false }, git);
    fs.writeFileSync(path.join(wt.path, 'new file.txt'), 'x');
    fs.mkdirSync(path.join(wt.path, 'node_modules'));
    fs.writeFileSync(path.join(wt.path, 'node_modules', 'ignored.js'), 'x');
    await p.git(wt.path, 'mv', 'README.md', 'DOCS.md');
    expect(await changedFilesAgainstBase(wt.path, 'origin/main', git)).toEqual(['DOCS.md', 'README.md', 'new file.txt']);
  });

  it('the review diff includes the content of new files that are not committed yet', async () => {
    const p = await createTestProject();
    const git = { env: p.ctx.env };
    const wt = await prepareTaskWorktree({ repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-02', baseBranch: 'main', ownsExisting: false }, git);
    fs.mkdirSync(path.join(wt.path, 'src'));
    fs.writeFileSync(path.join(wt.path, 'src', 'new-module.js'), 'export const answer = 42;\n');
    fs.appendFileSync(path.join(wt.path, 'README.md'), 'An extra line.\n');
    const { diff } = await diffAgainstBase(wt.path, 'origin/main', git);
    expect(diff).toContain('+An extra line.');
    expect(diff).toContain('b/src/new-module.js');
    expect(diff).toContain('+export const answer = 42;');
    // Producing the diff is read-only: nothing was staged.
    expect(await p.git(wt.path, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('cleans up only on request and keeps a branch that holds unmerged work', async () => {
    const p = await createTestProject();
    const git = { env: p.ctx.env };
    const wt = await prepareTaskWorktree({ repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-02', baseBranch: 'main', ownsExisting: false }, git);
    fs.writeFileSync(path.join(wt.path, 'a.txt'), 'one');
    await commitAll(wt.path, 'unmerged work', git);
    const result = await removeTaskWorktree(p.repoPath, wt.path, 'task/T-02', git);
    expect(result).toMatchObject({ worktreeRemoved: true, branchDeleted: false });
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(await p.git(p.repoPath, 'branch', '--list', 'task/T-02')).toContain('task/T-02');
  });
});
