/**
 * Verification of one task's work. Entirely program logic:
 *   1. the agent's exit status (AI tasks)
 *   2. the worktree is on the expected branch
 *   3. changes exist
 *   4. changed files stay within the task's declared ownership
 *   5. the setup command (when the plan has one)
 *   6. the target project's verification command
 * A task can reach AWAITING_REVIEW only when every one of these passes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { changedFilesAgainstBase, currentBranch, headSha, type GitContext } from './git.ts';
import { ownedFiles } from './plan/loader.ts';
import type { TaskRunResult } from './runners/types.ts';
import type { CriterionReview, FailureKind, Task, VerificationCheck, VerificationResult } from './types.ts';
import { splitCommand } from './util/command.ts';
import { exec, resolveExecutable } from './util/exec.ts';
import { ensureDir } from './util/fs.ts';
import { matchesAny } from './util/glob.ts';
import type { Redactor } from './util/redact.ts';

export interface VerifyInput {
  task: Task;
  worktree: string;
  /** Branch the worktree must be on; null for a detached checkout of a developer's pull request. */
  expectedBranch: string | null;
  baseRef: string;
  /** Result of the agent run; null for developer tasks. */
  agent: TaskRunResult | null;
  verificationCommand: string;
  setupCommand: string | null;
  alwaysAllowedFiles: string[];
  /** Repair attempts: files that already exist on the base branch and may therefore be changed as well. */
  repairAllowedFiles?: string[];
  /** Environment for the commands: no credentials, a private PORT and TMPDIR. */
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  logPath: string;
  redact: Redactor;
  git: GitContext;
  now: () => Date;
  signal?: AbortSignal;
}

const TAIL = 6000;

function tail(text: string): string {
  return text.length > TAIL ? `…${text.slice(-TAIL)}` : text;
}

/** Heuristic: does failed output look like a static check (types, lint, formatting) rather than a failing test? */
export function classifyCommandFailure(output: string): FailureKind {
  const o = output.toLowerCase();
  if (/command not found|is not recognized as an internal|missing script|could not determine executable/.test(o)) return 'missing_tooling';
  const failingTests = /\d+\s+(tests?\s+)?(failed|failing)|assertionerror|\btests? failed\b|✗|not ok \d+/.test(o);
  if (failingTests) return 'test_failure';
  const staticCheck = /error ts\d+|\btsc\b|eslint|prettier|\blint(ing)?\b|type error|typecheck|type-check|mypy|ruff|flake8|syntaxerror/.test(o);
  return staticCheck ? 'lint_or_type_failure' : 'test_failure';
}

function criteriaReview(task: Task, checksPassed: boolean): CriterionReview[] {
  return task.acceptanceCriteria.map((c) => ({
    text: c.text,
    verifiedBy: c.verifiedBy,
    // Criteria the plan assigns to a human always need a human; test-backed ones count only when the checks passed.
    status: c.verifiedBy === 'test' && checksPassed ? 'covered_by_checks' : 'needs_human_review',
  }));
}

/** For npm-style commands: does the script the command refers to exist in package.json? */
export function missingScript(worktree: string, argv: string[]): string | null {
  const runner = path.basename(argv[0] ?? '');
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(runner)) return null;
  let script: string | null = null;
  if (argv[1] === 'run' || argv[1] === 'run-script') script = argv[2] ?? null;
  else if (argv[1] === 'test' || argv[1] === 't') script = 'test';
  else if (runner !== 'npm' && argv[1] && !argv[1].startsWith('-') && !['install', 'ci', 'add', 'exec', 'dlx'].includes(argv[1])) script = argv[1];
  if (!script) return null;
  const pkgFile = path.join(worktree, 'package.json');
  if (!fs.existsSync(pkgFile)) return `package.json does not exist, so "${argv.join(' ')}" cannot run`;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')) as { scripts?: Record<string, string> };
    if (!pkg.scripts || typeof pkg.scripts[script] !== 'string') return `package.json has no "${script}" script`;
  } catch {
    return 'package.json is not valid JSON';
  }
  return null;
}

