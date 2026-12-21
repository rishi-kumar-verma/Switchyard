import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, appendFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { Tail, newestMatching } from '../server/logs/tail.js';
import { tempDir, until } from './helpers.js';

function follow(t, resolvePath, options = {}) {
  const lines = [];
  const tail = new Tail({ resolvePath, onLines: (l) => lines.push(...l), intervalMs: 20, ...options });
  t.after(() => tail.stop());
  return { tail, lines };
}

test('reads the end of a large file, starting from a whole line', async (t) => {
  const file = join(tempDir(t), 'a.log');
  writeFileSync(file, Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n') + '\n');
  const { tail, lines } = follow(t, () => file, { initialBytes: 100 });
  await tail.start();
  assert.equal(lines.at(-1), 'line 499');
  assert.ok(lines.length > 5 && lines.length < 15);
  assert.ok(lines.every((l) => /^line \d+$/.test(l)));
});

test('follows appended lines and joins a line written in two parts', async (t) => {
  const file = join(tempDir(t), 'a.log');
  writeFileSync(file, 'first\n');
  const { tail, lines } = follow(t, () => file);
  await tail.start();
  appendFileSync(file, 'sec');
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(lines, ['first']);
  appendFileSync(file, 'ond\n');
  await until(() => lines.length === 2);
  assert.equal(lines[1], 'second');
});

test('keeps characters intact when a write splits them', async (t) => {
  const file = join(tempDir(t), 'a.log');
  writeFileSync(file, '');
  const { tail, lines } = follow(t, () => file);
  await tail.start();
  const bytes = Buffer.from('नमस्ते\n');
  appendFileSync(file, bytes.subarray(0, 4));
  await new Promise((r) => setTimeout(r, 80));
  appendFileSync(file, bytes.subarray(4));
  await until(() => lines.length === 1);
  assert.equal(lines[0], 'नमस्ते');
});

test('starts again from the top when the file is emptied', async (t) => {
  const file = join(tempDir(t), 'a.log');
  writeFileSync(file, 'a long first line\n');
  const { tail, lines } = follow(t, () => file);
  await tail.start();
  writeFileSync(file, 'new\n');
  await until(() => lines.includes('new'));
  assert.deepEqual(lines, ['a long first line', 'new']);
});

test('switches to a newer file when one appears', async (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'pg-1.log'), 'old\n');
  utimesSync(join(dir, 'pg-1.log'), new Date(1000), new Date(1000));
  const { tail, lines } = follow(t, () => newestMatching(dir, /^pg-.*\.log$/));
  await tail.start();
  writeFileSync(join(dir, 'pg-2.log'), 'fresh\n');
  await until(() => lines.includes('fresh'));
  assert.deepEqual(lines, ['old', 'fresh']);
});

test('resumes where it left off after a stop', async (t) => {
  const file = join(tempDir(t), 'a.log');
  writeFileSync(file, 'one\n');
  const { tail, lines } = follow(t, () => file);
  await tail.start();
  tail.stop();
  appendFileSync(file, 'two\n');
  await tail.start();
  await until(() => lines.length >= 2);
  assert.deepEqual(lines, ['one', 'two']);
});

test('waits for a file that does not exist yet', async (t) => {
  const file = join(tempDir(t), 'later.log');
  const { tail, lines } = follow(t, () => file);
  await tail.start();
  assert.deepEqual(lines, []);
  writeFileSync(file, 'hello\n');
  await until(() => lines.length === 1);
  assert.equal(lines[0], 'hello');
});

test('newestMatching ignores other files and copes with a missing folder', (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'other.txt'), 'x');
  assert.equal(newestMatching(dir, /^pg-/), null);
  assert.equal(newestMatching(join(dir, 'nope'), /^pg-/), null);
});
