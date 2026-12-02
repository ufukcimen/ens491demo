/**
 * Planning models behind one small interface: send a system prompt and an
 * input, get text back.
 *
 * - `ToolTextProvider`: the selected coding tool in non-interactive mode with
 *   every tool disabled (default; a subscription login is enough).
 * - `AnthropicProvider` / `OpenAIProvider`: the provider API (API billing mode).
 * - `ScriptedProvider`: a fake for tests.
 * - `ExampleProvider`: practice mode; answers from the built-in example plan.
 */
import fs from 'node:fs';
import path from 'node:path';
import { childEnvFor } from '../billing.ts';
import { findModel, PLATFORM_ROOT, type PlatformConfig } from '../config.ts';
import { UserError } from '../errors.ts';
import type { CodingRunner } from '../runners/index.ts';
import type { SecretStore } from '../secrets.ts';
import { storedSecretValues } from '../secrets.ts';
import type { Settings } from '../settings.ts';
import type { ToolId, Usage } from '../types.ts';
import { createRedactor, redactTokens } from '../util/redact.ts';

export type PlanningPurpose = 'requirements' | 'decomposition' | 'sprintPlanning' | 'summary';

export interface TextRequest {
  system: string;
  input: string;
  /** Model id from settings (config/models.json). */
  model: string | null;
  purpose: PlanningPurpose;
  signal?: AbortSignal;
}

export interface TextResponse {
  text: string;
  usage: Usage | null;
}

export interface TextProvider {
  readonly name: string;
  complete(request: TextRequest): Promise<TextResponse>;
}

export class ProviderError extends UserError {
  constructor(message: string) {
    super('PROVIDER_ERROR', message);
    this.name = 'ProviderError';
  }
}

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  text(): Promise<string>;
}>;

// ------------------------------------------------------------ coding tool

export class ToolTextProvider implements TextProvider {
  readonly name: string;
  constructor(
    private readonly runner: CodingRunner,
    private readonly tool: ToolId,
    private readonly ctx: { settings: Settings; config: PlatformConfig; secrets: SecretStore; env: NodeJS.ProcessEnv },
  ) {
    this.name = `${runner.displayName} (${ctx.settings.billing[tool]})`;
  }
  async complete(request: TextRequest): Promise<TextResponse> {
    const { env, apiKey } = await childEnvFor(this.tool, this.ctx);
    const redact = createRedactor([...(await storedSecretValues(this.ctx.secrets)), apiKey]);
    const result = await this.runner.runText({
      system: request.system,
      input: request.input,
      model: request.model,
      env,
      timeoutMs: Math.round(this.ctx.settings.planningTimeoutMinutes * 60_000),
      signal: request.signal,
      redact,
    });
    if (!result.ok) throw new ProviderError(`The planning model could not be reached through ${this.runner.displayName}: ${result.error ?? 'unknown error'}`);
    return { text: result.text, usage: result.usage };
  }
}

// ------------------------------------------------------------ provider APIs

async function httpJson(fetchImpl: FetchLike, url: string, init: Parameters<FetchLike>[1], who: string): Promise<{ status: number; data: any }> {
  let res;
  try {
    res = await fetchImpl(url, init);
  } catch (e) {
    throw new ProviderError(`${who} could not be reached: ${redactTokens(e instanceof Error ? e.message : String(e))}`);
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: { message: text.slice(0, 300) } };
  }
  return { status: res.status, data };
}

function apiFailure(who: string, status: number, data: any): ProviderError {
  const detail = redactTokens(String(data?.error?.message ?? data?.message ?? `HTTP ${status}`)).slice(0, 300);
  if (status === 401 || status === 403) return new ProviderError(`${who} rejected the API key (${detail}). Check the key in Settings.`);
  if (status === 429) return new ProviderError(`${who} refused the request because of a rate, credit or spending limit (${detail}).`);
  return new ProviderError(`${who} returned an error (HTTP ${status}): ${detail}`);
}