export async function verifyTask(input: VerifyInput): Promise<VerificationResult> {
  const started = Date.now();
  const checks: VerificationCheck[] = [];
  ensureDir(path.dirname(input.logPath));
  const log = fs.openSync(input.logPath, 'a');
  const write = (text: string) => fs.writeSync(log, input.redact(text));
  let changedFiles: string[] = [];
  let outOfScope: string[] = [];
  let commandOutput = '';
  let exitCode: number | null = null;

  const finish = (failureKind: FailureKind | null): VerificationResult => {
    fs.closeSync(log);
    const passed = failureKind === null;
    return {
      passed,
      failureKind,
      checks,
      command: input.verificationCommand,
      exitCode,
      durationMs: Date.now() - started,
      outputTail: input.redact(tail(commandOutput)),
      logPath: input.logPath,
      changedFiles,
      outOfScopeFiles: outOfScope,
      criteria: criteriaReview(input.task, passed),
      verifiedSha: null,
      at: input.now().toISOString(),
    };
  };
  const fail = (name: VerificationCheck['name'], detail: string, kind: FailureKind) => {
    checks.push({ name, passed: false, detail });
    write(`FAIL ${name}: ${detail}\n`);
    return finish(kind);
  };
  const pass = (name: VerificationCheck['name'], detail: string) => {
    checks.push({ name, passed: true, detail });
    write(`ok   ${name}: ${detail}\n`);
  };

  try {
    write(`Verification of ${input.task.id} at ${input.now().toISOString()}\n`);

    // 1. Agent exit status. A clean exit is necessary, never sufficient.
    if (input.agent) {
      const a = input.agent;
      if (a.cancelled) return fail('agent_exit', 'The run was cancelled.', 'cancelled');
      if (a.timedOut) return fail('agent_exit', 'The coding agent did not finish within the time limit.', 'timeout');
      if (a.limitHit) {
        const what = a.limitHit === 'turns' ? 'turn limit' : a.limitHit === 'budget' ? 'cost budget' : 'token budget';
        return fail('agent_exit', `The coding agent reached the ${what} before finishing.`, 'limit_reached');
      }
      if (a.spawnError) return fail('agent_exit', `The coding tool could not be started: ${a.spawnError}`, 'missing_tooling');
      if (a.exitCode !== 0) {
        return fail('agent_exit', `The coding agent exited with ${a.exitCode === null ? `signal ${a.signal}` : `code ${a.exitCode}`}${a.errorMessage ? `: ${a.errorMessage}` : '.'}`, 'agent_failed');
      }
      // A clean exit code is not enough when the tool itself says the run failed.
      if (a.toolReportedFailure) {
        return fail('agent_exit', `The coding tool reported that the run failed: ${a.errorMessage ?? 'no reason given'}`, 'agent_failed');
      }
      pass('agent_exit', 'The coding agent exited normally.');
    }

    // 2. Branch.
    if (input.expectedBranch) {
      const branch = await currentBranch(input.worktree, input.git);
      if (branch !== input.expectedBranch) {
        return fail('branch', `The worktree is on "${branch ?? 'a detached commit'}" instead of "${input.expectedBranch}".`, 'branch_mismatch');
      }
      pass('branch', `On ${branch}.`);
    }

    // 3. Changes exist.
    changedFiles = await changedFilesAgainstBase(input.worktree, input.baseRef, input.git);
    if (changedFiles.length === 0) return fail('changes', 'Nothing was changed compared with the base branch.', 'no_changes');
    pass('changes', `${changedFiles.length} file(s) changed.`);

    // 4. Scope.
    const own = [...ownedFiles(input.task), ...input.alwaysAllowedFiles];
    const existing = new Set(input.repairAllowedFiles ?? []);
    const inScope = (f: string) => matchesAny(f, own) || existing.has(f);
    outOfScope = changedFiles.filter((f) => !inScope(f));
    if (outOfScope.length) {
      return fail('scope', `Files outside the task's declared files were changed: ${outOfScope.slice(0, 20).join(', ')}${outOfScope.length > 20 ? ', …' : ''}.`, 'scope_violation');
    }
    pass('scope', input.repairAllowedFiles ? 'Only files of this task or files that already existed were changed.' : 'All changed files are within the declared files.');

    // 5 + 6. Setup and verification commands.
    const runCommand = async (label: 'setup' | 'command', command: string) => {
      const argv = splitCommand(command);
      const exe = resolveExecutable(argv[0]!, input.env);
      write(`\n$ ${command}\n`);
      if (!exe) {
        commandOutput = `"${argv[0]}" was not found on this computer.`;
        return { ok: false as const, kind: 'missing_tooling' as FailureKind, detail: commandOutput };
      }
      const r = await exec(exe, argv.slice(1), {
        cwd: input.worktree,
        env: input.env,
        timeoutMs: input.timeoutMs,
        signal: input.signal,
        onStdout: write,
        onStderr: write,
      });
      const output = `${r.stdout}\n${r.stderr}`.trim();
      commandOutput = output;
      exitCode = r.code;
      write(`\n(exit ${r.code ?? r.signal})\n`);
      if (r.cancelled) return { ok: false as const, kind: 'cancelled' as FailureKind, detail: 'Cancelled.' };
      if (r.timedOut) return { ok: false as const, kind: 'timeout' as FailureKind, detail: `"${command}" did not finish within the time limit.` };
      if (r.spawnError) return { ok: false as const, kind: 'missing_tooling' as FailureKind, detail: `"${command}" could not be started: ${r.spawnError}` };
      if (r.code !== 0) {
        const kind = label === 'setup' ? 'missing_tooling' : r.code === 127 ? 'missing_tooling' : classifyCommandFailure(output);
        return { ok: false as const, kind, detail: `"${command}" exited with code ${r.code}.` };
      }
      return { ok: true as const, detail: `"${command}" passed.` };
    };

    if (input.setupCommand) {
      const setup = await runCommand('setup', input.setupCommand);
      if (!setup.ok) return fail('setup', `Setup failed. ${setup.detail}`, setup.kind);
      pass('setup', setup.detail);
      // Setup may legitimately update lock files; anything else it touched is a scope problem.
      const after = await changedFilesAgainstBase(input.worktree, input.baseRef, input.git);
      const extra = after.filter((f) => !inScope(f));
      if (extra.length) {
        changedFiles = after;
        outOfScope = extra;
        return fail('scope', `After setup, files outside the declared files are changed: ${extra.slice(0, 20).join(', ')}. (Is node_modules or build output missing from .gitignore?)`, 'scope_violation');
      }
      changedFiles = after;
    }

    const argv = splitCommand(input.verificationCommand);
    const missing = missingScript(input.worktree, argv);
    if (missing) {
      commandOutput = missing;
      return fail('command', `The verification command does not exist: ${missing}.`, 'missing_tooling');
    }
    const run = await runCommand('command', input.verificationCommand);
    if (!run.ok) return fail('command', run.detail, run.kind);
    pass('command', run.detail);

    // The command must not leave stray files behind either.
    const finalFiles = await changedFilesAgainstBase(input.worktree, input.baseRef, input.git);
    const stray = finalFiles.filter((f) => !inScope(f));
    if (stray.length) {
      changedFiles = finalFiles;
      outOfScope = stray;
      return fail('scope', `Running the checks left files outside the declared files: ${stray.slice(0, 20).join(', ')}.`, 'scope_violation');
    }
    changedFiles = finalFiles;
    const result = finish(null);
    if (input.repairAllowedFiles) result.outsideOwnershipFiles = changedFiles.filter((f) => !matchesAny(f, own));
    result.verifiedSha = await headSha(input.worktree, input.git);
    return result;
  } catch (e) {
    commandOutput = e instanceof Error ? e.message : String(e);
    checks.push({ name: 'command', passed: false, detail: `Unexpected error: ${commandOutput}` });
    try {
      write(`UNEXPECTED ERROR: ${commandOutput}\n`);
    } catch {
      /* log already closed */
    }
    try {
      return finish('unexpected_error');
    } catch {
      return {
        passed: false,
        failureKind: 'unexpected_error',
        checks,
        command: input.verificationCommand,
        exitCode,
        durationMs: Date.now() - started,
        outputTail: input.redact(tail(commandOutput)),
        logPath: input.logPath,
        changedFiles,
        outOfScopeFiles: outOfScope,
        criteria: criteriaReview(input.task, false),
        verifiedSha: null,
        at: input.now().toISOString(),
      };
    }
  }
}
