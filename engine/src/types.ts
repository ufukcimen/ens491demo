/**
 * Core data types of the execution engine.
 *
 * These are the engine's *internal* shapes. Planning-agent JSON is converted
 * into them by `plan/loader.ts`, so nothing else depends on what an LLM wrote.
 */

export type TaskStatus =
  | 'PENDING'
  | 'BLOCKED'
  | 'READY'
  | 'RUNNING'
  | 'VERIFYING'
  | 'ASSIGNED_TO_DEVELOPER'
  | 'AWAITING_REVIEW'
  | 'MERGED'
  | 'FAILED';

/** Statuses that are written to the state file. PENDING/BLOCKED/READY are always derived. */
export type StoredStatus = Exclude<TaskStatus, 'PENDING' | 'BLOCKED' | 'READY'>;

export type Assignee = 'ai' | 'developer';
export type BillingMode = 'subscription' | 'api';
export type ToolId = 'claude' | 'codex';
export type UiMode = 'guided' | 'expert';
export type PlanningRole = 'requirements' | 'decomposition' | 'sprintPlanning';
export type ModelRole = PlanningRole | 'coding';

export interface AcceptanceCriterion {
  text: string;
  /** `test`: the task's automated checks are expected to prove it. `human`: a person must look. */
  verifiedBy: 'test' | 'human';
}

export interface Task {
  id: string;
  title: string;
  description: string;
  requirementIds: string[];
  acceptanceCriteria: AcceptanceCriterion[];
  dependencies: string[];
  filesToCreate: string[];
  filesToModify: string[];
  sprintId: string;
  /** Zero-based wave index inside the sprint. */
  wave: number;
  /** Position in the task plan; the deterministic tie-breaker everywhere. */
  order: number;
}

export interface Sprint {
  id: string;
  goal: string;
  order: number;
  taskIds: string[];
  waves: string[][];
}

export interface Plan {
  verificationCommand: string;
  setupCommand: string | null;
  startCommand: string | null;
  tasks: Task[];
  sprints: Sprint[];
}

export interface ValidationIssue {
  code: string;
  message: string;
  path?: string;
}

export type FailureKind =
  | 'agent_failed'
  | 'timeout'
  | 'limit_reached'
  | 'cancelled'
  | 'interrupted'
  | 'branch_mismatch'
  | 'no_changes'
  | 'scope_violation'
  | 'test_failure'
  | 'lint_or_type_failure'
  | 'missing_tooling'
  | 'publish_failed'
  | 'pr_closed'
  | 'sent_back'
  | 'unexpected_error';

export interface VerificationCheck {
  name: 'agent_exit' | 'branch' | 'changes' | 'scope' | 'setup' | 'command';
  passed: boolean;
  detail: string;
}

export interface CriterionReview {
  text: string;
  verifiedBy: 'test' | 'human';
  status: 'covered_by_checks' | 'needs_human_review';
}

export interface VerificationResult {
  passed: boolean;
  failureKind: FailureKind | null;
  checks: VerificationCheck[];
  command: string | null;
  exitCode: number | null;
  durationMs: number;
  outputTail: string;
  logPath: string | null;
  changedFiles: string[];
  outOfScopeFiles: string[];
  /** Repair attempts only: changed files that belong to other tasks. A person should look at these. */
  outsideOwnershipFiles?: string[];
  criteria: CriterionReview[];
  /** Commit that was verified (developer pull requests) or null when verified from the working tree. */
  verifiedSha: string | null;
  at: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  turns: number | null;
  costUsd: number | null;
  /** `reported`: the tool printed the cost. `estimated`: computed from the price file. */
  costSource: 'reported' | 'estimated' | null;
}

export interface PullRequestRef {
  number: number;
  url: string;
  state: 'open' | 'closed';
  merged: boolean;
  headSha: string | null;
  mergeCommitSha: string | null;
  mergedAt: string | null;
}

export interface TaskFailure {
  kind: FailureKind;
  message: string;
  at: string;
}

export interface TaskLogs {
  dir: string;
  stdout: string;
  stderr: string;
  events: string;
  verification: string;
}

export interface AttemptSummary {
  attempt: number;
  assignee: Assignee | null;
  tool: string | null;
  model: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  outcome: StoredStatus;
  failure: TaskFailure | null;
}

