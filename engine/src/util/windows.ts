/**
 * Everything the platform has to do differently on Windows when it starts or
 * stops another program. On macOS and Linux none of this is used.
 *
 * Windows programs come in two kinds. A real program (`git.exe`) can be
 * started directly. A wrapper (`npm.cmd`, and every tool installed with npm)
 * is a text file that only the command interpreter understands, and that
 * interpreter would read special characters in the arguments as commands.
 * So wrappers are opened up and the program behind them is started directly;
 * only an unknown wrapper goes through the interpreter, with every special
 * character escaped.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const isWindows = process.platform === 'win32';

/** Reads an environment variable. Windows treats `Path` and `PATH` as the same name; a copied environment object does not. */
export function envValue(env: NodeJS.ProcessEnv, name: string, windows = isWindows): string | undefined {
  if (!windows || env[name] !== undefined) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

/** Sets variables and removes other spellings of the same name, so that the new value is the one a Windows program sees. */
export function assignEnv(env: NodeJS.ProcessEnv, values: Record<string, string>, windows = isWindows): void {
  for (const [name, value] of Object.entries(values)) {
    if (windows) for (const k of Object.keys(env)) if (k !== name && k.toUpperCase() === name.toUpperCase()) delete env[k];
    env[name] = value;
  }
}

/** Variables that point a program at its own temporary folder. */
export function tempDirEnv(dir: string, windows = isWindows): Record<string, string> {
  return windows ? { TMPDIR: dir, TEMP: dir, TMP: dir } : { TMPDIR: dir };
}

export interface SpawnTarget {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

const isBatch = (file: string) => /\.(cmd|bat)$/i.test(file);
const isFile = (file: string) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** The program behind an npm-style wrapper, or null when the wrapper has another shape. */
export function unwrapBatch(file: string): { target: string; viaNode: boolean; node: string } | null {
  const dir = path.dirname(file);
  const bundledNode = path.join(dir, 'node.exe');
  const node = isFile(bundledNode) ? bundledNode : process.execPath;
  // npm itself. Its wrapper also looks for a newer npm in the user's npm folder; the one next to it is always complete.
  const own = /^(npm|npx)\.cmd$/i.exec(path.basename(file));
  if (own) {
    const cli = path.join(dir, 'node_modules', 'npm', 'bin', `${own[1]!.toLowerCase()}-cli.js`);
    if (isFile(cli)) return { target: cli, viaNode: true, node };
  }
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  // Wrappers written by npm, pnpm and corepack end in:  "%_prog%" "%dp0%\path\to\cli.js" %*   or   "%dp0%\path\to\tool.exe" %*
  const calls = [...text.matchAll(/(?:"%_prog%"|"%(?:~dp0|dp0%)\\node\.exe"|(^|[\s&@]))[ \t]*"%(?:~dp0|dp0%)\\?([^"%\r\n]+)"[ \t]+%\*/gm)];
  const last = calls[calls.length - 1];
  if (!last) return null;
  const target = path.resolve(dir, last[2]!.replace(/\\/g, path.sep));
  if (!isFile(target)) return null;
  if (/\.exe$/i.test(target)) return { target, viaNode: false, node };
  // A script is only started with Node when the wrapper itself would do that.
  if (/\.(c|m)?js$/i.test(target) && /node\.exe|"_prog=node"/i.test(text)) return { target, viaNode: true, node };
  return null;
}

const CMD_SPECIAL = /([()\][%!^"`<>&|;, *?])/g;

/**
 * One argument for a wrapper started through the command interpreter. The
 * text is read twice (by the interpreter and again by the wrapper when it
 * passes `%*` on), so special characters are escaped twice.
 */
export function escapeForBatch(arg: string): string {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_SPECIAL, '^$1').replace(CMD_SPECIAL, '^$1');
}

/** Turns a resolved program and its arguments into something Windows can start without misreading the arguments. */
export function windowsSpawnTarget(file: string, args: string[], env: NodeJS.ProcessEnv): SpawnTarget {
  if (!isBatch(file)) return { command: file, args };
  const inner = unwrapBatch(file);
  if (inner) return inner.viaNode ? { command: inner.node, args: [inner.target, ...args] } : { command: inner.target, args };
  const bad = args.find((a) => /[\0\r\n]/.test(a));
  if (bad !== undefined) throw new Error(`${path.basename(file)} cannot be started: one of its arguments contains a line break, which Windows batch files do not accept.`);
  const line = [path.normalize(file).replace(CMD_SPECIAL, '^$1'), ...args.map(escapeForBatch)].join(' ');
  return { command: envValue(env, 'ComSpec', true) ?? systemProgram('cmd.exe'), args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true };
}

/** A program that belongs to Windows itself, by full path: never something of the same name in the current folder. */
export function systemProgram(...relative: string[]): string {
  return path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...relative);
}

export const windowsPowerShell = () => systemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe');

/** The environment for Windows PowerShell. Started from PowerShell 7 it would inherit a module path on which it does not find its own commands. */
export function powershellEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PSMODULEPATH'));
}

export interface ProcessContainer {
  add(pid: number): void;
  /** Ends every program in the container. */
  close(): void;
}

/**
 * Opens a container for a coding tool on Windows (see windows-job.ps1). It is
 * ready before the tool starts, so nothing the tool starts can escape it.
 * Returns null on other systems, which have process groups, and when this
 * computer does not allow it; stopping then falls back to the process tree.
 */
export function openProcessContainer(timeoutMs = 20_000): Promise<ProcessContainer | null> {
  if (!isWindows) return Promise.resolve(null);
  const script = fileURLToPath(new URL('./windows-job.ps1', import.meta.url));
  return new Promise((resolve) => {
    const helper = spawn(windowsPowerShell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      env: powershellEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const close = () => void helper.kill();
    const giveUp = () => {
      clearTimeout(timer);
      close();
      resolve(null);
    };
    const timer = setTimeout(giveUp, timeoutMs);
    helper.on('error', giveUp);
    helper.on('exit', giveUp);
    helper.stdin.on('error', () => undefined);
    helper.stdout.setEncoding('utf8').on('data', (text: string) => {
      if (!text.includes('ready')) return;
      clearTimeout(timer);
      resolve({ add: (pid) => void helper.stdin.write(`${pid}\n`), close });
    });
  });
}

/**
 * Stops a program together with everything it started. On macOS and Linux the
 * program runs in its own process group, which receives the signal. Windows
 * has no such groups and no polite way to ask: the whole tree is ended.
 * Throws when the program could not be stopped.
 */
export function killProcessTree(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (!isWindows) {
    process.kill(-pid, signal);
    return;
  }
  const r = spawnSync(systemProgram('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10_000 });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    // Also reported when a child ended by itself a moment earlier; what counts is whether the program is gone.
    process.kill(pid, 'SIGKILL');
  }
}
