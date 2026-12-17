/**
 * What the platform does differently on Windows. The first group runs on
 * every system; the others need the real thing and are skipped elsewhere.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildChildEnv } from '../billing.ts';
import { cloneRepo, commitAll, prepareTaskWorktree, removeTaskWorktree } from '../git.ts';
import { createSecretStore, DpapiSecretStore } from '../secrets.ts';
import { tempDir } from '../testing/fixtures.ts';
import { ClaudeRunner } from '../runners/claude.ts';
import { createTestProject, fakeExecutable, testConfig, testEnv } from '../testing/harness.ts';
import { exec, resolveExecutable } from './exec.ts';
import { createRedactor } from './redact.ts';
import { isProcessAlive, writeJsonAtomic } from './fs.ts';
import { samePath } from './paths.ts';
import { assignEnv, envValue, isWindows, openProcessContainer, systemProgram, tempDirEnv, unwrapBatch, windowsPowerShell } from './windows.ts';

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

async function until(check: () => boolean, ms = 10_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
}

/** Starts a local server that asks for a login, as GitHub does, and returns what Git answered. */
async function loginSentByGit(helperDir: string, token: string): Promise<{ seen: string[]; error: string }> {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.headers.authorization) {
      seen.push(Buffer.from(req.headers.authorization.replace(/^Basic /, ''), 'base64').toString('utf8'));
      res.writeHead(404).end();
    } else {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' }).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/demo/app.git`;
  let error = '';
  try {
    await cloneRepo(url, path.join(tempDir(), 'clone'), { env: testEnv() }, { token, helperDir });
  } catch (e) {
    error = (e as Error).message;
  } finally {
    server.close();
  }
  return { seen, error };
}

