/**
 * A stand-in for GitHub that lives entirely on this computer: repositories
 * are bare Git repositories in a folder, pull requests are records in a JSON
 * file, and "merge" performs a real `git merge` into the base branch.
 *
 * Used by practice mode (try the whole flow without a GitHub account) and by
 * the automated tests. It never contacts the network.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GitHubError } from '../errors.ts';
import type { GitContext } from '../git.ts';
import { exec } from '../util/exec.ts';
import { ensureDir, readJsonIfExists, writeJsonAtomic } from '../util/fs.ts';
import type { AccessReport, ChecksState, GitHubClient, PullRequest, RepoInfo, RepoRef } from './types.ts';

interface StoredPr {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  state: 'open' | 'closed';
  merged: boolean;
  mergeCommitSha: string | null;
  mergedAt: string | null;
  /** Head commit at the time the pull request was closed or merged. */
  finalHeadSha: string | null;
}

interface StoredRepo {
  private: boolean;
  defaultBranch: string;
  pulls: StoredPr[];
}

interface Db {
  repos: Record<string, StoredRepo>;
}

export interface PracticeOptions {
  login?: string;
  /** Simulate missing or insufficient access (tests). */
  access?: { ok: false; missing: string[]; message: string } | null;
  defaultBranch?: string;
  checks?: ChecksState;
  /**
   * Practice mode has no website on which a developer could open a pull
   * request, so pushing a branch that is ahead of the default branch counts
   * as opening one.
   */
  autoPullRequests?: boolean;
  /** Tests: behave like a host that does not report the merge commit of a merged pull request. */
  hideMergeCommit?: boolean;
}

const IDENTITY = ['-c', 'user.name=Practice Host', '-c', 'user.email=practice@localhost'];

export class PracticeGitHub implements GitHubClient {
  readonly kind = 'practice' as const;
  options: PracticeOptions;

  constructor(
    readonly root: string,
    private readonly gitCtx: GitContext,
    options: PracticeOptions = {},
  ) {
    this.options = options;
  }

