import test from 'node:test';
import assert from 'node:assert/strict';
import { LogBuffer } from '../server/logs/buffer.js';

test('keeps only the newest lines once the limit is reached', () => {
  const b = new LogBuffer(3);
  for (const x of ['a', 'b', 'c', 'd']) b.push(x);
  assert.deepEqual(b.recent().map((l) => l.text), ['b', 'c', 'd']);
});

test('recent(n) returns the last n lines, numbered in order', () => {
  const b = new LogBuffer();
  b.push('a'); b.push('b'); b.push('c');
  const lines = b.recent(2);
  assert.deepEqual(lines.map((l) => l.text), ['b', 'c']);
  assert.ok(lines[1].n > lines[0].n);
});

test('splits multi-line text and keeps the stream name', () => {
  const b = new LogBuffer();
  b.push('one\r\ntwo\nthree', 'err');
  assert.deepEqual(b.recent().map((l) => [l.text, l.stream]), [['one', 'err'], ['two', 'err'], ['three', 'err']]);
});

test('removes colour codes and other terminal control sequences', () => {
  const b = new LogBuffer();
  b.push('\u001b[32mready\u001b[0m in \u001b[1m300\u001b[22m ms\u001b]0;title\u0007\u001b[2K');
  assert.equal(b.recent()[0].text, 'ready in 300 ms');
});

test('subscribers get new lines until they unsubscribe', () => {
  const b = new LogBuffer();
  const seen = [];
  const off = b.subscribe((lines) => seen.push(...lines.map((l) => l.text)));
  b.push('a\nb');
  off();
  b.push('c');
  assert.deepEqual(seen, ['a', 'b']);
});

test('clear empties the buffer without reusing line numbers', () => {
  const b = new LogBuffer();
  b.push('a');
  const first = b.recent()[0].n;
  b.clear();
  assert.equal(b.recent().length, 0);
  b.push('b');
  assert.ok(b.recent()[0].n > first);
});
