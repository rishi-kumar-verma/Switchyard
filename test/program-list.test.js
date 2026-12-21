import test from 'node:test';
import assert from 'node:assert/strict';
import { createProgramList } from '../server/program-list.js';
import { isAlive } from '../server/processes.js';
import { until } from './helpers.js';

test('lists running programs in lower case without .exe, and answers repeat questions quickly', async (t) => {
  const list = createProgramList();
  t.after(() => list.close());
  assert.ok((await list.names()).has('node'));
  const started = performance.now();
  for (let i = 0; i < 5; i++) await list.names();
  assert.ok(performance.now() - started < 1500);
});

test('answers questions asked at the same time', async (t) => {
  const list = createProgramList();
  t.after(() => list.close());
  const answers = await Promise.all([list.names(), list.names(), list.names()]);
  assert.ok(answers.every((names) => names.has('node')));
});

test('starts a new helper if the last one was ended', async (t) => {
  const list = createProgramList();
  t.after(() => list.close());
  await list.names();
  const pid = list.pid();
  process.kill(pid);
  await until(() => !isAlive(pid));
  await until(async () => (await list.names())?.has('node'));
  assert.notEqual(list.pid(), pid);
});

test('close ends the helper', async () => {
  const list = createProgramList();
  await list.names();
  const pid = list.pid();
  list.close();
  await until(() => !isAlive(pid));
});

test('answers null when the helper does not reply in time', async (t) => {
  const list = createProgramList({ script: 'Start-Sleep 30', timeoutMs: 100 });
  t.after(() => list.close());
  assert.equal(await list.names(), null);
});
