/**
 * Verification and setup commands come from a plan, i.e. from data. They are
 * never handed to a shell: we split them into an argument array ourselves and
 * reject anything that would need shell interpretation.
 */

const SHELL_META = /[;&|<>`$(){}\n\r\\!*?~#]/;

export function commandProblem(command: string): string | null {
  const trimmed = command.trim();
  if (!trimmed) return 'the command is empty';
  if (SHELL_META.test(trimmed)) {
    return 'the command must be a single plain command without shell operators (; & | < > ` $ and similar)';
  }
  try {
    const argv = splitCommand(trimmed);
    if (argv.length === 0) return 'the command is empty';
    if (argv[0] === 'sudo') return 'the command must not use sudo';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return null;
}

/** Splits `npm run "my script"` into ['npm', 'run', 'my script']. Quotes only; no expansion. */
export function splitCommand(command: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;
  for (const ch of command.trim()) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken || current) out.push(current);
      current = '';
      hasToken = false;
    } else {
      current += ch;
    }
  }
  if (quote) throw new Error('the command has an unterminated quote');
  if (hasToken || current) out.push(current);
  return out;
}
