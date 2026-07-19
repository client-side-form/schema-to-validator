import test from 'node:test';
import assert from 'node:assert/strict';
import { DependencyGraph } from '../src/graph.js';
import { compile } from '../src/compile.js';
import { SchemaCompileError } from '../src/errors.js';

test('topological order places every dependency before its dependents', () => {
  const g = new DependencyGraph(['a', 'b', 'c', 'd']);
  g.addEdge('a', 'b');
  g.addEdge('b', 'c');
  g.addEdge('a', 'd');

  const order = g.topologicalOrder();
  const at = (name) => order.indexOf(name);
  assert.ok(at('a') < at('b'));
  assert.ok(at('b') < at('c'));
  assert.ok(at('a') < at('d'));
  assert.equal(order.length, 4, 'isolated and connected nodes are both present');
});

test('topological order is deterministic across runs', () => {
  const build = () => {
    const g = new DependencyGraph(['z', 'y', 'x']);
    g.addEdge('z', 'y');
    return g.topologicalOrder();
  };
  assert.deepEqual(build(), build());
  assert.deepEqual(build(), ['x', 'z', 'y']);
});

test('transitiveDependents returns the full downstream set in order', () => {
  const g = new DependencyGraph(['a', 'b', 'c', 'd', 'e']);
  g.addEdge('a', 'b');
  g.addEdge('b', 'c');
  g.addEdge('c', 'd');
  assert.deepEqual(g.transitiveDependents('a'), ['b', 'c', 'd']);
  assert.deepEqual(g.transitiveDependents('c'), ['d']);
  assert.deepEqual(g.transitiveDependents('e'), []);
});

test('self-edges are ignored rather than creating a trivial cycle', () => {
  const g = new DependencyGraph(['a']);
  g.addEdge('a', 'a');
  assert.deepEqual(g.topologicalOrder(), ['a']);
});

test('a cycle is detected and reported with the offending path', () => {
  const g = new DependencyGraph(['a', 'b', 'c']);
  g.addEdge('a', 'b');
  g.addEdge('b', 'c');
  g.addEdge('c', 'a');

  assert.deepEqual(g.findCycle(), ['a', 'b', 'c', 'a']);
  assert.throws(
    () => g.topologicalOrder(),
    (err) => {
      assert.ok(err instanceof SchemaCompileError);
      assert.equal(err.code, 'CYCLIC_DEPENDENCY');
      assert.match(err.message, /a -> b -> c -> a/);
      assert.match(err.message, /Break the loop/);
      assert.equal(err.details.length, 4);
      return true;
    },
  );
});

test('a two-node cycle is detected', () => {
  const g = new DependencyGraph(['a', 'b']);
  g.addEdge('a', 'b');
  g.addEdge('b', 'a');
  assert.deepEqual(g.findCycle(), ['a', 'b', 'a']);
  assert.throws(() => g.topologicalOrder(), /CYCLIC|cycle/i);
});

test('mutually dependent requirements in a real schema are rejected at compile time', () => {
  const schema = {
    type: 'object',
    title: 'Range',
    properties: {
      start: { type: 'string', format: 'date' },
      end: { type: 'string', format: 'date' },
    },
    // "both or neither" expressed as two dependentRequired entries: each field
    // needs the other validated first, which has no evaluation order.
    dependentRequired: { start: ['end'], end: ['start'] },
  };

  assert.throws(
    () => compile(schema),
    (err) => {
      assert.equal(err.code, 'CYCLIC_DEPENDENCY');
      assert.match(err.message, /start -> end -> start|end -> start -> end/);
      return true;
    },
  );
});

test('a cycle through x-form.dependsOn is caught too', () => {
  const schema = {
    type: 'object',
    title: 'Loop',
    properties: {
      a: { type: 'string', 'x-form': { dependsOn: ['b'] } },
      b: { type: 'string', 'x-form': { dependsOn: ['a'] } },
    },
  };
  assert.throws(() => compile(schema), { code: 'CYCLIC_DEPENDENCY' });
});

test('the real examples are acyclic and expose a usable revalidation order', () => {
  const g = new DependencyGraph(['country', 'state', 'postal']);
  g.addEdge('country', 'state');
  g.addEdge('state', 'postal');
  assert.deepEqual(g.toObject(), { country: ['state'], state: ['postal'], postal: [] });
});
