/** Commit, push and pull request for a task whose verification passed. */
import { GitHubError, UserError, errorMessage } from '../errors.ts';
import { commitAll, headSha, pushBranch, workingTreeChanges } from '../git.ts';
import type { PullRequest } from '../github/types.ts';
import type { RequirementsDoc } from '../schemas.ts';
import type { PullRequestRef, Task, TaskRecord, VerificationResult } from '../types.ts';
import type { Redactor } from '../util/redact.ts';
import { baseRef, gitAuth, gitContext, repoRef, type EngineContext } from './context.ts';

export function toPrRef(pr: PullRequest): PullRequestRef {
  return { number: pr.number, url: pr.url, state: pr.state, merged: pr.merged, headSha: pr.headSha || null, mergeCommitSha: pr.mergeCommitSha, mergedAt: pr.mergedAt };
}

export interface PrBodyInput {
  task: Task;
  requirements: RequirementsDoc | null;
  verification: VerificationResult;
  summary: string;
  agentReport: string | null;
  madeBy: string;
  simulated: boolean;
  redact: Redactor;
}

export function buildPullRequestBody(input: PrBodyInput): string {
  const { task, verification } = input;
  const reqs = (input.requirements?.requirements ?? []).filter((r) => task.requirementIds.includes(r.id));
  const needHuman = verification.criteria.filter((c) => c.status === 'needs_human_review');
  const lines: string[] = [];
  lines.push(`## Task ${task.id}: ${task.title}`, '', task.description, '');
  if (input.simulated) lines.push('> **Simulated run.** This pull request was produced by the simulated agent; the files contain placeholders, not a real implementation.', '');
  lines.push('### What changed', '', input.summary, '');
  lines.push('### Requirements', '', ...(reqs.length ? reqs.map((r) => `- **${r.id}** (${r.priority}): ${r.text}`) : ['- (none listed)']), '');
  lines.push(
    '### Acceptance criteria',
    '',
    ...verification.criteria.map((c) => `- [${c.status === 'covered_by_checks' ? 'x' : ' '}] ${c.text} — ${c.status === 'covered_by_checks' ? 'covered by the automated checks' : '**needs a human check**'}`),
    '',
  );
  lines.push('### Changed files', '', ...verification.changedFiles.map((f) => `- \`${f}\``), '');
  lines.push(
    '### Verification',
    '',
    `- Command: \`${verification.command}\` — **passed** (exit code ${verification.exitCode ?? 0}, ${(verification.durationMs / 1000).toFixed(1)} s)`,
    ...verification.checks.map((c) => `- ${c.passed ? 'ok' : 'FAILED'} — ${c.name}: ${c.detail}`),
    '',
  );
  lines.push('### Known limitations', '');
  if (needHuman.length) lines.push(`- ${needHuman.length} acceptance criteri${needHuman.length === 1 ? 'on is' : 'a are'} not covered by automated checks and must be checked by a person.`);
  if (verification.outsideOwnershipFiles?.length) {
    lines.push(`- This was a repair attempt. It also changed files that belong to other tasks, which a person should look at: ${verification.outsideOwnershipFiles.map((f) => `\`${f}\``).join(', ')}.`);
  }
  if (input.agentReport) {
    lines.push("- The coding agent's own closing report (unverified, for information only):", '', ...input.agentReport.slice(0, 3000).split('\n').map((l) => `  > ${l}`));
  } else if (!needHuman.length) {
    lines.push('- None reported.');
  }
  lines.push('', '---', `Made by ${input.madeBy} through the AI Delivery Platform. A human reviews and merges this pull request; the platform never merges on its own.`);
  return input.redact(lines.join('\n'));
}

export interface PublishOutcome {
  commit: string;
  pr: PullRequestRef;
  reusedPullRequest: boolean;
}

/**
 * Commits the verified work (if not committed yet), pushes the task branch
 * with a plain push and opens the pull request, unless one already exists
 * for the branch. Throws a UserError that says exactly what is missing.
 */
export async function publishTask(
  ctx: EngineContext,
  task: Task,
  record: Pick<TaskRecord, 'worktree' | 'branch' | 'tool' | 'commit'>,
  body: string,
  commitMessage: string,
): Promise<PublishOutcome> {
  if (!record.worktree || !record.branch) throw new UserError('NOTHING_TO_PUBLISH', `Task ${task.id} has no worktree to publish from.`);
  const git = gitContext(ctx);

  // Commit locally first: the result is kept even when GitHub is unreachable.
  let commit = await headSha(record.worktree, git);
  if ((await workingTreeChanges(record.worktree, git)).length > 0) {
    commit = await commitAll(record.worktree, commitMessage, git);
  }
  if (!commit) throw new UserError('NOTHING_TO_PUBLISH', `Task ${task.id} has no commit to publish.`);

  const access = await ctx.github.validateAccess(repoRef(ctx)).catch((e) => ({ ok: false as const, missing: [] as string[], message: errorMessage(e) }));
  if (!access.ok) {
    throw new GitHubError(
      'no_access',
      `The work is committed locally (${commit.slice(0, 8)} on ${record.branch}) but could not be published: ${access.message}${access.missing.length ? ` Missing: ${access.missing.join(' ')}` : ''}`,
    );
  }
  try {
    await pushBranch(record.worktree, record.branch, git, await gitAuth(ctx));
  } catch (e) {
    throw new GitHubError('unexpected', `The work is committed locally (${commit.slice(0, 8)}) but the branch could not be pushed: ${errorMessage(e)}`);
  }

  const existing = await ctx.github.findPullRequestByBranch(repoRef(ctx), record.branch);
  if (existing && existing.state === 'open') {
    return { commit, pr: toPrRef({ ...existing, headSha: commit }), reusedPullRequest: true };
  }
  const pr = await ctx.github.createPullRequest(repoRef(ctx), {
    head: record.branch,
    base: ctx.project.baseBranch,
    title: `${task.id}: ${task.title}`,
    body,
  });
  return { commit, pr: toPrRef(pr), reusedPullRequest: false };
}

export { baseRef };
