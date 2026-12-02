/**
 * Long-running actions started from the UI (installing a tool, signing in,
 * planning calls). The UI polls a job for its output and result.
 */
import crypto from 'node:crypto';
import { UserError, errorMessage } from '../../engine/src/errors.ts';
import { redactTokens } from '../../engine/src/util/redact.ts';

export interface Job {
  id: string;
  kind: string;
  status: 'running' | 'done' | 'failed';
  output: string;
  result: unknown;
  error: { code: string; message: string; details?: unknown } | null;
  startedAt: string;
  finishedAt: string | null;
}

export class JobManager {
  private readonly jobs = new Map<string, { job: Job; controller: AbortController }>();

  start(kind: string, work: (log: (text: string) => void, signal: AbortSignal) => Promise<unknown>): Job {
    const job: Job = { id: crypto.randomBytes(8).toString('hex'), kind, status: 'running', output: '', result: null, error: null, startedAt: new Date().toISOString(), finishedAt: null };
    const controller = new AbortController();
    this.jobs.set(job.id, { job, controller });
    const log = (text: string) => {
      job.output += redactTokens(text);
      if (job.output.length > 400_000) job.output = job.output.slice(-300_000);
    };
    work(log, controller.signal).then(
      (result) => {
        job.result = result;
        job.status = 'done';
        job.finishedAt = new Date().toISOString();
      },
      (e) => {
        job.error = { code: e instanceof UserError ? e.code : 'UNEXPECTED', message: redactTokens(errorMessage(e)), details: e instanceof UserError ? e.details : undefined };
        job.status = 'failed';
        job.finishedAt = new Date().toISOString();
      },
    );
    this.prune();
    return job;
  }

  get(id: string): Job | null {
    return this.jobs.get(id)?.job ?? null;
  }

  cancel(id: string): boolean {
    const entry = this.jobs.get(id);
    if (!entry || entry.job.status !== 'running') return false;
    entry.controller.abort();
    return true;
  }

  private prune(): void {
    if (this.jobs.size <= 60) return;
    for (const [id, entry] of this.jobs) {
      if (entry.job.status !== 'running') this.jobs.delete(id);
      if (this.jobs.size <= 40) break;
    }
  }
}
