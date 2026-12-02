/** Everything the execution engine needs for one project. Built by `app.ts`; tests inject fakes here. */
import os from 'node:os';
import path from 'node:path';
import type { PlatformConfig } from '../config.ts';
import { UserError } from '../errors.ts';
import type { GitAuth, GitContext } from '../git.ts';
import type { GitHubClient, RepoRef } from '../github/types.ts';
import type { ProjectPaths } from '../home.ts';
import { writeProjectConfig } from '../home.ts';
import type { ReadinessLimits } from '../plan/readiness.ts';
import type { RunnerRegistry } from '../runners/index.ts';
import type { RequirementsDoc } from '../schemas.ts';
import type { SecretStore } from '../secrets.ts';
import type { Settings } from '../settings.ts';
import type { StateStore } from '../state.ts';
import type { SummaryWriter } from '../summary.ts';
import type { ExecutionState, Plan, ProjectConfig, Stage, TaskLogs } from '../types.ts';
import { resolveInside } from '../util/paths.ts';

export interface EngineContext {
  homeDir: string;
  config: PlatformConfig;
  settings: Settings;
  project: ProjectConfig;
  paths: ProjectPaths;
  plan: Plan;
  planHash: string;
  requirements: RequirementsDoc | null;
  store: StateStore;
  github: GitHubClient;
  runners: RunnerRegistry;
  secrets: SecretStore;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  /** Writes the AI change summary; null means "factual summary only". */
  summaryWriter: SummaryWriter | null;
}

export function limitsOf(ctx: EngineContext, maxParallel?: number): ReadinessLimits {
  return {
    concurrency: maxParallel && maxParallel > 0 ? Math.min(maxParallel, 8) : ctx.settings.concurrency,
    retryLimit: ctx.settings.retryLimit,
  };
}

export function gitContext(ctx: EngineContext): GitContext {
  return { env: ctx.env };
}

export async function gitAuth(ctx: EngineContext): Promise<GitAuth> {
  const { token } = await ctx.github.gitAuth();
  return { token, helperDir: path.join(ctx.homeDir, 'bin') };
}

export function repoRef(ctx: EngineContext): RepoRef {
  return { owner: ctx.project.repo.owner, name: ctx.project.repo.name };
}

export function baseRef(ctx: EngineContext): string {
  return `origin/${ctx.project.baseBranch}`;
}

export function verificationCommandOf(ctx: EngineContext): string {
  return ctx.project.verificationCommand ?? ctx.plan.verificationCommand;
}

export function taskLogPaths(ctx: EngineContext, taskId: string, attempt: number): TaskLogs {
  const dir = resolveInside(ctx.paths.logs, taskId, `attempt-${attempt}`);
  return {
    dir,
    stdout: path.join(dir, 'agent.log'),
    stderr: path.join(dir, 'agent.stderr.log'),
    events: path.join(dir, 'events.jsonl'),
    verification: path.join(dir, 'verification.log'),
  };
}

export function taskTempDir(ctx: EngineContext, taskId: string): string {
  return path.join(os.tmpdir(), 'aidp', ctx.project.id, taskId);
}

/** Execution only ever runs the plan that was approved. */
export function requireApprovedPlan(ctx: EngineContext, state: ExecutionState): void {
  if (!state.approved) throw new UserError('PLAN_NOT_APPROVED', 'The plan has not been approved yet. Nothing can be started before approval.');
  if (state.planHash !== ctx.planHash) {
    throw new UserError('PLAN_CHANGED', 'The plan files changed after the plan was approved. Restore the approved plan; an approved plan cannot be edited.');
  }
}

export function setStage(ctx: EngineContext, stage: Stage): void {
  if (ctx.project.stage === stage) return;
  ctx.project.stage = stage;
  writeProjectConfig(ctx.homeDir, ctx.project);
}