export class AnthropicProvider implements TextProvider {
  readonly name = 'Anthropic API';
  constructor(
    private readonly config: PlatformConfig,
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {}
  private headers() {
    const p = this.config.tools.providers.anthropic;
    return { 'x-api-key': this.apiKey, 'anthropic-version': p.version, 'content-type': 'application/json' };
  }
  async complete(request: TextRequest): Promise<TextResponse> {
    const p = this.config.tools.providers.anthropic;
    const model = findModel(this.config, 'claude', request.model ?? 'default')?.apiId ?? request.model;
    if (!model) throw new ProviderError('No model is configured for this planning step.');
    const { status, data } = await httpJson(
      this.fetchImpl,
      `${p.baseUrl}${p.messagesPath}`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ model, max_tokens: p.maxOutputTokens, system: request.system, messages: [{ role: 'user', content: request.input }] }),
        signal: request.signal,
      },
      this.name,
    );
    if (status !== 200) throw apiFailure(this.name, status, data);
    const text = ((data?.content ?? []) as { type: string; text?: string }[])
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('');
    if (data?.stop_reason === 'max_tokens') throw new ProviderError('The planning model ran out of output space before finishing its answer. Try again or use a smaller input.');
    if (!text) throw new ProviderError(`The planning model returned no text (stop reason: ${String(data?.stop_reason)}).`);
    const u = data.usage ?? {};
    const cached = u.cache_read_input_tokens ?? 0;
    return {
      text,
      usage: { inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + cached, cachedInputTokens: cached, outputTokens: u.output_tokens ?? 0, turns: 1, costUsd: null, costSource: null },
    };
  }
  async testConnection(): Promise<{ ok: boolean; message: string }> {
    const p = this.config.tools.providers.anthropic;
    try {
      const { status, data } = await httpJson(this.fetchImpl, `${p.baseUrl}${p.modelsPath}`, { method: 'GET', headers: this.headers() }, this.name);
      if (status === 200) return { ok: true, message: 'The key works.' };
      return { ok: false, message: apiFailure(this.name, status, data).message };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }
}

