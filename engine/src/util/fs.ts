import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isWindows } from './windows.ts';

/**
 * On Windows a file that another program has open (a virus scanner, the
 * search index, the app next to the CLI) cannot be replaced or deleted at
 * that moment. Such a refusal passes within milliseconds, so the operation is
 * repeated for up to about two seconds. Elsewhere it runs exactly once.
 */
export function retryWhileLocked<T>(fn: () => T): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return fn();
    } catch (e) {
      if (!isWindows || attempt >= 12 || !(isLockError(e) || (e as NodeJS.ErrnoException).code === 'ENOTEMPTY')) throw e;
      sleepSync(Math.min(250, 10 * 2 ** attempt));
    }
  }
}

export function isLockError(e: unknown): boolean {
  return ['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '');
}

/** Deletes a folder with everything in it; a missing folder is fine. */
export function removeTree(dir: string): void {
  // Not Node's own maxRetries: it repeats per level of nested folders and can take minutes.
  retryWhileLocked(() => fs.rmSync(dir, { recursive: true, force: true }));
}

/** Deletes a temporary folder of our own. Leftovers are harmless, so a failure never hides the result of the work. */
export function removeScratch(dir: string): void {
  try {
    removeTree(dir);
  } catch {
    /* the system clears its temporary folder */
  }
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function readJsonIfExists<T = unknown>(file: string): T | null {
  let text: string;
  try {
    text = retryWhileLocked(() => fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  return JSON.parse(text) as T;
}

export function readJson<T = unknown>(file: string): T {
  return JSON.parse(retryWhileLocked(() => fs.readFileSync(file, 'utf8'))) as T;
}

/**
 * Atomic write: write a temporary file in the same directory, flush it, then
 * rename it over the target. A crash leaves either the old or the new file.
 */
export function writeFileAtomic(file: string, content: string, mode?: number): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'w', mode ?? 0o644);
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    retryWhileLocked(() => fs.renameSync(tmp, file));
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  if (mode !== undefined) {
    try {
      fs.chmodSync(file, mode);
    } catch {
      /* best effort on platforms without POSIX modes */
    }
  }
}

export function writeJsonAtomic(file: string, value: unknown, mode?: number): void {
  writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n', mode);
}

export function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export function exists(p: string): boolean {
  return fs.existsSync(p);
}

/** Returns the last `maxBytes` of a file as text ('' when the file does not exist). */
export function tailFile(file: string, maxBytes = 16_000): string {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return '';
  }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) {
      const nl = text.indexOf('\n');
      if (nl !== -1) text = text.slice(nl + 1);
    }
    return text;
  } finally {
    fs.closeSync(fd);
  }
}

export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function isProcessAlive(pid: number | null | undefined): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
