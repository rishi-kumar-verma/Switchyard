import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { RotatingFile } from '../server/logs/rotate.js';
import { tempDir } from './helpers.js';

test('creates the folder and appends to an existing file', (t) => {
  const file = join(tempDir(t), 'logs', 'web.log');
  new RotatingFile(file, 100).write('a\n');
  new RotatingFile(file, 100).write('b\n');
  assert.equal(readFileSync(file, 'utf8'), 'a\nb\n');
});

test('rotates past the size limit and keeps one previous file', (t) => {
  const dir = tempDir(t);
  const f = new RotatingFile(join(dir, 'web.log'), 10);
  f.write('11111111\n'); f.write('22222222\n'); f.write('33333333\n');
  assert.deepEqual(readdirSync(dir).sort(), ['web.log', 'web.log.1']);
  assert.equal(readFileSync(join(dir, 'web.log'), 'utf8'), '33333333\n');
  assert.equal(readFileSync(join(dir, 'web.log.1'), 'utf8'), '22222222\n');
});
