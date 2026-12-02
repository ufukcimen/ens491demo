/**
 * Codex CLI adapter.
 *
 * Flags follow the official documentation and the openai/codex source
 * (`codex exec`, JSONL events) as read on the date in config/tools.json.
 * `codex exec` never prompts for approval; the sandbox mode is the boundary.
 * Sandbox mode, config overrides and extra flags live in config/tools.json.
 *
 * Codex has no turn or cost limit flag, so limits are enforced here:
 * - turns: tool steps (commands, file changes, tool calls) are counted from the event stream;
 * - tokens/cost: Codex reports usage when a turn completes, so these are checked after the fact.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { costOfUsage, priceFor } from '../billing.ts';
import type { PlatformConfig } from '../config.ts';
import type { Usage } from '../types.ts';
import { exec } from '../util/exec.ts';
import { superviseTaskRun, truncate } from './supervise.ts';
import type { CodingRunner, Invocation, TaskRunRequest, TaskRunResult, TextRunRequest, TextRunResult } from './types.ts';

interface CodexModeConfig {
  sandbox: string;
  configOverrides: string[];
  extraArgs: string[];
}

const useModel = (model: string | null) => (model && model !== 'default' ? ['--model', model] : []);
const STEP_ITEMS = new Set(['command_execution', 'file_change', 'mcp_tool_call']);

export class CodexRunner implements CodingRunner {
  readonly id = 'codex';
  readonly displayName = 'Codex CLI';
  readonly tool = 'codex' as const;

  constructor(
    private readonly config: PlatformConfig,
    private readonly executable: string,
  ) {}

  /** The exact command for a coding run. The prompt travels on stdin ("-"), never in a shell string. */
  buildTaskInvocation(request: Pick<TaskRunRequest, 'prompt' | 'cwd' | 'model'>): Invocation {
    const c = this.config.tools.tools.codex.coding as unknown as CodexModeConfig;
    const args = [
      'exec',
      '--json',
      '--sandbox',
      c.sandbox,
      '--cd',
      request.cwd,
      ...useModel(request.model),
      ...c.configOverrides.flatMap((o) => ['--config', o]),
      ...c.extraArgs,
      '-',
    ];
    return { command: this.executable, args, stdin: request.prompt, cwd: request.cwd };
  }

  /** The exact command for a planning call: read-only sandbox, shell and web search switched off. */
  buildTextInvocation(request: Pick<TextRunRequest, 'system' | 'input' | 'model'>, cwd: string, outputFile: string): Invocation {
    const p = this.config.tools.tools.codex.planning as unknown as CodexModeConfig;
    const args = [
      'exec',
      '--sandbox',
      p.sandbox,
      ...p.extraArgs,
      ...useModel(request.model),
      ...p.configOverrides.flatMap((o) => ['--config', o]),
      '--output-last-message',
      outputFile,
      '-',
    ];
    // Codex has no system-prompt flag: instructions and input share stdin, clearly separated.
    return { command: this.executable, args, stdin: `${request.system}\n\n${request.input}`, cwd };
  }

  private usage(model: string | null, input: number, cached: number, output: number, turns: number | null): Usage {
    const priced = priceFor(this.config, 'codex', model);
    const base = { inputTokens: input, cachedInputTokens: cached, outputTokens: output };
    return { ...base, turns, costUsd: priced ? Math.round(costOfUsage(priced.price, base) * 10000) / 10000 : null, costSource: priced ? 'estimated' : null };
  }

  async runTask(request: TaskRunRequest): Promise<TaskRunResult> {
    const invocation = this.buildTaskInvocation(request);
    let finalMessage: string | null = null;
    let errorMessage: string | null = null;
    let limitHit: TaskRunResult['limitHit'] = null;
    let input = 0;
    let cached = 0;
    let output = 0;
    let steps = 0;
    let sawUsage = false;

    const { result, stoppedByAdapter } = await superviseTaskRun(invocation, request, {
      onLine: (line, stop) => {
        const ev = JSON.parse(line) as Record<string, any>;
        switch (ev.type) {
          case 'thread.started':
            return `[system] session ${ev.thread_id ?? ''}`;
          case 'turn.completed':
            if (ev.usage) {
              sawUsage = true;
              input += ev.usage.input_tokens ?? 0;
              cached += ev.usage.cached_input_tokens ?? 0;
              output += ev.usage.output_tokens ?? 0;
            }
            return `[result] turn completed (input ${input}, output ${output} tokens)`;
          case 'turn.failed':
            errorMessage = ev.error?.message ?? 'Codex reported a failed turn.';
            return `[error] ${truncate(String(errorMessage))}`;
          case 'error':
            errorMessage = ev.message ?? 'Codex reported an error.';
            return `[error] ${truncate(String(errorMessage))}`;
          case 'item.completed': {
            const item = (ev.item ?? {}) as Record<string, any>;
            if (STEP_ITEMS.has(item.type)) {
              steps++;
              if (request.maxTurns && steps > request.maxTurns && !limitHit) {
                limitHit = 'turns';
                stop();
              }
            }
            if (item.type === 'agent_message') {
              finalMessage = item.text ?? finalMessage;
              return `[assistant] ${truncate(String(item.text ?? ''), 600)}`;
            }
            if (item.type === 'command_execution') return `[tool] command (${item.status ?? '?'}, exit ${item.exit_code ?? '?'}): ${truncate(String(item.command ?? ''), 300)}`;
            if (item.type === 'file_change') {
              const changes = ((item.changes ?? []) as { path: string; kind: string }[]).map((c) => `${c.kind} ${c.path}`).join(', ');
              return `[tool] file change: ${truncate(changes, 300)}`;
            }
            if (item.type === 'error') return `[error] ${truncate(String(item.message ?? ''))}`;
            return null;
          }
          default:
            return null;
        }
      },
    });

    const usage = sawUsage ? this.usage(request.model, input, cached, output, steps) : null;
    if (!limitHit && usage) {
      if (request.tokenBudget && usage.inputTokens + usage.outputTokens > request.tokenBudget) limitHit = 'tokens';
      else if (request.budgetUsd && usage.costUsd !== null && usage.costUsd > request.budgetUsd) limitHit = 'budget';
    }
    return {
      exitCode: result.code,
      signal: result.signal,
      timedOut: result.timedOut,
      cancelled: result.cancelled && !stoppedByAdapter && !result.timedOut,
      limitHit,
      spawnError: result.spawnError,
      usage,
      finalMessage,
      errorMessage: errorMessage ?? (result.spawnError ? `Could not start Codex CLI: ${result.spawnError}` : null),
    };
  }

  async runText(request: TextRunRequest): Promise<TextRunResult> {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aidp-plan-'));
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidp-plan-out-'));
    const outputFile = path.join(outDir, 'answer.txt');
    try {
      const inv = this.buildTextInvocation(request, cwd, outputFile);
      const r = await exec(inv.command, inv.args, { cwd, env: request.env, input: inv.stdin, timeoutMs: request.timeoutMs, signal: request.signal, maxBuffer: 8_000_000 });
      if (r.spawnError) return { ok: false, text: '', usage: null, error: `Could not start Codex CLI: ${r.spawnError}` };
      if (r.timedOut) return { ok: false, text: '', usage: null, error: 'Codex CLI did not answer within the planning time limit.' };
      if (r.cancelled) return { ok: false, text: '', usage: null, error: 'The planning call was cancelled.' };
      const text = fs.existsSync(outputFile) ? fs.readFileSync(outputFile, 'utf8') : '';
      if (r.code !== 0 || !text.trim()) {
        const hint = request.redact((r.stderr || r.stdout).trim().split('\n').slice(-3).join(' '));
        return { ok: false, text: '', usage: null, error: `Codex CLI exited with code ${r.code} without an answer. ${truncate(hint, 300)}` };
      }
      return { ok: true, text, usage: null, error: null };
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }
}
