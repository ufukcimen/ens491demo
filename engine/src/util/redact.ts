/**
 * Keeps credentials out of anything that is written to disk or shown:
 * logs, prompts, pull request text, API responses.
 */

const TOKEN_PATTERNS: RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, // GitHub fine-grained tokens
  /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, // Anthropic API keys
  /\bsk-[A-Za-z0-9_-]{20,}\b/g, // OpenAI-style API keys
];

export const REDACTED = '[redacted]';

export type Redactor = (text: string) => string;

export function createRedactor(secretValues: (string | null | undefined)[] = []): Redactor {
  const values = [...new Set(secretValues.filter((v): v is string => typeof v === 'string' && v.length >= 6))].sort(
    (a, b) => b.length - a.length,
  );
  return (text: string) => {
    let out = text;
    for (const v of values) out = out.split(v).join(REDACTED);
    for (const re of TOKEN_PATTERNS) out = out.replace(re, REDACTED);
    return out;
  };
}

export const redactTokens: Redactor = createRedactor();
