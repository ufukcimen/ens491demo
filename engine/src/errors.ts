import type { ValidationIssue } from './types.ts';

/** An error whose message is safe and useful to show to the user as-is. */
export class UserError extends Error {
  readonly code: string;
  readonly details?: unknown;
  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'UserError';
    this.code = code;
    this.details = details;
  }
}

export class PlanValidationError extends UserError {
  readonly issues: ValidationIssue[];
  constructor(what: string, issues: ValidationIssue[]) {
    super(
      'PLAN_INVALID',
      `${what} is invalid:\n` + issues.map((i) => `  - [${i.code}] ${i.message}`).join('\n'),
      issues,
    );
    this.name = 'PlanValidationError';
    this.issues = issues;
  }
}

export class GitError extends UserError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = 'GitError';
  }
}

export type GitHubErrorCode =
  | 'no_access'
  | 'insufficient_permissions'
  | 'name_taken'
  | 'not_found'
  | 'merge_conflict'
  | 'not_mergeable'
  | 'head_changed'
  | 'network'
  | 'unexpected';

export class GitHubError extends UserError {
  readonly kind: GitHubErrorCode;
  constructor(kind: GitHubErrorCode, message: string) {
    super(`GITHUB_${kind.toUpperCase()}`, message);
    this.name = 'GitHubError';
    this.kind = kind;
  }
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
