/**
 * The one interface every coding agent is driven through. The scheduler and
 * the rest of the engine only know this interface and a runner id; which tool
 * sits behind it is decided in `runners/index.ts`.
 */
import type { ToolId, Usage } from '../types.ts';
import type { Redactor } from '../util/redact.ts';

export interface TaskRunRequest {
  taskId: string;
  /** Plain facts about the task. Real tools get them through the prompt; the simulated agent uses them directly. */
  task: { title: string; filesToCreate: string[]; filesToModify: string[] };
  prompt: string;
  /** The task's worktree. The agent runs here and nowhere else. */
  cwd: string;
  /** Model id from settings; null or "default" lets the tool choose. */
  model: string | null;
  /** The complete child environment, already stripped of credentials the agent must not see. */
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxTurns: number | null;
  budgetUsd: number | null;
  tokenBudget: number | null;
  /** Commands from the plan (setup, verification) the agent must be allowed to run. */
  allowedCommands: string[];
  logs: { stdout: string; stderr: string; events: string };
  signal: AbortSignal;
  redact: Redactor;
  onSpawn?: (pid: number) => void;
  /** Runner-specific options (the simulated agent's behaviour in tests and demos). */
  options?: Record<string, unknown>;
}

export interface TaskRunResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  cancelled: boolean;
  /** A turn, cost or token limit stopped the run. This is a failure, never a success. */
  limitHit: 'turns' | 'budget' | 'tokens' | null;
  spawnError: string | null;
  usage: Usage | null;
  /** The agent's own closing report. Information for the reviewer only; never decides success. */
  finalMessage: string | null;
  errorMessage: string | null;
  /** The tool itself said the run failed (for example an expired login), whatever its exit code was. */
  toolReportedFailure?: boolean;
}

export interface TextRunRequest {
  system: string;
  input: string;
  model: string | null;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
  redact: Redactor;
}

export interface TextRunResult {
  ok: boolean;
  text: string;
  usage: Usage | null;
  error: string | null;
}

export interface Invocation {
  command: string;
  args: string[];
  stdin: string;
  cwd: string;
}

export interface CodingRunner {
  readonly id: string;
  readonly displayName: string;
  /** The external tool this runner drives (for detection and billing), or null for the simulated agent. */
  readonly tool: ToolId | null;
  runTask(request: TaskRunRequest): Promise<TaskRunResult>;
  /** A single non-interactive text answer with every tool disabled (used for planning and summaries). */
  runText(request: TextRunRequest): Promise<TextRunResult>;
}
