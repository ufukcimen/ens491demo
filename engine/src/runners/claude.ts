/**
 * Claude Code adapter.
 *
 * Flags follow the official CLI reference (https://code.claude.com/docs/en/cli-reference,
 * /headless, /permissions) as read on the date in config/tools.json. Everything
 * version-dependent (permission mode, tool allow/deny lists, extra flags) lives
 * in config/tools.json so it can be adjusted without touching this file.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PlatformConfig } from '../config.ts';
import type { Usage } from '../types.ts';
import { exec, resolveExecutable } from '../util/exec.ts';
import { removeScratch } from '../util/fs.ts';
import { isWindows } from '../util/windows.ts';
import { superviseTaskRun, truncate } from './supervise.ts';
import type { CodingRunner, Invocation, TaskRunRequest, TaskRunResult, TextRunRequest, TextRunResult } from './types.ts';

/**
 * On Windows Claude Code can run commands in Git Bash or in PowerShell. The
 * permission lists in config/tools.json (what the agent may and may not run)
 * are written for the Bash tool, so the agent gets exactly that one: Git Bash
 * from the Git installation the platform itself uses, and PowerShell off.
 */
export function gitBashEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const bash = isWindows ? findGitBash(env) : null;
  return bash ? { CLAUDE_CODE_GIT_BASH_PATH: bash, CLAUDE_CODE_USE_POWERSHELL_TOOL: '0' } : {};
}

export function findGitBash(env: NodeJS.ProcessEnv): string | null {
  const git = resolveExecutable('git', env);
  if (!git) return null;
  // git.exe lies in <Git>\cmd, <Git>\bin or <Git>\mingw64\bin.
  for (const up of ['..', '../..']) {
    const bash = path.resolve(path.dirname(git), up, 'bin', 'bash.exe');
    if (fs.existsSync(bash)) return bash;
  }
  return null;
}

interface ClaudeCodingConfig {
  /** The flag that limits agent turns, or null when the installed version has none. */
  maxTurnsFlag?: string | null;
  permissionMode: string;
  allowedTools: string[];
  disallowedTools: string[];
  extraArgs: string[];
  sandboxSettings: Record<string, unknown> | null;
}

interface ClaudeUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

function toUsage(u: ClaudeUsage | undefined, costUsd: number | null, turns: number | null): Usage | null {
  if (!u) return null;
  const cached = u.cache_read_input_tokens ?? 0;
  return {
    inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + cached,
    cachedInputTokens: cached,
    outputTokens: u.output_tokens ?? 0,
    turns,
    costUsd,
    costSource: costUsd === null ? null : 'reported',
  };
}

const useModel = (model: string | null) => (model && model !== 'default' ? ['--model', model] : []);

export class ClaudeRunner implements CodingRunner {
  readonly id = 'claude';
  readonly displayName = 'Claude Code';
  readonly tool = 'claude' as const;

  constructor(
    private readonly config: PlatformConfig,
    private readonly executable: string,
  ) {}

  private get coding(): ClaudeCodingConfig {
    return this.config.tools.tools.claude.coding as unknown as ClaudeCodingConfig;
  }

  /** The exact command for a coding run. The prompt travels on stdin, never in a shell string. */
  buildTaskInvocation(request: Pick<TaskRunRequest, 'prompt' | 'cwd' | 'model' | 'maxTurns' | 'budgetUsd' | 'allowedCommands'>): Invocation {
    const c = this.coding;
    const planCommands = request.allowedCommands.flatMap((cmd) => [`Bash(${cmd})`, `Bash(${cmd} *)`]);
    const args = [
      '--print',
      '--output-format',
      'stream-json',
      '--verbose',
      ...useModel(request.model),
      ...(request.maxTurns && c.maxTurnsFlag ? [c.maxTurnsFlag, String(request.maxTurns)] : []),
      ...(request.budgetUsd ? ['--max-budget-usd', String(request.budgetUsd)] : []),
      '--permission-mode',
      c.permissionMode,
      '--allowedTools',
      ...new Set([...c.allowedTools, ...planCommands]),
      '--disallowedTools',
      ...c.disallowedTools,
      ...(c.sandboxSettings ? ['--settings', JSON.stringify(c.sandboxSettings)] : []),
      ...c.extraArgs,
    ];
    return { command: this.executable, args, stdin: request.prompt, cwd: request.cwd };
  }

  /** The exact command for a planning call: print mode, JSON result, every tool disabled. */
  buildTextInvocation(request: Pick<TextRunRequest, 'system' | 'input' | 'model'>, cwd: string): Invocation {
    const planning = this.config.tools.tools.claude.planning as { extraArgs: string[] };
    const args = ['--print', '--output-format', 'json', ...useModel(request.model), '--system-prompt', request.system, ...planning.extraArgs];
    return { command: this.executable, args, stdin: request.input, cwd };
  }