export class OpenAIProvider implements TextProvider {
  readonly name = 'OpenAI API';
  constructor(
    private readonly config: PlatformConfig,
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {}
  private headers() {
    return { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' };
  }
  async complete(request: TextRequest): Promise<TextResponse> {
    const p = this.config.tools.providers.openai;
    const model = findModel(this.config, 'codex', request.model ?? 'default')?.apiId ?? request.model;
    if (!model) throw new ProviderError('No model is configured for this planning step.');
    const { status, data } = await httpJson(
      this.fetchImpl,
      `${p.baseUrl}${p.responsesPath}`,
      { method: 'POST', headers: this.headers(), body: JSON.stringify({ model, instructions: request.system, input: request.input }), signal: request.signal },
      this.name,
    );
    if (status !== 200) throw apiFailure(this.name, status, data);
    if (data?.status && data.status !== 'completed') throw new ProviderError(`The planning model did not complete its answer (status: ${String(data.status)}).`);
    // Do not assume output[0]: collect every output_text part of every message item.
    const text = ((data?.output ?? []) as { type: string; content?: { type: string; text?: string }[] }[])
      .filter((item) => item.type === 'message')
      .flatMap((item) => item.content ?? [])
      .filter((part) => part.type === 'output_text')
      .map((part) => part.text ?? '')
      .join('');
    if (!text) throw new ProviderError('The planning model returned no text.');
    const u = data.usage ?? {};
    return {
      text,
      usage: { inputTokens: u.input_tokens ?? 0, cachedInputTokens: u.input_tokens_details?.cached_tokens ?? 0, outputTokens: u.output_tokens ?? 0, turns: 1, costUsd: null, costSource: null },
    };
  }
  async testConnection(): Promise<{ ok: boolean; message: string }> {
    const p = this.config.tools.providers.openai;
    try {
      const { status, data } = await httpJson(this.fetchImpl, `${p.baseUrl}${p.modelsPath}`, { method: 'GET', headers: this.headers() }, this.name);
      if (status === 200) return { ok: true, message: 'The key works.' };
      return { ok: false, message: apiFailure(this.name, status, data).message };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }
}

export function apiProviderFor(config: PlatformConfig, tool: ToolId, apiKey: string, fetchImpl?: FetchLike): AnthropicProvider | OpenAIProvider {
  return (config.tools.tools[tool].provider ?? 'anthropic') === 'anthropic' ? new AnthropicProvider(config, apiKey, fetchImpl) : new OpenAIProvider(config, apiKey, fetchImpl);
}

// ------------------------------------------------------------------- fakes

/** Test fake: answers in order from a script, or from a function. Records every request. */
export class ScriptedProvider implements TextProvider {
  readonly name = 'scripted (test)';
  readonly requests: TextRequest[] = [];
  private index = 0;
  constructor(private readonly script: (string | Error)[] | ((request: TextRequest, callNumber: number) => string | Error)) {}
  async complete(request: TextRequest): Promise<TextResponse> {
    this.requests.push(request);
    const next = typeof this.script === 'function' ? this.script(request, this.index) : this.script[Math.min(this.index, this.script.length - 1)];
    this.index++;
    if (next === undefined) throw new ProviderError('The scripted provider has no answer left.');
    if (next instanceof Error) throw next;
    return { text: next, usage: null };
  }
}

/**
 * Practice mode: no AI is called. Whatever the user types, the planning steps
 * return the built-in example project (Mini Kanban). The UI says so clearly.
 */
export class ExampleProvider implements TextProvider {
  readonly name = 'built-in example plan (practice mode, no AI)';
  constructor(private readonly dir: string = path.join(PLATFORM_ROOT, 'examples', 'mini-kanban')) {}
  async complete(request: TextRequest): Promise<TextResponse> {
    const round = this.changeRound(request);
    if (round) return { text: JSON.stringify(round), usage: null };
    const file = { requirements: 'requirements.json', decomposition: 'task-plan.json', sprintPlanning: 'sprint-plan.json', summary: null }[request.purpose];
    if (!file) throw new ProviderError('Practice mode does not write AI summaries.');
    return { text: fs.readFileSync(path.join(this.dir, file), 'utf8'), usage: null };
  }

  /** A stand-in answer for a change round (practice mode): one requirement, one task that touches the README, one sprint. */
  private changeRound(request: TextRequest): unknown {
    const match = /<input>\n([\s\S]*?)\n<\/input>/.exec(request.input);
    if (!match) return null;
    let payload: any;
    try {
      payload = JSON.parse(match[1]!);
    } catch {
      return null;
    }
    if (request.purpose === 'requirements' && payload.existingRequirements) {
      return {
        schemaVersion: 1,
        projectSummary: 'Practice change round: a stand-in for the change you asked for.',
        requirements: [{ id: payload.nextRequirementId, text: `Requested change (practice mode): ${String(payload.userText).replace(/\s+/g, ' ').slice(0, 200)}`, priority: 'should' }],
        assumptions: ['Practice mode does not call an AI, so this requirement only repeats your text.'],
        preferredStack: null,
      };
    }
    if (request.purpose === 'decomposition' && payload.existingPlan) {
      return {
        schemaVersion: 1,
        verificationCommand: payload.existingPlan.verificationCommand,
        setupCommand: payload.existingPlan.setupCommand,
        ...(payload.existingPlan.startCommand ? { startCommand: payload.existingPlan.startCommand } : {}),
        tasks: [
          {
            id: payload.nextTaskId,
            title: 'Apply the requested change (simulated)',
            description: 'Practice mode: the simulated agent adds a line to the README instead of implementing the change.',
            requirementIds: (payload.requirements?.requirements ?? []).map((r: { id: string }) => r.id),
            acceptanceCriteria: [{ text: 'The README mentions the requested change.', verifiedBy: 'human' }],
            dependencies: [],
            filesToCreate: [],
            filesToModify: ['README.md'],
          },
        ],
      };
    }
    if (request.purpose === 'sprintPlanning' && payload.existingSprintIds) {
      const ids = (payload.taskPlan?.tasks ?? []).map((t: { id: string }) => t.id);
      return { schemaVersion: 1, sprints: [{ id: payload.nextSprintId, goal: 'The requested change is applied (practice mode).', taskIds: ids, waves: [ids] }] };
    }
    return null;
  }
}