describe('starting programs the Windows way (logic)', () => {
  const root = tempDir('aidp-shim-');

  it('finds the program behind the wrappers npm writes', () => {
    const js = write(path.join(root, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'), '');
    const exe = write(path.join(root, 'node_modules', 'tool', 'tool.exe'), '');
    const script = write(
      path.join(root, 'codex.cmd'),
      [
        '@ECHO off',
        'GOTO start',
        ':find_dp0',
        'SET dp0=%~dp0',
        'EXIT /b',
        ':start',
        'SETLOCAL',
        'CALL :find_dp0',
        '',
        'IF EXIST "%dp0%\\node.exe" (',
        '  SET "_prog=%dp0%\\node.exe"',
        ') ELSE (',
        '  SET "_prog=node"',
        '  SET PATHEXT=%PATHEXT:;.JS;=;%',
        ')',
        '',
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
      ].join('\r\n'),
    );
    expect(unwrapBatch(script)).toMatchObject({ target: js, viaNode: true });
    const direct = write(path.join(root, 'tool.cmd'), '@ECHO off\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\tool\\tool.exe"   %*\r\n');
    expect(unwrapBatch(direct)).toMatchObject({ target: exe, viaNode: false });
  });

  it('finds npm itself next to Node.js', () => {
    const cli = write(path.join(root, 'nodejs', 'node_modules', 'npm', 'bin', 'npm-cli.js'), '');
    const npm = write(path.join(root, 'nodejs', 'npm.cmd'), '@ECHO OFF\r\n"%NODE_EXE%" "%NPM_CLI_JS%" %*\r\n');
    expect(unwrapBatch(npm)).toMatchObject({ target: cli, viaNode: true });
  });

  it('leaves wrappers of an unknown shape to the command interpreter', () => {
    expect(unwrapBatch(write(path.join(root, 'own.cmd'), '@echo hello %*\r\n'))).toBeNull();
    expect(unwrapBatch(write(path.join(root, 'gone.cmd'), '"%dp0%\\node_modules\\missing\\missing.exe" %*\r\n'))).toBeNull();
  });

  it('treats differently spelled variable names as one', () => {
    const env: NodeJS.ProcessEnv = { Path: 'a', Temp: 'old' };
    expect(envValue(env, 'PATH', true)).toBe('a');
    expect(envValue(env, 'PATH', false)).toBeUndefined();
    assignEnv(env, tempDirEnv('new', true), true);
    expect(env).toEqual({ Path: 'a', TMPDIR: 'new', TEMP: 'new', TMP: 'new' });
  });
});

describe('GitHub login for Git', () => {
  it('hands the token to Git, also from a folder with spaces and Turkish letters', async () => {
    const helperDir = path.join(tempDir(), 'Ufuk Çalışma ğüşıİ', '.ai-delivery');
    const { seen, error } = await loginSentByGit(helperDir, 'ghp_testtoken0000000000000000000000000000');
    expect(seen, error).toContain('x-access-token:ghp_testtoken0000000000000000000000000000');
    expect(error).not.toContain('ghp_testtoken');
  });
});

describe.runIf(isWindows)('starting and stopping programs on Windows', () => {
  it('runs the real npm', async () => {
    const npm = resolveExecutable('npm')!;
    expect(npm.toLowerCase()).toMatch(/npm\.cmd$/);
    const r = await exec(npm, ['--version']);
    expect(r, r.stderr).toMatchObject({ code: 0, spawnError: null });
    expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('ignores a file without an ending and a program that only exists in the current folder', async () => {
    const dir = tempDir();
    write(path.join(dir, 'tool'), '#!/bin/sh\n');
    expect(resolveExecutable('tool', { PATH: dir })).toBeNull();
    const cmd = write(path.join(dir, 'tool.cmd'), '@echo planted\r\n');
    expect(resolveExecutable('tool', { Path: dir })).toBe(cmd);
    const r = await exec('tool', [], { cwd: dir, env: { PATH: systemProgram() } });
    expect(r).toMatchObject({ spawnErrorCode: 'ENOENT', stdout: '' });
  });

  it('passes every argument unchanged and never runs one as a command', async () => {
    const dir = path.join(tempDir(), 'a folder & more (1)');
    write(path.join(dir, 'echo-args.txt'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
    const marker = path.join(dir, 'injected');
    const wrapper = write(path.join(dir, 'echo-args.cmd'), `@"${process.execPath}" "%~dp0echo-args.txt" %*\r\n`);
    expect(unwrapBatch(wrapper)).toBeNull(); // so this goes through the command interpreter
    const args = ['plain', 'two words', '', '"quoted"', '%PATH%', '100%', 'a&b', 'a|b>c<d', '^caret^', '!bang!', '(x)', 'ends with \\', 'C:\\dir\\', '\\"', 'ğüşıİ', `" & echo x > "${marker}" & "`, `& echo x > ${marker}`];
    const r = await exec(wrapper, args);
    expect(r, r.stderr + r.spawnError).toMatchObject({ code: 0 });
    expect(JSON.parse(r.stdout)).toEqual(args);
    expect(fs.existsSync(marker)).toBe(false);
    expect(await exec(wrapper, ['one\ntwo'])).toMatchObject({ code: null, spawnError: expect.stringContaining('line break') });
  });

  it('stops everything a program started, not only the program itself', async () => {
    const dir = tempDir();
    const pidFile = path.join(dir, 'pid');
    write(path.join(dir, 'child.js'), `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
    write(path.join(dir, 'parent.js'), `require('child_process').spawn(process.execPath, [${JSON.stringify(path.join(dir, 'child.js'))}], { stdio: 'inherit' }); setInterval(() => {}, 1000);`);
    const controller = new AbortController();
    const run = exec(process.execPath, [path.join(dir, 'parent.js')], { signal: controller.signal });
    expect(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '')).toBe(true);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(isProcessAlive(pid)).toBe(true);
    controller.abort();
    expect(await run).toMatchObject({ cancelled: true, code: null });
    expect(await until(() => !isProcessAlive(pid), 3000)).toBe(true);
  });

  it('can keep programs together for a user whose name has letters outside ASCII', async () => {
    const before = { TEMP: process.env.TEMP, TMP: process.env.TMP };
    const dir = path.join(tempDir(), 'Ufuk Çalışma ğüşıİ');
    fs.mkdirSync(dir);
    Object.assign(process.env, { TEMP: dir, TMP: dir });
    const container = await openProcessContainer();
    Object.assign(process.env, before);
    expect(container).not.toBeNull();
    container!.close();
  });

  it('cancelling a coding tool also stops what it left running in the background of Git Bash', async () => {
    const dir = tempDir();
    const pidFile = path.join(dir, 'pid').replaceAll('\\', '/');
    const child = write(path.join(dir, 'child.js'), `require('fs').writeFileSync('${pidFile}', String(process.pid)); setInterval(() => {}, 1000);`).replaceAll('\\', '/');
    const node = process.execPath.replaceAll('\\', '/');
    const tool = fakeExecutable(dir, 'claude', `cat > /dev/null; sh -c '"${node}" "${child}" > /dev/null 2>&1 &'; sleep 60`);
    const controller = new AbortController();
    const run = new ClaudeRunner(testConfig(), tool).runTask({
      taskId: 'T-01',
      task: { title: 't', filesToCreate: [], filesToModify: [] },
      prompt: 'p',
      cwd: dir,
      model: null,
      env: testEnv(),
      timeoutMs: 50_000,
      maxTurns: null,
      budgetUsd: null,
      tokenBudget: null,
      allowedCommands: [],
      logs: { stdout: path.join(dir, 'a.log'), stderr: path.join(dir, 'b.log'), events: path.join(dir, 'c.log') },
      signal: controller.signal,
      redact: createRedactor(),
    });
    expect(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '', 30_000)).toBe(true);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    const started = Date.now();
    controller.abort();
    expect(await run).toMatchObject({ cancelled: true });
    expect(Date.now() - started).toBeLessThan(4000);
    expect(await until(() => !isProcessAlive(pid), 2000)).toBe(true);
  });

  it('removes a GitHub token from the environment however its name is spelled', () => {
    const env = buildChildEnv({ parentEnv: { github_token: 'ghp_x', Anthropic_Api_Key: 'k', Path: 'p' }, config: testConfig(), tool: 'claude', billingMode: 'subscription' });
    expect(env).toEqual({ Path: 'p' });
  });
});

describe.runIf(isWindows)('files and folders on Windows', () => {
  it('waits until another program lets go of a file it has to replace', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'state.json');
    writeJsonAtomic(file, { n: 1 });
    const flag = path.join(dir, 'locked');
    const script = `$f = [IO.File]::Open('${file}', 'Open', 'Read', 'None'); [IO.File]::WriteAllText('${flag}', 'x'); [Threading.Thread]::Sleep(700); $f.Close()`;
    const holder = exec(windowsPowerShell(), ['-NoProfile', '-Command', script]);
    expect(await until(() => fs.existsSync(flag))).toBe(true);
    expect(() => fs.renameSync(file, `${file}.x`)).toThrow(); // really locked
    writeJsonAtomic(file, { n: 2 });
    await holder;
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ n: 2 });
    expect(fs.readdirSync(dir).sort()).toEqual(['locked', 'state.json']); // no temporary file left behind
  });

  it('recognises a folder by its short and its long name', () => {
    expect(samePath('C:\\PROGRA~1\\Git\\cmd', 'c:/program files/git/CMD')).toBe(true);
    expect(samePath('C:\\PROGRA~1\\does-not-exist\\x', 'C:/Program Files/does-not-exist/X')).toBe(true);
    expect(samePath('C:\\Windows', 'C:\\Windows\\System32')).toBe(false);
  });

  it('keeps Unix line endings and allows long paths in cloned projects', async () => {
    const p = await createTestProject({ initialFiles: { 'README.md': '# app\n', 'run.sh': '#!/bin/sh\necho ok\n' } });
    const git = { env: p.ctx.env };
    const wt = await prepareTaskWorktree({ repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-01', baseBranch: 'main', ownsExisting: false }, git);
    expect(fs.readFileSync(path.join(wt.path, 'run.sh'), 'utf8')).toBe('#!/bin/sh\necho ok\n');
    const deep = path.join(...Array.from({ length: 12 }, (_, i) => `a-rather-long-folder-name-${i}`), 'file.txt');
    write(path.join(wt.path, deep), 'x\r\ny\r\n');
    await commitAll(wt.path, 'deep', git);
    expect((await exec('git', ['show', `HEAD:${deep.split(path.sep).join('/')}`], { cwd: wt.path, env: p.ctx.env })).stdout).toBe('x\ny\n');
  });

  it('says so when a task folder is in use, and can clean it up afterwards', async () => {
    const p = await createTestProject();
    const git = { env: p.ctx.env };
    const wt = await prepareTaskWorktree({ repo: p.repoPath, worktreesRoot: p.ctx.project.worktreesPath, taskId: 'T-01', baseBranch: 'main', ownsExisting: false }, git);
    const sub = path.join(wt.path, 'open');
    fs.mkdirSync(sub);
    const user = spawn(process.execPath, ['-e', 'console.log("in"); setInterval(() => {}, 1000)'], { cwd: sub });
    await new Promise((resolve) => user.stdout.once('data', resolve));
    await expect(removeTaskWorktree(p.repoPath, wt.path, wt.branch, git)).rejects.toMatchObject({ code: 'FOLDER_IN_USE' });
    user.kill();
    await new Promise((resolve) => user.once('exit', resolve));
    expect(await removeTaskWorktree(p.repoPath, wt.path, wt.branch, git)).toMatchObject({ worktreeRemoved: true });
    expect(fs.existsSync(wt.path)).toBe(false);
  });
});

describe.runIf(isWindows)('credentials on Windows', () => {
  it('stores them encrypted for the current user', async () => {
    const home = tempDir();
    const token = 'ghp_abcdefghijklmnopqrstuvwxyz012345';
    const store = createSecretStore(home, {});
    await store.set('github-token', token);
    await store.set('anthropic-api-key', 'sk-ant-test-0000000000000000');
    const file = path.join(home, 'secrets.dpapi.json');
    expect(fs.existsSync(path.join(home, 'secrets.json'))).toBe(false); // the plain-file fallback was not needed
    expect(fs.readFileSync(file, 'utf8')).not.toContain(token);
    // A fresh store, as after a restart of the app.
    const again = new DpapiSecretStore(home, windowsPowerShell());
    expect(await again.get('github-token')).toBe(token);
    expect(await again.get('anthropic-api-key')).toBe('sk-ant-test-0000000000000000');
    expect(await again.get('openai-api-key')).toBeNull();
    await again.delete('github-token');
    await again.delete('anthropic-api-key');
    expect(fs.existsSync(file)).toBe(false);
  });
});
