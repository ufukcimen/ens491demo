/**
 * The simulated coding agent. It does no AI work: it writes placeholder
 * content into the files the task declares, so that the whole pipeline
 * (worktree, verification, commit, pull request, review, merge) can be
 * exercised in tests, in practice mode and in demos without any AI usage.
 * Its results are never to be presented as real agent output.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from '../util/fs.ts';
import { isPattern } from '../util/glob.ts';
import { resolveInside } from '../util/paths.ts';
import type { CodingRunner, TaskRunRequest, TaskRunResult, TextRunResult } from './types.ts';

export type MockBehavior = 'success' | 'fail' | 'hang' | 'out_of_scope' | 'no_changes' | 'broken_checks';

export interface MockOptions {
  behavior?: MockBehavior;
  /** Simulated working time. */
  delayMs?: number;
  /** Existing files outside the task that the simulated agent also changes (repair attempts in tests). */
  alsoModify?: string[];
}

/**
 * The simulated project's check command. It fails while the marker file
 * exists; the marker is ignored by Git (see the simulated .gitignore), so
 * "failing checks" can be simulated for any task without leaving its scope.
 */
const FAILURE_MARKER = 'simulated-failure.sqlite';
const MOCK_VERIFY_SCRIPT = `node -e "if(require('fs').existsSync('${FAILURE_MARKER}')){console.error('1 test failed (simulated)');process.exit(1)}console.log('Simulated project: checks passed.')"`;

function placeholder(file: string, taskId: string, title: string): string | null {
  const base = path.basename(file);
  const note = `Placeholder written by the simulated coding agent for ${taskId} (${title}). Not real code.`;
  if (base === 'package-lock.json') return null; // produced by the setup command
  if (base === 'package.json') {
    return JSON.stringify({ name: 'simulated-project', version: '0.0.0', private: true, scripts: { verify: MOCK_VERIFY_SCRIPT }, 'x-simulated': note }, null, 2) + '\n';
  }
  if (base === '.gitignore') return 'node_modules/\n*.sqlite\n';
  if (base.endsWith('.json')) return JSON.stringify({ simulated: note }, null, 2) + '\n';
  if (/\.(js|mjs|cjs|ts|tsx|jsx|css)$/.test(base)) return `/* ${note} */\n`;
  if (/\.(html|md)$/.test(base)) return `<!-- ${note} -->\n`;
  return `${note}\n`;
}

function modify(file: string, abs: string, taskId: string, title: string): void {
  if (!fs.existsSync(abs)) {
    const content = placeholder(file, taskId, title);
    if (content !== null) fs.writeFileSync(abs, content);
    return;
  }
  const base = path.basename(file);
  if (base.endsWith('.json')) {
    try {
      const data = JSON.parse(fs.readFileSync(abs, 'utf8')) as Record<string, unknown>;
      data[`x-simulated-${taskId}`] = true;
      fs.writeFileSync(abs, JSON.stringify(data, null, 2) + '\n');
      return;
    } catch {
      /* fall through to appending */
    }
  }
  const line = /\.(html|md)$/.test(base) ? `<!-- Simulated change for ${taskId} -->` : /\.(js|mjs|cjs|ts|tsx|jsx|css)$/.test(base) ? `/* Simulated change for ${taskId} */` : `Simulated change for ${taskId}`;
  fs.appendFileSync(abs, `${line}\n`);
}

export class MockRunner implements CodingRunner {
  readonly id = 'mock';
  readonly displayName = 'Simulated agent (no AI)';
  readonly tool = null;

  constructor(private readonly defaults: MockOptions = {}) {}

