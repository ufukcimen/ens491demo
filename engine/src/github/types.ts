/**
 * The GitHub operations the platform needs, behind one interface.
 * `rest.ts` talks to GitHub; `practice.ts` is a stand-in backed by a local
 * bare repository (practice mode and automated tests).
 */

export interface RepoRef {
  owner: string;
  name: string;
}

export interface RepoInfo extends RepoRef {
  private: boolean;
  defaultBranch: string;
  cloneUrl: string;
  htmlUrl: string;
}

export interface PullRequest {
  number: number;
  url: string;
  title: string;
  state: 'open' | 'closed';
  merged: boolean;
  /** null while GitHub is still computing it. */
  mergeable: boolean | null;
  headRef: string;
  headSha: string;
  baseRef: string;
  mergeCommitSha: string | null;
  mergedAt: string | null;
}

export type ChecksState = 'none' | 'passing' | 'pending' | 'failing';

export interface AccessReport {
  ok: boolean;
  login: string | null;
  source: 'token' | 'gh' | 'practice' | 'none';
  /** Exactly what is missing, in words the user can act on. */
  missing: string[];
  message: string;
}

export interface GitHubClient {
  readonly kind: 'github' | 'practice';
  /** Checks the sign-in and, when a repository is given, that it can be pushed to. */
  validateAccess(repo?: RepoRef): Promise<AccessReport>;
  /** Token for Git network operations (clone, fetch, push). Never given to a coding agent. */
  gitAuth(): Promise<{ token: string | null }>;
  getRepo(repo: RepoRef): Promise<RepoInfo | null>;
  createRepo(input: RepoRef & { private: boolean; description?: string }): Promise<RepoInfo>;
  findPullRequestByBranch(repo: RepoRef, branch: string): Promise<PullRequest | null>;
  createPullRequest(repo: RepoRef, input: { head: string; base: string; title: string; body: string }): Promise<PullRequest>;
  getPullRequest(repo: RepoRef, number: number): Promise<PullRequest>;
  getChecks(repo: RepoRef, sha: string): Promise<ChecksState>;
  /** A normal merge commit through the host. Fails (never resolves) on conflicts or when the head moved. */
  mergePullRequest(repo: RepoRef, number: number, expectedHeadSha: string): Promise<{ sha: string }>;
  /**
   * Optional, practice host only: there is no website on which a developer
   * could open a pull request, so a pushed task branch counts as one.
   */
  openPullRequestForPushedBranch?(repo: RepoRef, branch: string, base: string): Promise<PullRequest | null>;
}