  async runTask(request: TaskRunRequest): Promise<TaskRunResult> {
    const invocation = this.buildTaskInvocation(request);
    let finalMessage: string | null = null;
    let errorMessage: string | null = null;
    let limitHit: TaskRunResult['limitHit'] = null;
    let toolReportedFailure = false;
    let resultUsage: Usage | null = null;
    const perMessage = new Map<string, ClaudeUsage>();
    const runningTotal = () => {
      let input = 0;
      let output = 0;
      let cached = 0;
      for (const u of perMessage.values()) {
        cached += u.cache_read_input_tokens ?? 0;
        input += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
        output += u.output_tokens ?? 0;
      }
      return { input, output, cached };
    };

    const env = { ...request.env, ...gitBashEnv(request.env) };
    const { result, stoppedByAdapter } = await superviseTaskRun(invocation, { ...request, env }, {
      onLine: (line, stop) => {
        const ev = JSON.parse(line) as Record<string, any>;
        if (ev.type === 'assistant' && ev.message) {
          if (ev.message.id && ev.message.usage) perMessage.set(ev.message.id, ev.message.usage as ClaudeUsage);
          // Backstop for versions without a turn-limit flag: one model message is one turn.
          if (request.maxTurns && perMessage.size > request.maxTurns && !limitHit) {
            limitHit = 'turns';
            stop();
          }
          if (request.tokenBudget) {
            const t = runningTotal();
            if (t.input + t.output > request.tokenBudget) {
              limitHit = 'tokens';
              stop();
            }
          }
          const parts: string[] = [];
          for (const block of (ev.message.content ?? []) as Record<string, any>[]) {
            if (block.type === 'text' && block.text) parts.push(`[assistant] ${truncate(block.text, 600)}`);
            if (block.type === 'tool_use') parts.push(`[tool] ${block.name}: ${truncate(JSON.stringify(block.input ?? {}), 300)}`);
          }
          return parts.join('\n') || null;
        }
        if (ev.type === 'result') {
          if (typeof ev.result === 'string') finalMessage = ev.result;
          if (ev.subtype === 'error_max_turns') limitHit = 'turns';
          else if (ev.subtype === 'error_max_budget_usd') limitHit = 'budget';
          if (ev.is_error || (ev.subtype && ev.subtype !== 'success')) {
            // Some failures (an expired login, for instance) arrive as subtype "success" with is_error set and the reason as the result text.
            toolReportedFailure = true;
            errorMessage =
              Array.isArray(ev.errors) && ev.errors.length
                ? ev.errors.join('; ')
                : ev.is_error && typeof ev.result === 'string' && ev.result.trim()
                  ? truncate(ev.result, 500)
                  : `Claude Code reported: ${ev.subtype ?? 'error'}`;
          }
          resultUsage = toUsage(ev.usage as ClaudeUsage, typeof ev.total_cost_usd === 'number' ? ev.total_cost_usd : null, typeof ev.num_turns === 'number' ? ev.num_turns : null);
          return `[result] ${ev.subtype ?? ''} turns=${ev.num_turns ?? '?'} cost=${ev.total_cost_usd ?? '?'}`;
        }
        if (ev.type === 'system' && ev.subtype === 'init') return `[system] model=${ev.model ?? '?'} permissionMode=${ev.permissionMode ?? '?'} auth=${ev.apiKeySource ?? '?'}`;
        if (ev.type === 'system' && ev.subtype === 'api_retry') return `[system] API retry ${ev.attempt}/${ev.max_retries}`;
        return null;
      },
    });

    let usage: Usage | null = resultUsage;
    if (!usage && perMessage.size) {
      const t = runningTotal();
      usage = { inputTokens: t.input, cachedInputTokens: t.cached, outputTokens: t.output, turns: perMessage.size, costUsd: null, costSource: null };
    }
    return {
      exitCode: result.code,
      signal: result.signal,
      timedOut: result.timedOut,
      cancelled: result.cancelled && !stoppedByAdapter && !result.timedOut,
      limitHit,
      spawnError: result.spawnError,
      usage,
      toolReportedFailure,
      finalMessage,
      errorMessage: errorMessage ?? (result.spawnError ? `Could not start Claude Code: ${result.spawnError}` : null),
    };
  }

  async runText(request: TextRunRequest): Promise<TextRunResult> {
    // An empty folder: nothing to read, no project instructions, no project settings.
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aidp-plan-'));
    try {
      const inv = this.buildTextInvocation(request, cwd);
      const r = await exec(inv.command, inv.args, { cwd, env: request.env, input: inv.stdin, timeoutMs: request.timeoutMs, signal: request.signal, maxBuffer: 8_000_000 });
      if (r.spawnError) return { ok: false, text: '', usage: null, error: `Could not start Claude Code: ${r.spawnError}` };
      if (r.timedOut) return { ok: false, text: '', usage: null, error: 'Claude Code did not answer within the planning time limit.' };
      if (r.cancelled) return { ok: false, text: '', usage: null, error: 'The planning call was cancelled.' };
      let parsed: Record<string, any> | null = null;
      try {
        const data = JSON.parse(r.stdout) as unknown;
        parsed = (Array.isArray(data) ? data.find((e: any) => e?.type === 'result') : data) as Record<string, any> | null;
      } catch {
        /* handled below */
      }
      if (!parsed || parsed.type !== 'result') {
        const hint = request.redact((r.stderr || r.stdout).trim().split('\n').slice(-3).join(' '));
        return { ok: false, text: '', usage: null, error: `Claude Code exited with code ${r.code} without a result. ${truncate(hint, 300)}` };
      }
      const usage = toUsage(parsed.usage as ClaudeUsage, typeof parsed.total_cost_usd === 'number' ? parsed.total_cost_usd : null, parsed.num_turns ?? null);
      if (parsed.is_error || parsed.subtype !== 'success' || typeof parsed.result !== 'string') {
        const why = Array.isArray(parsed.errors) && parsed.errors.length ? parsed.errors.join('; ') : typeof parsed.result === 'string' ? parsed.result : String(parsed.subtype);
        return { ok: false, text: '', usage, error: `Claude Code reported an error: ${truncate(request.redact(why), 300)}` };
      }
      return { ok: true, text: parsed.result, usage, error: null };
    } finally {
      removeScratch(cwd);
    }
  }
}
