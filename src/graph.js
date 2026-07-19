import { SchemaCompileError } from './errors.js';

/**
 * A dependency graph over field names.
 *
 * An edge `a -> b` means: "when `a` changes, `b` must be revalidated", because
 * b's validity is a function of a's value. Edges come from `dependentRequired`,
 * `if`/`then` conditionals and `x-form.dependsOn`.
 */
export class DependencyGraph {
  constructor(nodes = []) {
    /** @type {Map<string, Set<string>>} dependency -> dependents */
    this.edges = new Map();
    for (const n of nodes) this.edges.set(n, new Set());
  }

  addNode(name) {
    if (!this.edges.has(name)) this.edges.set(name, new Set());
  }

  /** @param {string} from dependency @param {string} to dependent */
  addEdge(from, to) {
    if (from === to) return;
    this.addNode(from);
    this.addNode(to);
    this.edges.get(from).add(to);
  }

  nodes() {
    return [...this.edges.keys()];
  }

  /** Direct dependents of `name`. */
  dependentsOf(name) {
    return [...(this.edges.get(name) ?? [])];
  }

  /** Plain-object form, suitable for embedding in generated code. */
  toObject() {
    const out = {};
    for (const [k, v] of this.edges) out[k] = [...v].sort();
    return out;
  }

  /**
   * All dependents reachable from `name`, returned in topological order so a
   * host can revalidate them front-to-back without re-running anything twice.
   */
  transitiveDependents(name) {
    const seen = new Set();
    const stack = [...this.dependentsOf(name)];
    while (stack.length) {
      const n = stack.pop();
      if (seen.has(n)) continue;
      seen.add(n);
      stack.push(...this.dependentsOf(n));
    }
    const order = this.topologicalOrder();
    return order.filter((n) => seen.has(n));
  }

  /**
   * Kahn's algorithm. Throws a `SchemaCompileError` naming the exact cycle when
   * the graph is not a DAG — a cycle means two fields each need the other
   * validated first, which has no stable evaluation order.
   */
  topologicalOrder() {
    const indegree = new Map();
    for (const n of this.edges.keys()) indegree.set(n, 0);
    for (const [, deps] of this.edges) {
      for (const d of deps) indegree.set(d, (indegree.get(d) ?? 0) + 1);
    }

    // Sort the frontier so output is deterministic across runs.
    const queue = [...indegree.entries()]
      .filter(([, d]) => d === 0)
      .map(([n]) => n)
      .sort();

    const order = [];
    while (queue.length) {
      const n = queue.shift();
      order.push(n);
      const next = [];
      for (const d of this.dependentsOf(n)) {
        indegree.set(d, indegree.get(d) - 1);
        if (indegree.get(d) === 0) next.push(d);
      }
      queue.push(...next.sort());
      queue.sort();
    }

    if (order.length !== this.edges.size) {
      const cycle = this.findCycle();
      throw new SchemaCompileError(
        'CYCLIC_DEPENDENCY',
        `Cross-field dependencies form a cycle: ${cycle.join(' -> ')}. ` +
          'Each field in the cycle needs another one validated first, so no ' +
          'revalidation order exists. Break the loop by removing one of the ' +
          'dependentRequired / if-then / x-form.dependsOn relationships.',
        { pointer: '#/properties', details: cycle.map((c) => `field "${c}" participates in the cycle`) },
      );
    }
    return order;
  }

  /** Depth-first search returning one concrete cycle as a node path. */
  findCycle() {
    const WHITE = 0;
    const GREY = 1;
    const BLACK = 2;
    const color = new Map([...this.edges.keys()].map((n) => [n, WHITE]));
    const path = [];
    let found = null;

    const visit = (n) => {
      if (found) return;
      color.set(n, GREY);
      path.push(n);
      for (const d of [...this.dependentsOf(n)].sort()) {
        if (found) break;
        if (color.get(d) === GREY) {
          found = [...path.slice(path.indexOf(d)), d];
          break;
        }
        if (color.get(d) === WHITE) visit(d);
      }
      path.pop();
      color.set(n, BLACK);
    };

    for (const n of [...this.edges.keys()].sort()) {
      if (color.get(n) === WHITE) visit(n);
      if (found) break;
    }
    return found ?? [];
  }
}
