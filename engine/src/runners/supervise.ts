/** Shared child-process supervision for CLI runners: logs, line parsing, timeout, cancellation. */
import fs from 'node:fs';
import path from 'node:path';
import { exec, type ExecResult } from '../util/exec.ts';
import { ensureDir } from '../util/fs.ts';
import { openProcessContainer } from '../util/windows.ts';
import type { Invocation, TaskRunRequest } from './types.ts';

export interface Supervised {
  result: ExecResult;
  /** True when the adapter itself stopped the run (a limit was reached). */
  stoppedByAdapter: boolean;
}

export interface SuperviseHooks {
  /** Called for every complete stdout line. Return text to append to the readable log. */
  onLine: (line: string, stop: () => void) => string | null;
}

/**
 * Runs a tool for a coding task. Raw stdout lines go to the events log, a
 * readable rendering goes to the stdout log, stderr to the stderr log.
 * Everything written is passed through the redactor first.
 */
export async function superviseTaskRun(invocation: Invocation, request: TaskRunRequest, hooks: SuperviseHooks): Promise<Supervised> {
  for (const file of Object.values(request.logs)) ensureDir(path.dirname(file));
  const events = fs.openSync(request.logs.events, 'a');
  const readable = fs.openSync(request.logs.stdout, 'a');
  const errors = fs.openSync(request.logs.stderr, 'a');
  const inner = new AbortController();
  let stoppedByAdapter = false;
  const stop = () => {
    stoppedByAdapter = true;
    inner.abort();
  };
  const forward = () => inner.abort();
  if (request.signal.aborted) inner.abort();
  else request.signal.addEventListener('abort', forward, { once: true });

  let pending = '';
  const handleLine = (line: string) => {
    if (!line.trim()) return;
    fs.writeSync(events, request.redact(line) + '\n');
    let text: string | null = null;
    try {
      text = hooks.onLine(line, stop);
    } catch {
      text = line; // not the structured output we expected: keep it readable
    }
    if (text) fs.writeSync(readable, request.redact(text) + '\n');
  };

  try {
    const container = await openProcessContainer();
    const result = await exec(invocation.command, invocation.args, {
      container,
      cwd: invocation.cwd,
      env: request.env,
      input: invocation.stdin,
      timeoutMs: request.timeoutMs,
      signal: inner.signal,
      onSpawn: request.onSpawn,
      maxBuffer: 64_000,
      onStdout: (chunk) => {
        pending += chunk;
        let nl: number;
        while ((nl = pending.indexOf('\n')) !== -1) {
          handleLine(pending.slice(0, nl));
          pending = pending.slice(nl + 1);
        }
      },
      onStderr: (chunk) => fs.writeSync(errors, request.redact(chunk)),
    });
    if (pending) handleLine(pending);
    return { result, stoppedByAdapter };
  } finally {
    request.signal.removeEventListener('abort', forward);
    fs.closeSync(events);
    fs.closeSync(readable);
    fs.closeSync(errors);
  }
}

export function truncate(text: string, max = 400): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}
