/**
 * The message catalogue used by the CLI and the web UI.
 * To add a language: create `<code>.ts` with the same shape as `en.ts`,
 * register it in `catalogues`, and call `setLanguage`.
 */
import { en, type Messages } from './en.ts';
import type { BlockReason } from '../types.ts';

const catalogues: Record<string, Messages> = { en };
let current: Messages = en;

export function setLanguage(code: string): void {
  current = catalogues[code] ?? en;
}

/** The active catalogue. */
export function m(): Messages {
  return current;
}

/** Plain-language text for a block reason. */
export function blockReasonText(reason: BlockReason): string {
  const entry = current.blockReason[reason.code];
  return typeof entry === 'function' ? entry(reason.taskId ?? '') : entry;
}

export type { Messages };
