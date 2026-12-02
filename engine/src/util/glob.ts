/**
 * Minimal glob support for file ownership declarations.
 * Supported: exact paths, `*` (within a segment), `**` (any depth), and a
 * trailing `/` meaning "everything under this directory".
 */

function normalise(pattern: string): string {
  let p = pattern.replace(/^\.\//, '');
  if (p.endsWith('/')) p += '**';
  return p;
}

export function isPattern(p: string): boolean {
  return p.includes('*') || p.endsWith('/');
}

export function globToRegExp(pattern: string): RegExp {
  const p = normalise(pattern);
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === '*') {
      if (p[i + 1] === '*') {
        // `**/` matches zero or more directories, a bare `**` matches anything.
        if (p[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else {
      re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

export function matchesAny(file: string, patterns: string[]): boolean {
  const f = file.replace(/^\.\//, '');
  return patterns.some((p) => globToRegExp(p).test(f));
}

/** The literal directory prefix of a pattern (everything before the first wildcard). */
function literalPrefix(pattern: string): string {
  const p = normalise(pattern);
  const star = p.indexOf('*');
  return star === -1 ? p : p.slice(0, star);
}

/**
 * Conservative overlap test between two ownership entries: true when they
 * could refer to the same file. Exact paths compare exactly; a pattern
 * overlaps a path it matches; two patterns overlap when one literal prefix
 * contains the other.
 */
export function entriesOverlap(a: string, b: string): boolean {
  const pa = isPattern(a);
  const pb = isPattern(b);
  if (!pa && !pb) return normalise(a) === normalise(b);
  if (pa && !pb) return globToRegExp(a).test(normalise(b));
  if (!pa && pb) return globToRegExp(b).test(normalise(a));
  const la = literalPrefix(a);
  const lb = literalPrefix(b);
  return la.startsWith(lb) || lb.startsWith(la);
}

export function fileSetsOverlap(a: string[], b: string[]): string[] {
  const hits: string[] = [];
  for (const x of a) {
    for (const y of b) {
      if (entriesOverlap(x, y)) hits.push(x === y ? x : `${x} ~ ${y}`);
    }
  }
  return [...new Set(hits)];
}
