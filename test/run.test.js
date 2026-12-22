import test from 'node:test';
import assert from 'node:assert/strict';
import { isAlive } from '../server/processes.js';
import { run } from '../server/run.js';
import { until } from './helpers.js';

test('returns the output and exit code, and notes a missing program', async () => {
  assert.deepEqual(await run(process.execPath, ['-e', 'console.log("hi"); process.exit(3)']), { code: 3, stdout: 'hi\n', stderr: '' });
  assert.equal((await run('no-such-program.exe', [])).missing, true);
});

test('a program that takes too long is stopped together with what it launched', async () => {
  const script = `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000)`;
  const result = await run(process.execPath, ['-e', script], { timeoutMs: 1000 });
  assert.equal(result.timedOut, true);
  const child = Number(result.stdout);
  assert.ok(child > 0);
  await until(() => !isAlive(child), { what: 'the launched program to stop' });
});
