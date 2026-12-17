/**
 * "Open the project": starts the finished target project on this computer so
 * the user can look at what was built.
 *
 * The start command comes from the project settings, the task plan, or (for
 * npm projects) the "start" script. It is run without a shell, in the
 * project's own folder, with a free port in the PORT variable and without any
 * credentials in its environment. It only ever runs on an explicit request
 * and is stopped when the platform stops.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { buildChildEnv } from '../billing.ts';
import { UserError } from '../errors.ts';
import { fastForwardLocalCopy, fetchOrigin } from '../git.ts';
import { splitCommand } from '../util/command.ts';
import { exec, resolveExecutable, spawnTarget } from '../util/exec.ts';
import { ensureDir, tailFile } from '../util/fs.ts';
import { redactTokens } from '../util/redact.ts';
import { isWindows, killProcessTree } from '../util/windows.ts';
import { missingScript } from '../verify.ts';
import { gitAuth, gitContext, type EngineContext } from './context.ts';

export interface RunningApp {
  projectId: string;
  url: string;
  port: number;
  pid: number;
  command: string;
  startedAt: string;
  logPath: string;
}

const running = new Map<string, { info: RunningApp; child: ChildProcess }>();
let exitHookInstalled = false;

function stopChild(child: ChildProcess): void {
  if (child.exitCode !== null || !child.pid) return;
  try {
    killProcessTree(child.pid);
  } catch {
    /* already gone */
  }
}

/** The command that starts the finished project, or null when the project has none. */
export function resolveStartCommand(ctx: EngineContext): string | null {
  if (ctx.project.startCommand) return ctx.project.startCommand;
  if (ctx.plan.startCommand) return ctx.plan.startCommand;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ctx.project.repoPath, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    if (typeof pkg.scripts?.start === 'string') return 'npm start';
  } catch {
    /* not an npm project */
  }
  return null;
}

export function runningApp(projectId: string): RunningApp | null {
  const entry = running.get(projectId);
  if (!entry) return null;
  if (entry.child.exitCode !== null || entry.child.signalCode !== null) {
    running.delete(projectId);
    return null;
  }
  return entry.info;
}

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}

async function findFreePort(from = 4400, to = 4499): Promise<number> {
  for (let port = from; port <= to; port++) if (await portIsFree(port)) return port;
  throw new UserError('NO_FREE_PORT', `No free port between ${from} and ${to} to start the project on.`);
}

async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    await res.arrayBuffer();
    return true; // any HTTP answer means the server is up
  } catch {
    return false;
  }
}

export async function launchProject(ctx: EngineContext, options: { readyTimeoutMs?: number } = {}): Promise<RunningApp> {
  const existing = runningApp(ctx.project.id);
  if (existing) return existing;
  const repo = ctx.project.repoPath;
  if (!fs.existsSync(repo)) throw new UserError('NO_PROJECT_FOLDER', `The project folder ${repo} does not exist.`);

  // Show the latest merged work (fast-forward of a clean folder only; best effort).
  const fetched = await fetchOrigin(repo, gitContext(ctx), await gitAuth(ctx).catch(() => ({ token: null, helperDir: ctx.homeDir }))).catch(() => ({ ok: false }));
  if (fetched.ok) await fastForwardLocalCopy(repo, ctx.project.baseBranch, gitContext(ctx)).catch(() => undefined);

  const command = resolveStartCommand(ctx);
  if (!command) {
    throw new UserError(
      'NO_START_COMMAND',
      ctx.project.repo.host === 'practice'
        ? 'This is a practice project: its files are placeholders, so there is nothing to start.'
        : 'This project has no start command yet. Set one in Settings (for example "npm start").',
    );
  }
  const argv = splitCommand(command);
  const port = await findFreePort();
  const env = buildChildEnv({ parentEnv: ctx.env, config: ctx.config, tool: null, billingMode: 'none', extra: { PORT: String(port), HOST: '127.0.0.1' } });
  const logPath = path.join(ctx.paths.logs, 'app', 'run.log');
  ensureDir(path.dirname(logPath));
  fs.writeFileSync(logPath, `$ ${command}   (PORT=${port})\n`);

  if (ctx.plan.setupCommand) {
    const setup = splitCommand(ctx.plan.setupCommand);
    const exe = resolveExecutable(setup[0]!, env);
    const r = exe ? await exec(exe, setup.slice(1), { cwd: repo, env, timeoutMs: 5 * 60_000 }) : null;
    fs.appendFileSync(logPath, redactTokens(`$ ${ctx.plan.setupCommand}\n${r ? r.stdout + r.stderr : 'not found'}\n`));
    if (!r || r.code !== 0) throw new UserError('SETUP_FAILED', `Preparing the project with "${ctx.plan.setupCommand}" did not work. See ${logPath}.`);
  }
  const missing = missingScript(repo, argv);
  if (missing) throw new UserError('NO_START_COMMAND', `The project cannot be started with "${command}": ${missing}.`);
  const exe = resolveExecutable(argv[0]!, env);
  if (!exe) throw new UserError('NO_START_COMMAND', `"${argv[0]}" was not found on this computer.`);

  const out = fs.openSync(logPath, 'a');
  const target = spawnTarget(exe, argv.slice(1), env);
  const child = spawn(target.command, target.args, {
    cwd: repo,
    env,
    shell: false,
    detached: !isWindows,
    stdio: ['ignore', out, out],
    windowsHide: true,
    windowsVerbatimArguments: target.windowsVerbatimArguments,
  });
  fs.closeSync(out);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.on('exit', () => {
      for (const entry of running.values()) stopChild(entry.child);
    });
  }

  // Ready when the port answers. A project that ignores PORT is found through the address it prints.
  let url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + (options.readyTimeoutMs ?? 30_000);
  let ready = false;
  while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
    if (await answers(url)) {
      ready = true;
      break;
    }
    const printed = /https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/.exec(tailFile(logPath, 4000));
    if (printed && Number(printed[1]) !== port && (await answers(`http://127.0.0.1:${printed[1]}`))) {
      url = `http://127.0.0.1:${printed[1]}`;
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (!ready) {
    stopChild(child);
    const tail = redactTokens(tailFile(logPath, 1500)).trim().split('\n').slice(-6).join('\n');
    throw new UserError(
      'START_FAILED',
      child.exitCode !== null
        ? `The project stopped right after starting (exit code ${child.exitCode}).\n${tail}`
        : `The project did not answer on ${url} in time. It may not be a web application, or it does not use the PORT variable.\n${tail}`,
    );
  }
  const info: RunningApp = { projectId: ctx.project.id, url, port: Number(new URL(url).port), pid: child.pid!, command, startedAt: ctx.now().toISOString(), logPath };
  running.set(ctx.project.id, { info, child });
  child.once('exit', () => {
    if (running.get(ctx.project.id)?.child === child) running.delete(ctx.project.id);
  });
  return info;
}

export async function stopProjectApp(projectId: string): Promise<boolean> {
  const entry = running.get(projectId);
  if (!entry) return false;
  running.delete(projectId);
  stopChild(entry.child);
  await new Promise<void>((resolve) => {
    if (entry.child.exitCode !== null) return resolve();
    const timer = setTimeout(() => {
      try {
        if (entry.child.pid) killProcessTree(entry.child.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
      resolve();
    }, 3000);
    entry.child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  return true;
}
