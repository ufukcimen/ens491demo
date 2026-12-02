import path from 'node:path';
import { UserError } from '../errors.ts';

/**
 * Checks a repository-relative path taken from a plan (LLM or user data).
 * Returns a reason when the path is unsafe, otherwise null.
 */
export function unsafeRelativePathReason(p: string): string | null {
  if (p.length === 0) return 'empty path';
  if (p.includes('\0')) return 'contains a NUL character';
  if (p.includes('\\')) return 'uses backslashes; use forward slashes';
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.startsWith('~')) return 'must be relative to the repository root';
  const segments = p.split('/');
  if (segments.includes('..')) return 'must not contain ".."';
  if (segments[0] === '.git' || segments.includes('.git')) return 'must not point into .git';
  return null;
}

/** Joins path segments under `root` and refuses any result that leaves `root`. */
export function resolveInside(root: string, ...segments: string[]): string {
  const absRoot = path.resolve(root);
  const target = path.resolve(absRoot, ...segments);
  const rel = path.relative(absRoot, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new UserError('PATH_OUTSIDE_WORKSPACE', `Path "${segments.join('/')}" leaves the allowed folder ${absRoot}.`);
  }
  return target;
}

export function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (!slug) throw new UserError('INVALID_NAME', 'The project name must contain at least one letter or digit.');
  return slug;
}
