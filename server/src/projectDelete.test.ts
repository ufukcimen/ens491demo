import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type App } from '../../engine/src/app.ts';
import { GitHubError } from '../../engine/src/errors.ts';
import type { GitHubClient, RepoInfo, RepoRef } from '../../engine/src/github/types.ts';
import { getActiveProjectId, projectPaths, setActiveProjectId, writeProjectConfig } from '../../engine/src/home.ts';
import { MemorySecretStore } from '../../engine/src/secrets.ts';
import { tempDir } from '../../engine/src/testing/fixtures.ts';
import { testConfig, testEnv } from '../../engine/src/testing/harness.ts';
import type { ProjectConfig } from '../../engine/src/types.ts';
import { writeJsonAtomic } from '../../engine/src/util/fs.ts';
import { createApiServer } from './server.ts';

let server: http.Server;
let base: string;
let app: App;
let workspace: string;

/** What "GitHub" answers when asked for a repository; each test sets it. */
let onGitHub: (repo: RepoRef) => RepoInfo | null = () => null;
const asked: string[] = [];
const github = {
  kind: 'github',
  getRepo: async (repo: RepoRef) => {
    asked.push(`${repo.owner}/${repo.name}`);
    return onGitHub(repo);
  },
} as unknown as GitHubClient;

const repoInfo = (repo: RepoRef): RepoInfo => ({ ...repo, private: true, defaultBranch: 'main', cloneUrl: `https://github.com/${repo.owner}/${repo.name}.git`, htmlUrl: `https://github.com/${repo.owner}/${repo.name}` });

function addProject(id: string, host: 'github' | 'practice' = 'github'): ProjectConfig {
  const repoPath = path.join(workspace, id, 'repo');
  fs.mkdirSync(repoPath, { recursive: true });
  fs.writeFileSync(path.join(repoPath, 'README.md'), '# kept\n');
  const project: ProjectConfig = {
    schemaVersion: 1,
    id,
    name: `Project ${id}`,
    repo: { owner: 'me', name: id, url: `https://github.com/me/${id}`, cloneUrl: `https://github.com/me/${id}.git`, visibility: 'private', host },
    baseBranch: 'main',
    repoPath,
    worktreesPath: path.join(workspace, id, 'worktrees'),
    verificationCommand: null,
    alwaysAllowedFiles: [],
    hadExistingCode: false,
    stage: 'set_up',
    createdAt: new Date().toISOString(),
  };
  writeProjectConfig(app.homeDir, project);
  return project;
}

async function api(method: string, urlPath: string) {
  const res = await fetch(`${base}${urlPath}`, { method, headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
  return { status: res.status, data: (await res.json()) as any };
}

const listed = async () => ((await api('GET', '/api/app')).data.projects as { id: string }[]).map((p) => p.id);

beforeAll(async () => {
  app = createApp({ homeDir: tempDir('aidp-del-home-'), env: testEnv(), config: testConfig(), secrets: new MemorySecretStore(), github });
  workspace = tempDir('aidp-del-ws-');
  server = createApiServer(app, { port: 0 });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  onGitHub = () => null;
  asked.length = 0;
});

describe('deleting a project', () => {
  it('refuses while the repository still exists on GitHub and says where it is', async () => {
    const project = addProject('still-there');
    setActiveProjectId(app.homeDir, project.id);
    onGitHub = repoInfo;

    const res = await api('DELETE', '/api/projects/still-there');
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ deleted: false, name: 'Project still-there', repo: 'me/still-there', repoUrl: 'https://github.com/me/still-there' });
    expect(asked).toEqual(['me/still-there']);
    // Nothing changed.
    expect(await listed()).toContain('still-there');
    expect(getActiveProjectId(app.homeDir)).toBe('still-there');
    expect(fs.existsSync(projectPaths(app.homeDir, project.id).config)).toBe(true);
  });

  it('deletes the project from the app when the repository is gone, and leaves its folder alone', async () => {
    const project = addProject('gone');
    addProject('other');
    setActiveProjectId(app.homeDir, project.id);

    const res = await api('DELETE', '/api/projects/gone');
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ deleted: true, name: 'Project gone', repo: 'me/gone', host: 'github', keptFolder: project.repoPath });
    expect(await listed()).not.toContain('gone');
    expect(await listed()).toContain('other');
    expect(fs.existsSync(projectPaths(app.homeDir, project.id).dir)).toBe(false);
    // It was the current project: no project is current now.
    const view = (await api('GET', '/api/app')).data;
    expect(view.activeProjectId).toBeNull();
    expect(view.project).toBeNull();
    // The code on this computer is never deleted.
    expect(fs.readFileSync(path.join(project.repoPath, 'README.md'), 'utf8')).toBe('# kept\n');
    // Deleting it again: there is no such project.
    const again = await api('DELETE', '/api/projects/gone');
    expect(again.status).toBe(400);
    expect(again.data.error.code).toBe('NO_PROJECT');
  });

  it('keeps the current project current when another one is deleted', async () => {
    addProject('current');
    addProject('unwanted');
    setActiveProjectId(app.homeDir, 'current');
    expect((await api('DELETE', '/api/projects/unwanted')).data.deleted).toBe(true);
    expect(getActiveProjectId(app.homeDir)).toBe('current');
  });

  it('deletes nothing when GitHub cannot be asked', async () => {
    addProject('unknown-state');
    onGitHub = () => {
      throw new GitHubError('network', 'GitHub could not be reached: offline');
    };
    const res = await api('DELETE', '/api/projects/unknown-state');
    expect(res.status).toBe(400);
    expect(res.data.error.code).toBe('GITHUB_NETWORK');
    expect(await listed()).toContain('unknown-state');
  });

  it('deletes a practice project without asking GitHub', async () => {
    addProject('practice-one', 'practice');
    onGitHub = repoInfo;
    const res = await api('DELETE', '/api/projects/practice-one');
    expect(res.data).toMatchObject({ deleted: true, host: 'practice' });
    expect(asked).toEqual([]);
    expect(await listed()).not.toContain('practice-one');
  });

  it('refuses while a task of the project is running', async () => {
    const project = addProject('busy');
    writeJsonAtomic(projectPaths(app.homeDir, project.id).state, { tasks: { 'T-01': { status: 'MERGED' }, 'T-02': { status: 'RUNNING' } } });
    const res = await api('DELETE', '/api/projects/busy');
    expect(res.status).toBe(400);
    expect(res.data.error.code).toBe('PROJECT_BUSY');
    expect(res.data.error.message).toContain('T-02');
    expect(await listed()).toContain('busy');
  });

  it('rejects an id that is not a project', async () => {
    expect((await api('DELETE', '/api/projects/no-such-project')).data.error.code).toBe('NO_PROJECT');
    expect((await api('DELETE', '/api/projects/..%2F..')).status).toBe(400);
  });
});
