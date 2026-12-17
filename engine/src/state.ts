/**
 * Persistent execution state: one JSON file per project.
 *
 * - Every change goes through `update()`: take the lock, re-read the file,
 *   apply the change, write atomically, release the lock. The CLI and the
 *   local server can therefore work on the same project without losing updates.
 * - The lock is a file created with O_EXCL that holds the owner's PID. A lock
 *   whose owner is no longer alive is treated as stale and replaced.
 */
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './errors.ts';
import type { ExecutionState, StoredStatus, TaskRecord } from './types.ts';
import { ensureDir, isLockError, isProcessAlive, readJsonIfExists, retryWhileLocked, sleepSync, writeJsonAtomic } from './util/fs.ts';
import { isWindows } from './util/windows.ts';

export function emptyState(projectId: string, now: Date = new Date()): ExecutionState {
  return {
    schemaVersion: 1,
    projectId,
    approved: false,
    approvedAt: null,
    planHash: null,
    sprints: {},
    tasks: {},
    updatedAt: now.toISOString(),
  };
}

export function newTaskRecord(taskId: string, status: StoredStatus): TaskRecord {
  return {
    taskId,
    status,
    assignee: null,
    attempt: 0,
    tool: null,
    model: null,
    billingMode: null,
    branch: null,
    worktree: null,
    port: null,
    startedAt: null,
    finishedAt: null,
    exit: null,
    usage: null,
    verification: null,
    summary: null,
    agentReport: null,
    commit: null,
    pr: null,
    failure: null,
    reviewNote: null,
    needsAttention: null,
    logs: null,
    owner: null,
    agentPid: null,
    history: [],
  };
}

/**
 * Records the human approval of a plan: freezes the plan hash and makes the
 * first sprint startable. Later sprints start only on an explicit action.
 */
export function approveInState(state: ExecutionState, sprintIds: string[], planHash: string, now: Date): void {
  state.approved = true;
  state.approvedAt = now.toISOString();
  state.planHash = planHash;
  state.sprints = {};
  sprintIds.forEach((id, index) => {
    state.sprints[id] = { status: index === 0 ? 'active' : 'not_started', startedAt: index === 0 ? now.toISOString() : null, completedAt: null };
  });
}

export interface StateStoreOptions {
  lockTimeoutMs?: number;
  now?: () => Date;
}

export class StateStore {
  readonly file: string;
  readonly lockFile: string;
  private readonly projectId: string;
  private readonly lockTimeoutMs: number;
  private readonly now: () => Date;
  private lockDepth = 0;

  constructor(file: string, projectId: string, options: StateStoreOptions = {}) {
    this.file = file;
    this.lockFile = `${file}.lock`;
    this.projectId = projectId;
    this.lockTimeoutMs = options.lockTimeoutMs ?? 5000;
    this.now = options.now ?? (() => new Date());
  }

  exists(): boolean {
    return fs.existsSync(this.file);
  }

  read(): ExecutionState {
    const state = readJsonIfExists<ExecutionState>(this.file);
    if (!state) return emptyState(this.projectId, this.now());
    if (state.schemaVersion !== 1) {
      throw new UserError('STATE_VERSION', `The state file ${this.file} has an unsupported version (${String(state.schemaVersion)}).`);
    }
    return state;
  }

  /** Read-modify-write under the cross-process lock. Returns whatever `fn` returns. */
  update<T>(fn: (state: ExecutionState) => T): T {
    this.acquire();
    try {
      const state = this.read();
      const result = fn(state);
      state.updatedAt = this.now().toISOString();
      writeJsonAtomic(this.file, state);
      return result;
    } finally {
      this.release();
    }
  }

  /** Convenience: update one task record that must already exist. */
  updateTask<T>(taskId: string, fn: (record: TaskRecord, state: ExecutionState) => T): T {
    return this.update((state) => {
      const record = state.tasks[taskId];
      if (!record) throw new UserError('NO_TASK_RECORD', `Task ${taskId} has not been started yet.`);
      return fn(record, state);
    });
  }

  private acquire(): void {
    if (this.lockDepth > 0) {
      this.lockDepth++;
      return;
    }
    ensureDir(path.dirname(this.lockFile));
    const deadline = Date.now() + this.lockTimeoutMs;
    for (;;) {
      try {
        const fd = fs.openSync(this.lockFile, 'wx');
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
        fs.closeSync(fd);
        this.lockDepth = 1;
        return;
      } catch (e) {
        // Windows answers "access denied" instead of "exists" while the previous holder's file is still being deleted.
        const beingDeleted = isWindows && isLockError(e);
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' && !(beingDeleted && Date.now() <= deadline)) throw e;
      }
      const holder = this.lockHolder();
      if (holder !== null && holder !== process.pid && !isProcessAlive(holder)) {
        // The process that held the lock is gone: the lock is stale.
        try {
          retryWhileLocked(() => fs.unlinkSync(this.lockFile));
        } catch {
          /* someone else removed it first */
        }
        if (Date.now() <= deadline) continue;
      }
      if (Date.now() > deadline) {
        throw new UserError(
          'STATE_LOCKED',
          `Another process (PID ${holder ?? 'unknown'}) is changing this project's state. Try again in a moment.`,
        );
      }
      sleepSync(25);
    }
  }

  private release(): void {
    this.lockDepth--;
    if (this.lockDepth > 0) return;
    try {
      retryWhileLocked(() => fs.unlinkSync(this.lockFile));
    } catch {
      /* nothing to release */
    }
  }

  private lockHolder(): number | null {
    try {
      const data = JSON.parse(fs.readFileSync(this.lockFile, 'utf8')) as { pid?: number };
      return typeof data.pid === 'number' ? data.pid : null;
    } catch {
      return null;
    }
  }
}
