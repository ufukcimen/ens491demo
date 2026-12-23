/** Client for the local HTTP API. Every state-changing request is JSON. */
import type { RawSprintPlan, RawTaskPlan, RequirementsDoc } from '../../engine/src/schemas.ts';
import type {
  CriterionReview,
  ProjectConfig,
  SprintGraph,
  SprintProgress,
  Stage,
  Task,
  TaskRecord,
  TaskStatus,
  TaskView,
  ValidationIssue,
  VerificationResult,
} from '../../engine/src/types.ts';

export type { RawSprintPlan, RawTaskPlan, RequirementsDoc, SprintGraph, Task, TaskRecord, TaskStatus, TaskView, ValidationIssue, VerificationResult, CriterionReview, Stage };

export class ApiError extends Error {
  code: string;
  details: any;
  issues: ValidationIssue[] | null;
  constructor(code: string, message: string, details?: unknown, issues?: ValidationIssue[]) {
    super(message);
    this.code = code;
    this.details = details;
    this.issues = issues ?? null;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const payload = method === 'GET' ? undefined : (body ?? {});
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: payload !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    });
  } catch {
    throw new ApiError('SERVER_DOWN', 'The app is not responding. Is it still running?');
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* handled below */
  }
  if (!res.ok || data?.error) {
    const e = data?.error ?? { code: `HTTP_${res.status}`, message: `The request failed (${res.status}).` };
    throw new ApiError(e.code, e.message, e.details, e.issues);
  }
  return data as T;
}

export const get = <T,>(path: string) => request<T>('GET', path);
export const post = <T,>(path: string, body?: unknown) => request<T>('POST', path, body);
export const put = <T,>(path: string, body?: unknown) => request<T>('PUT', path, body);
export const del = <T,>(path: string) => request<T>('DELETE', path);

export interface Settings {
  setupComplete: boolean;
  practiceMode: boolean;
  codingTool: 'claude' | 'codex';
  billing: { claude: 'subscription' | 'api'; codex: 'subscription' | 'api' };
  models: Record<'claude' | 'codex', Record<'requirements' | 'decomposition' | 'sprintPlanning' | 'coding', string>>;
  concurrency: number;
  timeoutMinutes: number;
  planningTimeoutMinutes: number;
  maxTurns: number;
  budgetUsdPerTask: number | null;
  tokenBudgetPerTask: number | null;
  retryLimit: number;
  repairAttempts: number;
  workspaceDir: string;
  uiMode: 'guided' | 'expert';
  aiSummaries: boolean;
}

export interface ProjectStatus {
  projectId: string;
  stage: Stage;
  approved: boolean;
  sprints: { id: string; goal: string; status: 'not_started' | 'active' | 'done'; progress: SprintProgress; canStart: boolean }[];
  attention: { taskId: string; message: string }[];
  tasks: { id: string; title: string; sprintId: string; status: TaskStatus; assignee: string | null; prUrl: string | null }[];
}

export interface ModelEntry {
  id: string;
  label: string;
}

export interface AppView {
  settings: Settings;
  secrets: Record<'github-token' | 'anthropic-api-key' | 'openai-api-key', boolean>;
  secretStore: string;
  projects: { id: string; name: string; stage: Stage; repo: string; host: string; runningUrl: string | null }[];
  activeProjectId: string | null;
  project: {
    project: ProjectConfig;
    requirementsDraft: RequirementsDoc | null;
    requirements: RequirementsDoc | null;
    taskPlan: RawTaskPlan | null;
    sprintPlan: RawSprintPlan | null;
  } | null;
  status: ProjectStatus | null;
  planIssues: ValidationIssue[];
  changes: {
    number: number;
    requestText: string | null;
    requirementsDraft: RequirementsDoc | null;
    requirements: RequirementsDoc | null;
    taskPlan: RawTaskPlan | null;
    sprintPlan: RawSprintPlan | null;
  } | null;
  finishedRounds: number;
  canOpenProject: boolean;
  runningApp: { url: string; port: number; command: string } | null;
  config: {
    models: { lastChecked: string; claude: { models: ModelEntry[] }; codex: { models: ModelEntry[] } };
    pricing: {
      lastChecked: string;
      providers: Record<'anthropic' | 'openai', { displayName: string; pricingUrl: string; apiKeysUrl: string; spendLimitUrl: string }>;
      subscriptions: Record<'claude' | 'codex', { provider: 'anthropic' | 'openai'; subscribeUrl: string; usageUrl: string; plans: { name: string; price: string }[]; notIncluded: string; limitsNote: string }>;
    };
    toolsLastChecked: string;
    tools: Record<'claude' | 'codex' | 'gh', { displayName: string; provider: string | null; docsUrl: string; loginCommand: string; manualSteps: string[] }>;
    github: { tokenPages: { fineGrained: string; classic: string; docs: string }; classicScopes: string[]; fineGrainedPermissions: { permission: string; level: string; why: string }[] };
  };
}

/** Answer to "delete this project": refused while its repository still exists on GitHub. */
export type DeleteProjectResult =
  | { deleted: false; name: string; repo: string; repoUrl: string }
  | { deleted: true; name: string; repo: string; host: 'github' | 'practice'; keptFolder: string | null };

export interface ToolStatus {
  id: 'git' | 'node' | 'github' | 'codex' | 'claude';
  displayName: string;
  state: 'not_installed' | 'not_logged_in' | 'ready';
  path: string | null;
  version: string | null;
  loginKind: string | null;
  detail: string;
  missingFlags: string[];
}

export interface DoctorReport {
  tools: ToolStatus[];
  selectedTool: 'claude' | 'codex';
  ready: boolean;
  problems: string[];
}

export interface CostEstimate {
  perTaskUsd: [number, number];
  perSprintUsd: [number, number];
  basis: 'recorded_usage' | 'typical_assumptions';
  recordedTasks: number;
  model: string;
  lastChecked: string;
  pricingUrl: string;
  budgetUsdPerTask: number | null;
  billingMode: 'subscription' | 'api';
  tool: 'claude' | 'codex';
}

export interface Job<T = any> {
  id: string;
  status: 'running' | 'done' | 'failed';
  output: string;
  result: T;
  error: { code: string; message: string; details?: any } | null;
}

export interface ReviewData {
  task: Task;
  status: TaskStatus;
  record: TaskRecord | null;
  summary: string | null;
  verification: VerificationResult | null;
  criteriaNeedingHuman: CriterionReview[];
  diff: string;
  diffStat: string;
  diffTruncated: boolean;
  prUrl: string | null;
  canMerge: boolean;
  mergeBlockers: string[];
}

export interface TaskDetail {
  task: Task;
  record: TaskRecord | null;
  view: TaskView;
  baseBranch: string;
  retriesLeft: number;
}

/** Starts a long-running action and waits for it, reporting its output as it grows. */
export async function runJob<T = any>(path: string, body: unknown, onOutput?: (text: string) => void): Promise<T> {
  const started = await post<Job<T>>(path, body);
  for (;;) {
    const job = await get<Job<T>>(`/api/jobs/${started.id}`);
    onOutput?.(job.output);
    if (job.status === 'done') return job.result;
    if (job.status === 'failed') throw new ApiError(job.error?.code ?? 'FAILED', job.error?.message ?? 'The action failed.', job.error?.details);
    await new Promise((r) => setTimeout(r, 400));
  }
}
