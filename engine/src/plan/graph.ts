/** Pure dependency-graph helpers. No I/O, no state. */

export interface GraphInput {
  id: string;
  dependencies: string[];
}

/**
 * Finds one dependency cycle, if any, and returns it as a path
 * (`['T-02', 'T-05', 'T-02']`). Unknown dependency IDs are ignored here;
 * they are reported separately by validation.
 */
export function findCycle(tasks: GraphInput[]): string[] | null {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map<string, 0 | 1 | 2>(); // 0 = unvisited, 1 = on stack, 2 = done
  const stack: string[] = [];

  const visit = (id: string): string[] | null => {
    state.set(id, 1);
    stack.push(id);
    for (const dep of byId.get(id)?.dependencies ?? []) {
      if (!byId.has(dep)) continue;
      const s = state.get(dep) ?? 0;
      if (s === 1) return [...stack.slice(stack.indexOf(dep)), dep];
      if (s === 0) {
        const cycle = visit(dep);
        if (cycle) return cycle;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };

  for (const t of tasks) {
    if ((state.get(t.id) ?? 0) === 0) {
      const cycle = visit(t.id);
      if (cycle) return cycle;
    }
  }
  return null;
}

/** All direct and indirect dependencies of every task. Requires an acyclic graph. */
export function transitiveDependencies(tasks: GraphInput[]): Map<string, Set<string>> {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const memo = new Map<string, Set<string>>();
  const visiting = new Set<string>();
  const collect = (id: string): Set<string> => {
    const cached = memo.get(id);
    if (cached) return cached;
    const out = new Set<string>();
    if (visiting.has(id)) return out; // defensive: never loop on a cyclic graph
    visiting.add(id);
    for (const dep of byId.get(id)?.dependencies ?? []) {
      if (!byId.has(dep)) continue;
      out.add(dep);
      for (const d of collect(dep)) out.add(d);
    }
    visiting.delete(id);
    memo.set(id, out);
    return out;
  };
  for (const t of tasks) collect(t.id);
  return memo;
}

/** Deterministic topological order: dependencies first, ties broken by input order. */
export function topologicalOrder(tasks: GraphInput[]): string[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const done = new Set<string>();
  const out: string[] = [];
  let progressed = true;
  while (out.length < tasks.length && progressed) {
    progressed = false;
    for (const t of tasks) {
      if (done.has(t.id)) continue;
      if (t.dependencies.every((d) => done.has(d) || !byId.has(d))) {
        done.add(t.id);
        out.push(t.id);
        progressed = true;
      }
    }
  }
  return out;
}
