import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

    const finish = (r: Partial<ExecResult>) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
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

    const posix = process.platform !== 'win32';
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        shell: false,
        // Own process group so that a timeout can stop the whole tree.
        detached: posix,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      finish({ spawnError: err.message, spawnErrorCode: err.code ?? null });
      return;
    }

    const killTree = (sig: NodeJS.Signals) => {
      if (!child.pid) return;
      try {
        if (posix) process.kill(-child.pid, sig);
        else child.kill(sig);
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
      if (child.pid) options.onSpawn?.(child.pid);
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
    child.on('close', (code, signal) => finish({ code, signal }));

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

/**
 * Finds an executable on PATH (plus optional extra folders) without a shell.
 * Returns the absolute path or null.
 */
export function resolveExecutable(name: string, env: NodeJS.ProcessEnv = process.env, extraDirs: string[] = []): string | null {
  const isWin = process.platform === 'win32';
  const exts = isWin ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  const candidates = (file: string) => (isWin ? [file, ...exts.map((e) => file + e.toLowerCase()), ...exts.map((e) => file + e)] : [file]);
  const isExecutable = (file: string) => {
    try {
      const st = fs.statSync(file);
      if (!st.isFile()) return false;
      if (isWin) return true;
      fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (name.includes('/') || name.includes(path.sep)) {
    const abs = path.resolve(expandHome(name));
    return candidates(abs).find(isExecutable) ?? null;
  }
  const pathVar = env.PATH ?? env.Path ?? '';
  const dirs = [...pathVar.split(path.delimiter).filter(Boolean), ...extraDirs.map(expandHome)];
  for (const dir of dirs) {
    for (const file of candidates(path.join(dir, name))) {
      if (isExecutable(file)) return file;
    }
  }
  return null;
}