  private get dbFile() {
    return path.join(this.root, 'db.json');
  }
  private db(): Db {
    return readJsonIfExists<Db>(this.dbFile) ?? { repos: {} };
  }
  private save(db: Db) {
    writeJsonAtomic(this.dbFile, db);
  }
  private key(r: RepoRef) {
    return `${r.owner}/${r.name}`;
  }
  barePath(r: RepoRef) {
    if (!/^[A-Za-z0-9_.-]+$/.test(r.owner) || !/^[A-Za-z0-9_.-]+$/.test(r.name)) throw new GitHubError('not_found', 'Invalid repository name.');
    return path.join(this.root, r.owner, `${r.name}.git`);
  }
  private async git(cwd: string, args: string[]) {
    return exec(this.gitCtx.gitPath ?? 'git', args, { cwd, env: { ...this.gitCtx.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, timeoutMs: 60_000 });
  }
  private requireAccess() {
    if (this.options.access) throw new GitHubError('no_access', this.options.access.message);
  }
  private repo(db: Db, r: RepoRef): StoredRepo {
    const repo = db.repos[this.key(r)];
    if (!repo) throw new GitHubError('not_found', `Repository ${this.key(r)} does not exist.`);
    return repo;
  }
  private info(r: RepoRef, stored: StoredRepo): RepoInfo {
    return {
      owner: r.owner,
      name: r.name,
      private: stored.private,
      defaultBranch: stored.defaultBranch,
      cloneUrl: this.barePath(r),
      htmlUrl: `practice://${this.key(r)}`,
    };
  }
  private async branchSha(r: RepoRef, branch: string): Promise<string | null> {
    const res = await this.git(this.barePath(r), ['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`]);
    return res.code === 0 ? res.stdout.trim() : null;
  }
  private async toPr(r: RepoRef, pr: StoredPr): Promise<PullRequest> {
    const headSha = pr.state === 'open' ? ((await this.branchSha(r, pr.head)) ?? '') : (pr.finalHeadSha ?? '');
    let mergeable: boolean | null = null;
    if (pr.state === 'open' && headSha) {
      const tree = await this.git(this.barePath(r), ['merge-tree', '--write-tree', `refs/heads/${pr.base}`, `refs/heads/${pr.head}`]);
      mergeable = tree.code === 0 ? true : tree.code === 1 ? false : null;
    }
    return {
      number: pr.number,
      url: `practice://${this.key(r)}/pull/${pr.number}`,
      title: pr.title,
      state: pr.state,
      merged: pr.merged,
      mergeable,
      headRef: pr.head,
      headSha,
      baseRef: pr.base,
      mergeCommitSha: this.options.hideMergeCommit ? null : pr.mergeCommitSha,
      mergedAt: pr.mergedAt,
    };
  }

  async validateAccess(): Promise<AccessReport> {
    if (this.options.access) return { ok: false, login: null, source: 'none', missing: this.options.access.missing, message: this.options.access.message };
    return { ok: true, login: this.options.login ?? 'practice-user', source: 'practice', missing: [], message: 'Practice mode: repositories stay on this computer.' };
  }

  async gitAuth() {
    return { token: null };
  }

  async getRepo(r: RepoRef): Promise<RepoInfo | null> {
    this.requireAccess();
    const stored = this.db().repos[this.key(r)];
    return stored ? this.info(r, stored) : null;
  }

  async createRepo(input: RepoRef & { private: boolean }): Promise<RepoInfo> {
    this.requireAccess();
    const db = this.db();
    if (db.repos[this.key(input)]) {
      throw new GitHubError('name_taken', `A repository named ${this.key(input)} already exists. Choose another name; nothing was changed.`);
    }
    const bare = this.barePath(input);
    ensureDir(bare);
    const branch = this.options.defaultBranch ?? 'main';
    const init = await this.git(bare, ['init', '--bare', `--initial-branch=${branch}`]);
    if (init.code !== 0) throw new GitHubError('unexpected', `Could not create the practice repository: ${init.stderr.trim()}`);
    db.repos[this.key(input)] = { private: input.private, defaultBranch: branch, pulls: [] };
    this.save(db);
    return this.info(input, db.repos[this.key(input)]!);
  }

  async findPullRequestByBranch(r: RepoRef, branch: string): Promise<PullRequest | null> {
    this.requireAccess();
    const pulls = this.repo(this.db(), r).pulls.filter((p) => p.head === branch);
    const pr = pulls.find((p) => p.state === 'open') ?? pulls[pulls.length - 1];
    return pr ? this.toPr(r, pr) : null;
  }

  /** Practice mode only: a pushed branch that is ahead of the base counts as an opened pull request. */
  async openPullRequestForPushedBranch(r: RepoRef, branch: string, base: string): Promise<PullRequest | null> {
    if (!this.options.autoPullRequests || branch === base) return null;
    const head = await this.branchSha(r, branch);
    const baseSha = await this.branchSha(r, base);
    if (!head || !baseSha || head === baseSha) return null;
    return this.createPullRequest(r, { head: branch, base, title: `${branch} (pushed by a developer)`, body: 'Opened automatically in practice mode when the branch was pushed.' });
  }

  async createPullRequest(r: RepoRef, input: { head: string; base: string; title: string; body: string }): Promise<PullRequest> {
    this.requireAccess();
    const db = this.db();
    const repo = this.repo(db, r);
    if (!(await this.branchSha(r, input.head))) throw new GitHubError('unexpected', `Branch ${input.head} has not been pushed, so no pull request can be opened.`);
    if (!(await this.branchSha(r, input.base))) throw new GitHubError('unexpected', `Base branch ${input.base} does not exist.`);
    if (repo.pulls.some((p) => p.head === input.head && p.state === 'open')) {
      throw new GitHubError('unexpected', `A pull request for ${input.head} already exists.`);
    }
    const pr: StoredPr = {
      number: repo.pulls.length + 1,
      title: input.title,
      body: input.body,
      head: input.head,
      base: input.base,
      state: 'open',
      merged: false,
      mergeCommitSha: null,
      mergedAt: null,
      finalHeadSha: null,
    };
    repo.pulls.push(pr);
    this.save(db);
    return this.toPr(r, pr);
  }

  async getPullRequest(r: RepoRef, number: number): Promise<PullRequest> {
    this.requireAccess();
    const pr = this.repo(this.db(), r).pulls.find((p) => p.number === number);
    if (!pr) throw new GitHubError('not_found', `Pull request #${number} does not exist.`);
    return this.toPr(r, pr);
  }

  async getChecks(): Promise<ChecksState> {
    return this.options.checks ?? 'none';
  }

  async mergePullRequest(r: RepoRef, number: number, expectedHeadSha: string): Promise<{ sha: string }> {
    this.requireAccess();
    const db = this.db();
    const pr = this.repo(db, r).pulls.find((p) => p.number === number);
    if (!pr) throw new GitHubError('not_found', `Pull request #${number} does not exist.`);
    if (pr.state !== 'open') throw new GitHubError('not_mergeable', `Pull request #${number} is not open.`);
    const head = await this.branchSha(r, pr.head);
    if (!head) throw new GitHubError('not_mergeable', `Branch ${pr.head} no longer exists.`);
    if (expectedHeadSha && head !== expectedHeadSha) {
      throw new GitHubError('head_changed', `Pull request #${number} changed after it was verified.`);
    }
    // A real merge in a scratch clone, then a plain push of the base branch.
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'aidp-practice-merge-'));
    try {
      const clone = await this.git(scratch, ['clone', '--quiet', this.barePath(r), 'work']);
      if (clone.code !== 0) throw new GitHubError('unexpected', `Merge failed: ${clone.stderr.trim()}`);
      const work = path.join(scratch, 'work');
      const co = await this.git(work, ['checkout', '--quiet', pr.base]);
      if (co.code !== 0) throw new GitHubError('unexpected', `Merge failed: ${co.stderr.trim()}`);
      const merge = await this.git(work, [...IDENTITY, 'merge', '--no-ff', '--no-edit', '-m', `Merge pull request #${pr.number} from ${pr.head}\n\n${pr.title}`, `origin/${pr.head}`]);
      if (merge.code !== 0) {
        throw new GitHubError('merge_conflict', `Pull request #${number} conflicts with ${pr.base} and cannot be merged automatically. Nothing was merged.`);
      }
      const push = await this.git(work, ['push', '--quiet', 'origin', `refs/heads/${pr.base}:refs/heads/${pr.base}`]);
      if (push.code !== 0) throw new GitHubError('unexpected', `Merge failed: ${push.stderr.trim()}`);
      const sha = (await this.git(work, ['rev-parse', 'HEAD'])).stdout.trim();
      pr.state = 'closed';
      pr.merged = true;
      pr.mergeCommitSha = sha;
      pr.mergedAt = new Date().toISOString();
      pr.finalHeadSha = head;
      this.save(db);
      return { sha };
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  /** Test/practice helper: close a pull request without merging, as a person could do on GitHub. */
  async closePullRequest(r: RepoRef, number: number): Promise<void> {
    const db = this.db();
    const pr = this.repo(db, r).pulls.find((p) => p.number === number);
    if (!pr) throw new GitHubError('not_found', `Pull request #${number} does not exist.`);
    pr.finalHeadSha = await this.branchSha(r, pr.head);
    pr.state = 'closed';
    this.save(db);
  }

  /** The stored pull request text (tests check what was published). */
  pullRequestBody(r: RepoRef, number: number): string {
    return this.repo(this.db(), r).pulls.find((p) => p.number === number)?.body ?? '';
  }
}
