import test from 'node:test';
import assert from 'node:assert/strict';
import { createUsage } from '../server/usage.js';

const SEC = 1e9;
const reading = (cpuNs, more = {}) => ({ cpuNs, memory: 100, rx: 0, tx: 0, ...more });
function setup(readings, options) {
  let now = 0;
  const usage = createUsage({ read: async () => readings.shift(), now: () => now, ...options });
  return { usage, at: async (ms) => { now = ms; return usage.sample(); } };
}

test('turns counters into rates: 100 is one processor core', async () => {
  const { usage, at } = setup([new Map([['a', reading(5 * SEC, { rx: 1000, tx: 0 })]]), new Map([['a', reading(6 * SEC, { memory: 250, rx: 5000, tx: 200 })]])]);
  await at(0);
  const { t, points } = await at(2000);
  assert.equal(t, 2000);
  assert.deepEqual(points.a, [50, 250, 2000, 100]);
  assert.deepEqual(usage.history(), [{ t: 0, points: { a: [null, 100, null, null] } }, { t: 2000, points: { a: [50, 250, 2000, 100] } }]);
});

test('a restarted container begins again instead of going below zero', async () => {
  const { at } = setup([new Map([['a', reading(9 * SEC, { rx: 900 })]]), new Map([['a', reading(1 * SEC, { rx: 10 })]])]);
  await at(0);
  assert.deepEqual((await at(2000)).points.a, [null, 100, null, null]);
});

test('does not spread one rate over a long time without a page open', async () => {
  const { at } = setup([new Map([['a', reading(0)]]), new Map([['a', reading(100 * SEC)]])]);
  await at(0);
  assert.equal((await at(600000)).points.a[0], null);
});

test('forgets what is older than it keeps, and containers that are gone', async () => {
  const { usage, at } = setup([new Map([['a', reading(0)]]), new Map(), new Map([['b', reading(0)]])], { keepMs: 5000 });
  await at(0); await at(3000); await at(6000);
  assert.deepEqual(usage.history().map((s) => s.t), [3000, 6000]);
  assert.deepEqual(Object.keys(usage.history()[1].points), ['b']);
});

test('one slow reading is not joined by a second one', async () => {
  let calls = 0;
  let finish;
  const usage = createUsage({ read: () => { calls++; return new Promise((r) => { finish = r; }); } });
  const first = usage.sample();
  assert.equal(await usage.sample(), null);
  finish(new Map());
  await first;
  assert.equal(calls, 1);
});

test('skips a sample too soon after the last one, which would give a false rate', async () => {
  const { usage, at } = setup([new Map([['a', reading(0)]]), new Map([['a', reading(SEC)]])]);
  await at(0);
  assert.equal(await at(400), null);
  assert.equal((await at(2000)).points.a[0], 50);
  assert.equal(usage.history().length, 2);
});
