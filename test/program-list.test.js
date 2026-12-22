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
  const list = createProgramList({ script: 'Start-Sleep 30', startMs: 100 });
  t.after(() => list.close());
  assert.equal(await list.names(), null);
});

test('gives the helper more time for its first answer, because starting is slow on a busy PC', async (t) => {
  const list = createProgramList({ script: "Start-Sleep -Milliseconds 700; while ($null -ne [Console]::In.ReadLine()) { 'node' }", timeoutMs: 300, startMs: 25000 });
  t.after(() => list.close());
  assert.ok((await list.names())?.has('node'));
});

test('says that a program without a window has none', async (t) => {
  const list = createProgramList();
  t.after(() => list.close());
  assert.equal(await list.hasWindow('switchyard-no-such-program'), false);
  assert.ok((await list.names()).has('node')); // the helper still answers the next question
});

test('reads the answer about a window, and does not guess without one', async (t) => {
  const list = createProgramList({ script: "while ($null -ne ($q = [Console]::In.ReadLine())) { if ($q -eq 'w my app') { 'yes' } else { 'what?' } }" });
  t.after(() => list.close());
  assert.equal(await list.hasWindow('my app'), true);
  assert.equal(await list.hasWindow('other'), null);
});
