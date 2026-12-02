/**
 * Plain-language change summary for the review screen and the pull request.
 * It is information for the reviewer only: nothing in the engine reads it to
 * make a decision, and a failure to produce it never fails a task.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PLATFORM_ROOT } from './config.ts';
import type { Task } from './types.ts';
import type { Redactor } from './util/redact.ts';

export interface SummaryWriter {
  /** Returns plain text, or throws / returns null when no summary could be produced. */
  (input: { system: string; payload: string }): Promise<string | null>;
}

export interface SummaryInput {
  task: Task;
  changedFiles: string[];
  diff: string;
  /** True when the work came from the simulated agent. */
  simulated: boolean;
  writer: SummaryWriter | null;
  redact: Redactor;
}

export function factualSummary(task: Task, changedFiles: string[], simulated: boolean): string {
  const created = changedFiles.filter((f) => task.filesToCreate.includes(f));
  const others = changedFiles.filter((f) => !created.includes(f));
  const lines = [
    `This change is for task ${task.id}, "${task.title}". It touches ${changedFiles.length} file${changedFiles.length === 1 ? '' : 's'}.`,
  ];
  if (created.length) lines.push(`- New: ${created.slice(0, 8).join(', ')}${created.length > 8 ? `, and ${created.length - 8} more` : ''}`);
  if (others.length) lines.push(`- Changed: ${others.slice(0, 8).join(', ')}${others.length > 8 ? `, and ${others.length - 8} more` : ''}`);
  lines.push(
    simulated
      ? 'This run used the simulated agent: the files contain placeholders, not a real implementation.'
      : 'This summary lists facts only; no AI-written description is available for this change.',
  );
  return lines.join('\n');
}

export async function buildChangeSummary(input: SummaryInput): Promise<{ text: string; source: 'ai' | 'factual' }> {
  const fallback = { text: factualSummary(input.task, input.changedFiles, input.simulated), source: 'factual' as const };
  if (!input.writer || input.simulated) return fallback;
  try {
    const system = fs.readFileSync(path.join(PLATFORM_ROOT, 'prompts', 'change-summary.md'), 'utf8');
    const payload = JSON.stringify(
      {
        task: { id: input.task.id, title: input.task.title, description: input.task.description },
        acceptanceCriteria: input.task.acceptanceCriteria.map((c) => c.text),
        changedFiles: input.changedFiles,
        diff: input.redact(input.diff).slice(0, 60_000),
      },
      null,
      2,
    );
    const text = (await input.writer({ system, payload }))?.trim();
    if (!text) return fallback;
    return { text: input.redact(text).slice(0, 2500), source: 'ai' };
  } catch {
    return fallback;
  }
}