  async runTask(request: TaskRunRequest): Promise<TaskRunResult> {
    const options: MockOptions = { ...this.defaults, ...(request.options as MockOptions | undefined) };
    const behavior = options.behavior ?? 'success';
    const delayMs = behavior === 'hang' ? Number.MAX_SAFE_INTEGER : (options.delayMs ?? 0);
    for (const file of Object.values(request.logs)) ensureDir(path.dirname(file));
    const log = (line: string) => fs.appendFileSync(request.logs.stdout, request.redact(line) + '\n');
    const event = (type: string, data: Record<string, unknown> = {}) =>
      fs.appendFileSync(request.logs.events, JSON.stringify({ type, at: new Date().toISOString(), ...data }) + '\n');
    fs.appendFileSync(request.logs.stderr, '');
    const base: TaskRunResult = {
      exitCode: 0,
      signal: null,
      timedOut: false,
      cancelled: false,
      limitHit: null,
      spawnError: null,
      usage: null,
      finalMessage: null,
      errorMessage: null,
    };

    log(`[simulated agent] starting ${request.taskId} in ${request.cwd}`);
    event('mock.started', { taskId: request.taskId, behavior });

    const waited = await wait(Math.min(delayMs, request.timeoutMs + 1), request.signal, request.timeoutMs);
    if (waited === 'cancelled') {
      log('[simulated agent] cancelled');
      return { ...base, exitCode: null, signal: 'SIGTERM', cancelled: true };
    }
    if (waited === 'timeout') {
      log('[simulated agent] stopped: time limit reached');
      return { ...base, exitCode: null, signal: 'SIGTERM', timedOut: true };
    }

    if (behavior === 'no_changes') {
      log('[simulated agent] made no changes');
      return { ...base, finalMessage: 'Simulated run: nothing was changed.' };
    }

    const written: string[] = [];
    const write = (file: string, mode: 'create' | 'modify') => {
      if (isPattern(file)) return; // a pattern names an area, not one file
      const abs = resolveInside(request.cwd, file);
      ensureDir(path.dirname(abs));
      if (mode === 'create') {
        const content = placeholder(file, request.taskId, request.task.title);
        if (content === null) return;
        fs.writeFileSync(abs, content);
      } else {
        modify(file, abs, request.taskId, request.task.title);
      }
      written.push(file);
      log(`[simulated agent] ${mode === 'create' ? 'created' : 'modified'} ${file}`);
      event('mock.file', { file, mode });
    };
    for (const f of request.task.filesToCreate) write(f, 'create');
    for (const f of request.task.filesToModify) write(f, 'modify');
    for (const f of options.alsoModify ?? []) write(f, 'modify');

    if (behavior === 'out_of_scope') {
      fs.writeFileSync(path.join(request.cwd, 'UNDECLARED.txt'), 'A file the task did not declare.\n');
      log('[simulated agent] created UNDECLARED.txt (outside the declared files)');
    }
    const marker = path.join(request.cwd, FAILURE_MARKER);
    if (behavior === 'broken_checks') {
      fs.writeFileSync(marker, 'The simulated checks fail while this file exists.\n');
      log('[simulated agent] left the project in a state where its checks fail');
    } else {
      fs.rmSync(marker, { force: true });
    }
    if (behavior === 'fail') {
      log('[simulated agent] exiting with an error (simulated failure)');
      event('mock.failed');
      return { ...base, exitCode: 1, errorMessage: 'Simulated agent failure.', finalMessage: 'Simulated run: the agent gave up.' };
    }
    event('mock.completed', { files: written });
    log('[simulated agent] finished');
    return {
      ...base,
      finalMessage: `Simulated run: wrote placeholder content to ${written.length} file(s). No real implementation was produced.`,
    };
  }

  async runText(): Promise<TextRunResult> {
    return { ok: false, text: '', usage: null, error: 'The simulated agent cannot answer planning questions.' };
  }
}

function wait(ms: number, signal: AbortSignal, timeoutMs: number): Promise<'done' | 'cancelled' | 'timeout'> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve('cancelled');
    const willTimeOut = ms > timeoutMs;
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve(willTimeOut ? 'timeout' : 'done');
      },
      willTimeOut ? timeoutMs : ms,
    );
    const onAbort = () => {
      clearTimeout(timer);
      resolve('cancelled');
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
