import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envValue, isWindows, killProcessTree, windowsSpawnTarget, type ProcessContainer, type SpawnTarget } from './windows.ts';

export interface ExecOptions {
  cwd?: string;
  /** The complete environment of the child. Defaults to the parent environment. */
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  input?: string;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  onSpawn?: (pid: number) => void;
  /** Windows only: the program is put in here and the container is closed when the run ends, so that nothing it started stays behind. */
  container?: ProcessContainer | null;
  /** Keep at most this many characters of each stream in memory (the callbacks still see everything). */
  maxBuffer?: number;
}

export interface ExecResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  /** Set when the process could not be started at all (for example ENOENT). */
  spawnError: string | null;
  spawnErrorCode: string | null;
  durationMs: number;
}

/** How long a stopped program's output may stay open on Windows before it is given up on. */
const WINDOWS_CLOSE_GRACE_MS = 5000;

/**
 * What to start for a program and its arguments. The same on macOS and Linux;
 * on Windows the name is looked up first and wrappers such as `npm.cmd` are
 * replaced by the program behind them (see windows.ts).
 */
export function spawnTarget(command: string, args: string[], env: NodeJS.ProcessEnv): SpawnTarget {
  if (!isWindows) return { command, args };
  // Never leave the lookup to Windows: it would prefer a program of that name in the current folder, which may be an agent's worktree.
  const file = resolveExecutable(command, env);
  if (!file) throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
  return windowsSpawnTarget(file, args, env);
}

/**
 * Runs a program with an argument array. There is deliberately no shell here:
 * arguments are never interpolated into a command string.
 */
export function exec(command: string, args: string[], options: ExecOptions = {}): Promise<ExecResult> {
  const started = Date.now();
  const maxBuffer = options.maxBuffer ?? 4_000_000;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    let killTimer: NodeJS.Timeout | null = null;
    let closeTimer: NodeJS.Timeout | null = null;

    const finish = (r: Partial<ExecResult>) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (closeTimer) clearTimeout(closeTimer);
      options.container?.close();
      options.signal?.removeEventListener('abort', onAbort);
      resolve({
        code: null,
        signal: null,
        stdout,
        stderr,
        timedOut,
        cancelled,
        spawnError: null,
        spawnErrorCode: null,
        durationMs: Date.now() - started,
        ...r,
      });
    };

    let child: ReturnType<typeof spawn>;
    try {
      const target = spawnTarget(command, args, options.env ?? process.env);
      child = spawn(target.command, target.args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        shell: false,
        // Own process group so that a timeout can stop the whole tree.
        detached: !isWindows,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: target.windowsVerbatimArguments,
      });
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      finish({ spawnError: err.message, spawnErrorCode: err.code ?? null });
      return;
    }

    const killTree = (sig: NodeJS.Signals) => {
      if (!child.pid) return;
      options.container?.close();
      try {
        killProcessTree(child.pid, sig);
      } catch {
        try {
          child.kill(sig);
        } catch {
          /* already gone */
        }
      }
    };
    const stop = () => {
      killTree('SIGTERM');
      killTimer = setTimeout(() => killTree('SIGKILL'), 3000);
      killTimer.unref();
      if (isWindows) {
        // Without a container, a program started from Git Bash can slip out of the process tree and keep the output open.
        closeTimer = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish({ signal: 'SIGKILL' });
        }, WINDOWS_CLOSE_GRACE_MS);
      }
    };
    const onAbort = () => {
      cancelled = true;
      stop();
    };

    if (options.signal) {
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener('abort', onAbort, { once: true });
    }
    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, options.timeoutMs);
    }

    child.on('spawn', () => {
      if (!child.pid) return;
      options.container?.add(child.pid);
      options.onSpawn?.(child.pid);
    });
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < maxBuffer) stdout += chunk;
      options.onStdout?.(chunk);
    });
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < maxBuffer) stderr += chunk;
      options.onStderr?.(chunk);
    });
    child.on('error', (e) => {
      const err = e as NodeJS.ErrnoException;
      finish({ spawnError: err.message, spawnErrorCode: err.code ?? null });
    });
    child.on('close', (code, signal) => {
      // Windows reports a stopped program as "exit code 1"; say what happened, as the other systems do.
      if (isWindows && (timedOut || cancelled) && code !== 0) finish({ code: null, signal: signal ?? 'SIGTERM' });
      else finish({ code, signal });
    });

    child.stdin?.on('error', () => {
      /* the child may exit before reading its input */
    });
    if (options.input !== undefined) child.stdin?.write(options.input);
    child.stdin?.end();
  });
}

function expandHome(p: string): string {
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

/** File name endings Windows can start, in the order Windows tries them. Others in PATHEXT (scripts for other hosts) are not programs. */
function windowsExtensions(env: NodeJS.ProcessEnv): string[] {
  const listed = (envValue(env, 'PATHEXT') ?? '').split(';').map((e) => e.trim().toLowerCase());
  const usable = listed.filter((e) => ['.com', '.exe', '.bat', '.cmd'].includes(e));
  return usable.length ? usable : ['.com', '.exe', '.bat', '.cmd'];
}

/**
 * Finds an executable on PATH (plus optional extra folders) without a shell.
 * Returns the absolute path or null.
 */
export function resolveExecutable(name: string, env: NodeJS.ProcessEnv = process.env, extraDirs: string[] = []): string | null {
  const exts = isWindows ? windowsExtensions(env) : [];
  // On Windows a file without a known ending cannot be started: next to `npm.cmd` lies an `npm` meant for other systems.
  const candidates = (file: string) => (isWindows ? [...(exts.includes(path.extname(file).toLowerCase()) ? [file] : []), ...exts.map((e) => file + e)] : [file]);
  const isExecutable = (file: string) => {
    try {
      const st = fs.statSync(file);
      if (!st.isFile()) return false;
      if (isWindows) return true;
      fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch {
      return isWindows && isAppAlias(file);
    }
  };
  if (name.includes('/') || name.includes(path.sep)) {
    const abs = path.resolve(expandHome(name));
    return candidates(abs).find(isExecutable) ?? null;
  }
  const pathVar = envValue(env, 'PATH') ?? '';
  const dirs = [...pathVar.split(path.delimiter).map((d) => (isWindows ? d.replace(/^"|"$/g, '') : d)).filter(Boolean), ...extraDirs.map(expandHome)];
  for (const dir of dirs) {
    for (const file of candidates(path.join(dir, name))) {
      if (isExecutable(file)) return file;
    }
  }
  return null;
}

/** Programs from the Microsoft Store (winget, for one) are links that cannot be inspected, only started. */
function isAppAlias(file: string): boolean {
  if (!/[\\/]Microsoft[\\/]WindowsApps[\\/]/i.test(file)) return false;
  try {
    fs.lstatSync(file);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}
