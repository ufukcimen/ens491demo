/**
 * GitHub through its REST API (https://docs.github.com/en/rest).
 * The token comes from the local secret store or from the GitHub CLI login
 * and is only ever sent to the configured GitHub API host.
 */
import type { PlatformConfig } from '../config.ts';
import { GitHubError } from '../errors.ts';
import { redactTokens } from '../util/redact.ts';
import type { AccessReport, ChecksState, GitHubClient, PullRequest, RepoInfo, RepoRef } from './types.ts';

export type TokenProvider = () => Promise<{ token: string; source: 'token' | 'gh' } | null>;
type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

interface ApiResponse {
  status: number;
  data: any;
  scopes: string | null;
}

export class RestGitHub implements GitHubClient {
  readonly kind = 'github' as const;
  private readonly baseUrl: string;
  private readonly apiVersion: string;

  constructor(
    config: PlatformConfig,
    private readonly tokenProvider: TokenProvider,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {
    this.baseUrl = config.tools.github.apiBaseUrl.replace(/\/$/, '');
    this.apiVersion = config.tools.github.apiVersion;
  }

  private async token() {
    const t = await this.tokenProvider();
    if (!t) {
      throw new GitHubError('no_access', 'GitHub access is not set up. Sign in with the GitHub CLI or paste a token in Setup.');
    }
    return t;
  }

  private async api(method: string, path: string, body?: unknown): Promise<ApiResponse> {
    const { token } = await this.token();
    let res;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': this.apiVersion,
          'User-Agent': 'ai-delivery-platform',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new GitHubError('network', `GitHub could not be reached: ${redactTokens(e instanceof Error ? e.message : String(e))}`);
    }
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { message: text.slice(0, 300) };
    }
    return { status: res.status, data, scopes: res.headers.get('x-oauth-scopes') };
  }

  private fail(res: ApiResponse, what: string): never {
    const message = redactTokens(String(res.data?.message ?? `HTTP ${res.status}`));
    if (res.status === 401) throw new GitHubError('no_access', `GitHub rejected the sign-in (${message}). The token is invalid or expired; add a new one in Setup.`);
    if (res.status === 403) throw new GitHubError('insufficient_permissions', `GitHub refused to ${what}: ${message}. The token is missing a permission.`);
    if (res.status === 404) throw new GitHubError('not_found', `GitHub could not find what is needed to ${what} (or the token may not see it).`);
    throw new GitHubError('unexpected', `GitHub could not ${what}: ${message} (HTTP ${res.status}).`);
  }

  async gitAuth() {
    const t = await this.tokenProvider();
    return { token: t?.token ?? null };
  }

  async validateAccess(repo?: RepoRef): Promise<AccessReport> {
    const t = await this.tokenProvider();
    if (!t) {
      return {
        ok: false,
        login: null,
        source: 'none',
        missing: ['A GitHub sign-in: sign in with the GitHub CLI or paste a personal access token.'],
        message: 'GitHub access is not set up yet.',
      };
    }
    let user: ApiResponse;
    try {
      user = await this.api('GET', '/user');
    } catch (e) {
      return { ok: false, login: null, source: t.source, missing: ['A working connection to GitHub.'], message: e instanceof Error ? e.message : String(e) };
    }
    if (user.status === 401) {
      return { ok: false, login: null, source: t.source, missing: ['A valid token: this one is invalid or expired.'], message: 'GitHub rejected the token. Create a new one and paste it again.' };
    }
    if (user.status !== 200) {
      return { ok: false, login: null, source: t.source, missing: [`GitHub answered with HTTP ${user.status}.`], message: redactTokens(String(user.data?.message ?? 'Unexpected answer from GitHub.')) };
    }
    const login = String(user.data.login);
    const missing: string[] = [];
    // Classic and OAuth tokens list their scopes; fine-grained tokens do not.
    if (user.scopes !== null) {
      const scopes = user.scopes.split(',').map((s) => s.trim()).filter(Boolean);
      if (!scopes.includes('repo')) {
        missing.push(
          scopes.includes('public_repo')
            ? 'The "repo" scope (this token only has "public_repo", which cannot create or use private repositories).'
            : 'The "repo" scope (needed to create a repository, push branches, and open and merge pull requests).',
        );
      }
    }
    if (repo) {
      const r = await this.api('GET', `/repos/${repo.owner}/${repo.name}`);
      if (r.status === 404) missing.push(`Access to ${repo.owner}/${repo.name} (it does not exist or this token cannot see it).`);
      else if (r.status === 200 && r.data?.permissions && r.data.permissions.push !== true) {
        missing.push(`Write access to ${repo.owner}/${repo.name} (needed to push branches and merge pull requests).`);
      }
    }
    if (missing.length) {
      return { ok: false, login, source: t.source, missing, message: `Signed in as ${login}, but something is missing: ${missing.join(' ')}` };
    }
    return {
      ok: true,
      login,
      source: t.source,
      missing: [],
      message:
        user.scopes === null
          ? `Signed in as ${login}. This looks like a fine-grained token: GitHub only reveals its permissions when they are used, so a missing permission will be reported at that point.`
          : `Signed in as ${login}.`,
    };
  }

  private toRepo(d: any): RepoInfo {
    return { owner: d.owner.login, name: d.name, private: Boolean(d.private), defaultBranch: d.default_branch ?? 'main', cloneUrl: d.clone_url, htmlUrl: d.html_url };
  }

  async getRepo(repo: RepoRef): Promise<RepoInfo | null> {
    const r = await this.api('GET', `/repos/${repo.owner}/${repo.name}`);
    if (r.status === 404) return null;
    if (r.status !== 200) this.fail(r, 'read the repository');
    return this.toRepo(r.data);
  }

  async createRepo(input: RepoRef & { private: boolean; description?: string }): Promise<RepoInfo> {
    const user = await this.api('GET', '/user');
    if (user.status !== 200) this.fail(user, 'read your account');
    const path = String(user.data.login).toLowerCase() === input.owner.toLowerCase() ? '/user/repos' : `/orgs/${input.owner}/repos`;
    const r = await this.api('POST', path, { name: input.name, private: input.private, description: input.description ?? '', auto_init: false });
    if (r.status === 201) return this.toRepo(r.data);
    if (r.status === 422) {
      const errors = JSON.stringify(r.data?.errors ?? r.data?.message ?? '');
      if (/already exists/i.test(errors)) {
        throw new GitHubError('name_taken', `A repository named ${input.owner}/${input.name} already exists. Choose another name; nothing was changed.`);
      }
      throw new GitHubError('unexpected', `GitHub did not accept the repository: ${redactTokens(errors).slice(0, 300)}`);
    }
    if (r.status === 403 || r.status === 404) {
      throw new GitHubError(
        'insufficient_permissions',
        `GitHub refused to create ${input.owner}/${input.name}. The token needs permission to create repositories${path.startsWith('/orgs') ? ' in that organisation' : ''} (classic: "repo" scope; fine-grained: Administration read and write).`,
      );
    }
    this.fail(r, 'create the repository');
  }

  private toPr(d: any): PullRequest {
    return {
      number: d.number,
      url: d.html_url,
      title: d.title ?? '',
      state: d.state === 'open' ? 'open' : 'closed',
      merged: Boolean(d.merged ?? d.merged_at),
      mergeable: typeof d.mergeable === 'boolean' ? d.mergeable : null,
      headRef: d.head?.ref ?? '',
      headSha: d.head?.sha ?? '',
      baseRef: d.base?.ref ?? '',
      mergeCommitSha: d.merged || d.merged_at ? (d.merge_commit_sha ?? null) : null,
      mergedAt: d.merged_at ?? null,
    };
  }

  async findPullRequestByBranch(repo: RepoRef, branch: string): Promise<PullRequest | null> {
    const q = `head=${encodeURIComponent(`${repo.owner}:${branch}`)}&state=all&per_page=30`;
    const r = await this.api('GET', `/repos/${repo.owner}/${repo.name}/pulls?${q}`);
    if (r.status !== 200) this.fail(r, 'list pull requests');
    const list = (r.data as any[]).filter((p) => p.head?.ref === branch);
    if (list.length === 0) return null;
    const pick = list.find((p) => p.state === 'open') ?? list.sort((a, b) => b.number - a.number)[0];
    return this.getPullRequest(repo, pick.number);
  }

  async createPullRequest(repo: RepoRef, input: { head: string; base: string; title: string; body: string }): Promise<PullRequest> {
    const r = await this.api('POST', `/repos/${repo.owner}/${repo.name}/pulls`, input);
    if (r.status === 201) return this.toPr(r.data);
    if (r.status === 422) {
      const detail = redactTokens(JSON.stringify(r.data?.errors ?? r.data?.message ?? '')).slice(0, 300);
      throw new GitHubError('unexpected', `GitHub did not accept the pull request: ${detail}`);
    }
    this.fail(r, 'open the pull request');
  }

  async getPullRequest(repo: RepoRef, number: number): Promise<PullRequest> {
    const r = await this.api('GET', `/repos/${repo.owner}/${repo.name}/pulls/${number}`);
    if (r.status !== 200) this.fail(r, `read pull request #${number}`);
    const pr = this.toPr(r.data);
    // Newer API versions no longer include `merge_commit_sha` in the pull request; the "merged" event still names the commit.
    if (pr.merged && !pr.mergeCommitSha) pr.mergeCommitSha = await this.mergeCommitFromEvents(repo, number);
    return pr;
  }

  private async mergeCommitFromEvents(repo: RepoRef, number: number): Promise<string | null> {
    const r = await this.api('GET', `/repos/${repo.owner}/${repo.name}/issues/${number}/events?per_page=100`);
    if (r.status !== 200 || !Array.isArray(r.data)) return null;
    const merged = [...(r.data as { event?: string; commit_id?: string | null }[])].reverse().find((e) => e.event === 'merged' && e.commit_id);
    return merged?.commit_id ?? null;
  }

  async getChecks(repo: RepoRef, sha: string): Promise<ChecksState> {
    const states: ChecksState[] = [];
    const status = await this.api('GET', `/repos/${repo.owner}/${repo.name}/commits/${sha}/status`);
    if (status.status === 200 && (status.data?.total_count ?? 0) > 0) {
      states.push(status.data.state === 'success' ? 'passing' : status.data.state === 'pending' ? 'pending' : 'failing');
    }
    // Fine-grained tokens cannot read check runs; that is not an error here.
    const runs = await this.api('GET', `/repos/${repo.owner}/${repo.name}/commits/${sha}/check-runs`);
    if (runs.status === 200) {
      for (const run of (runs.data?.check_runs ?? []) as any[]) {
        if (run.status !== 'completed') states.push('pending');
        else states.push(['success', 'neutral', 'skipped'].includes(run.conclusion) ? 'passing' : 'failing');
      }
    }
    if (states.includes('failing')) return 'failing';
    if (states.includes('pending')) return 'pending';
    return states.length ? 'passing' : 'none';
  }

  async mergePullRequest(repo: RepoRef, number: number, expectedHeadSha: string): Promise<{ sha: string }> {
    const r = await this.api('PUT', `/repos/${repo.owner}/${repo.name}/pulls/${number}/merge`, { merge_method: 'merge', sha: expectedHeadSha });
    if (r.status === 200 && r.data?.merged) return { sha: String(r.data.sha) };
    const message = redactTokens(String(r.data?.message ?? ''));
    if (r.status === 409) throw new GitHubError('head_changed', `Pull request #${number} changed after it was verified. Sync and review it again.`);
    if (r.status === 405) {
      const pr = await this.getPullRequest(repo, number).catch(() => null);
      if (pr && pr.mergeable === false) {
        throw new GitHubError('merge_conflict', `Pull request #${number} conflicts with ${pr.baseRef} and cannot be merged automatically. Nothing was merged.`);
      }
      throw new GitHubError('not_mergeable', `GitHub will not merge pull request #${number}: ${message || 'it is not mergeable (a branch rule or a required check may block it)'}.`);
    }
    this.fail(r, `merge pull request #${number}`);
  }
}