export interface TaskRecord {
  taskId: string;
  status: StoredStatus;
  assignee: Assignee | null;
  attempt: number;
  tool: string | null;
  model: string | null;
  billingMode: BillingMode | 'none' | null;
  branch: string | null;
  worktree: string | null;
  port: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  exit: { code: number | null; signal: string | null; timedOut: boolean; cancelled: boolean } | null;
  usage: Usage | null;
  verification: VerificationResult | null;
  summary: string | null;
  agentReport: string | null;
  commit: string | null;
  pr: PullRequestRef | null;
  failure: TaskFailure | null;
  reviewNote: string | null;
  /** True when this attempt was an explicit "fix it" run that may change files of earlier tasks. */
  repair?: boolean;
  /** Set when a human has to look at something (interrupted run, unverifiable merge, ...). */
  needsAttention: string | null;
  logs: TaskLogs | null;
  owner: { pid: number } | null;
  agentPid: number | null;
  history: AttemptSummary[];
}

export interface SprintState {
  status: 'not_started' | 'active' | 'done';
  startedAt: string | null;
  completedAt: string | null;
}

export interface ExecutionState {
  schemaVersion: 1;
  projectId: string;
  approved: boolean;
  approvedAt: string | null;
  /** Hash of the approved task plan + sprint plan; execution refuses to run a plan that changed. */
  planHash: string | null;
  sprints: Record<string, SprintState>;
  tasks: Record<string, TaskRecord>;
  updatedAt: string;
}

export type BlockReasonCode =
  | 'PLAN_NOT_APPROVED'
  | 'SPRINT_NOT_STARTED'
  | 'DEPENDENCY_NOT_MERGED'
  | 'FILE_OVERLAP'
  | 'OWNERSHIP_UNKNOWN'
  | 'CAPACITY'
  | 'RETRY_LIMIT';

export interface BlockReason {
  code: BlockReasonCode;
  message: string;
  taskId?: string;
}

export interface TaskView {
  taskId: string;
  status: TaskStatus;
  blockReasons: BlockReason[];
  canStart: boolean;
  canRetry: boolean;
}

export interface GraphNode {
  id: string;
  title: string;
  status: TaskStatus;
  wave: number;
  order: number;
  blockReasons: BlockReason[];
  canStart: boolean;
  canRetry: boolean;
  assignee: Assignee | null;
  attempt: number;
  tool: string | null;
  model: string | null;
  branch: string | null;
  prUrl: string | null;
  prNumber: number | null;
  failure: TaskFailure | null;
  needsAttention: string | null;
  /** Dependencies that live in another sprint, with their current status. */
  externalDependencies: { id: string; status: TaskStatus }[];
}

export interface GraphEdge {
  from: string;
  to: string;
}

export interface SprintProgress {
  total: number;
  merged: number;
  awaitingReview: number;
  running: number;
  assignedToDeveloper: number;
  failed: number;
  ready: number;
  blocked: number;
}

export interface SprintGraph {
  sprintId: string;
  goal: string;
  sprintStatus: SprintState['status'];
  nodes: GraphNode[];
  edges: GraphEdge[];
  progress: SprintProgress;
}

export type Stage =
  | 'set_up'
  | 'requirements_confirmed'
  | 'decomposed'
  | 'planned'
  | 'approved'
  | 'sprint_running'
  | 'done';

export interface ProjectConfig {
  schemaVersion: 1;
  id: string;
  name: string;
  repo: {
    owner: string;
    name: string;
    url: string;
    cloneUrl: string;
    visibility: 'private' | 'public';
    /** `github`: a real GitHub repository. `practice`: local stand-in used by practice mode and tests. */
    host: 'github' | 'practice';
  };
  baseBranch: string;
  repoPath: string;
  worktreesPath: string;
  /** Overrides the verification command from the task plan when set. */
  verificationCommand: string | null;
  /** Overrides how the finished project is started ("Open the project"). */
  startCommand?: string | null;
  /** Files every task may touch in addition to its declared ownership (lock files). */
  alwaysAllowedFiles: string[];
  /** True when the repository already contained code when it was connected. */
  hadExistingCode: boolean;
  stage: Stage;
  createdAt: string;
}
