import assert from 'node:assert/strict';
import test from 'node:test';

import { asksFor, Busy } from '../src/main/busy';

test('what overlapped a late window is named, longest first, with what nothing covers', () => {
  const b = new Busy();
  b.note({ what: 'shell:cmd moveTab', at: 100, ms: 300 });
  b.note({ what: 'memory cleanup', at: 420, ms: 40 });
  b.note({ what: 'engine output', at: 1000, ms: 50 }); // after the window: not named
  b.note({ what: 'tab:input', at: 10, ms: 20 }); // before it: not named
  assert.equal(b.explain(80, 500), 'shell:cmd moveTab 300 ms, memory cleanup 40 ms; not timed: 80 ms');
});

test('only the part inside the window counts', () => {
  const b = new Busy();
  b.note({ what: 'engine output', at: 0, ms: 1000 });
  assert.equal(b.explain(900, 1100), 'engine output 100 ms; not timed: 100 ms');
});

test('a wait nothing timed covers says so', () => {
  assert.equal(new Busy().explain(0, 400), 'nothing Berth timed ran then (400 ms)');
});

test('more than three are counted, not listed', () => {
  const b = new Busy();
  for (let i = 0; i < 5; i++) b.note({ what: `x${i}`, at: i * 10, ms: 10 - i });
  assert.match(b.explain(0, 100), /^x0 10 ms, x1 9 ms, x2 8 ms and 2 more; not timed: 60 ms$/);
});

test('time runs the work, returns its answer, and notes only what took time', () => {
  const b = new Busy();
  assert.equal(b.time('quick', () => 7), 7);
  assert.equal(b.explain(0, performance.now() + 1).startsWith('nothing'), true);
  const until = performance.now() + 15;
  b.time('slow', () => { while (performance.now() < until) { /* spin */ } });
  assert.match(b.explain(0, performance.now() + 1), /^slow 1[5-9]|^slow [2-9]\d/);
  // and work that throws is still noted, and still throws
  assert.throws(() => b.time('throws', () => { const t = performance.now() + 5; while (performance.now() < t) { /* spin */ } throw new Error('x'); }));
  assert.match(b.explain(0, performance.now() + 1), /throws/);
});

test('the ring keeps the last ones only', () => {
  const b = new Busy();
  for (let i = 0; i < 300; i++) b.note({ what: `n${i}`, at: i, ms: 1 });
  const said = b.explain(0, 1000);
  assert.ok(!said.includes('n0 ') && said.includes('256 ms') === false);
  assert.match(said, /and 253 more/);
});

test('a view can only ever add a plain short word to its label', () => {
  assert.equal(asksFor([{ op: 'moveTab' }]), ' moveTab');
  for (const bad of [[{ op: 'x y' }], [{ op: 'a'.repeat(25) }], [{ op: '../../' }], [{ op: 7 }], [null], []]) assert.equal(asksFor(bad as unknown[]), '');
});
