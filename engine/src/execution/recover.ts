/**
 * Recovery after an interruption (the app or the machine stopped while tasks
 * were running). Nothing is ever marked successful here: an interrupted task
 * becomes FAILED with a note describing what was found in the real process
 * table and the real Git state, and waits for an explicit decision.
 */
import fs from 'node:fs';
import { currentBranch, workingTreeChanges } from '../git.ts';
import type { TaskRecord } from '../types.ts';
import { isProcessAlive } from '../util/fs.ts';
import { gitContext, type EngineContext } from './context.ts';
import { isActiveHere } from './run.ts';

export interface RecoveryReport {
  interrupted: { taskId: string; note: string }[];
}

export async function reconcile(ctx: EngineContext): Promise<RecoveryReport> {
  const report: RecoveryReport = { interrupted: [] };
  if (!ctx.store.exists()) return report;
  const candidates = Object.values(ctx.store.read().tasks).filter((t) => t.status === 'RUNNING' || t.status === 'VERIFYING');
  for (const record of candidates) {
    if (isActiveHere(ctx, record.taskId)) continue; // this process is supervising it
    const ownerPid = record.owner?.pid ?? null;
    if (ownerPid && ownerPid !== process.pid && isProcessAlive(ownerPid)) continue; // another running instance owns it

    const findings: string[] = [];
    // An agent that outlived its supervisor is stopped: nobody is checking its work.
    if (record.agentPid && isProcessAlive(record.agentPid)) {
      try {
        process.kill(process.platform === 'win32' ? record.agentPid : -record.agentPid, 'SIGTERM');
        findings.push('The coding agent was still running without supervision and was stopped.');
      } catch {
        findings.push(`The coding agent (process ${record.agentPid}) may still be running; check it manually.`);
      }
    }
    findings.push(await describeGitState(ctx, record));
    const note = `The run was interrupted while the task was ${record.status === 'RUNNING' ? 'running' : 'being verified'} (the app stopped). Nothing was marked as successful. ${findings.join(' ')} Choose "retry" to continue, or "cleanup" to discard the leftovers.`;

    const applied = ctx.store.updateTask(record.taskId, (r) => {
      if (r.attempt !== record.attempt || (r.status !== 'RUNNING' && r.status !== 'VERIFYING')) return false;
      const at = ctx.now().toISOString();
      r.status = 'FAILED';
      r.failure = { kind: 'interrupted', message: 'The run was interrupted before it finished.', at };
      r.needsAttention = note;
      r.finishedAt = at;
      r.owner = null;
      r.agentPid = null;
      return true;
    });
    if (applied) report.interrupted.push({ taskId: record.taskId, note });
  }
  return report;
}

async function describeGitState(ctx: EngineContext, record: TaskRecord): Promise<string> {
  if (!record.worktree || !fs.existsSync(record.worktree)) return 'No worktree had been created yet.';
  try {
    const git = gitContext(ctx);
    const branch = await currentBranch(record.worktree, git);
    const changes = await workingTreeChanges(record.worktree, git);
    const where = `The worktree at ${record.worktree} is kept`;
    const onBranch = branch === record.branch ? `on ${branch}` : `but is on "${branch ?? 'a detached commit'}" instead of ${record.branch}`;
    return `${where} ${onBranch} with ${changes.length} uncommitted file change${changes.length === 1 ? '' : 's'}.`;
  } catch {
    return `The worktree at ${record.worktree} is kept but could not be inspected.`;
  }
}
