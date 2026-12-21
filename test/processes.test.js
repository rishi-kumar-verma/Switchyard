import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { run } from '../server/run.js';
import { childEnv, expandPath, isAlive, portOwner, runningPrograms, startTimes } from '../server/processes.js';

test('run reports output and exit code without rejecting', async () => {
  const r = await run(process.execPath, ['-e', 'console.log("hi"); console.error("oops"); process.exit(3)']);
  assert.deepEqual([r.code, r.stdout.trim(), r.stderr.trim()], [3, 'hi', 'oops']);
});

test('run keeps Windows exit codes above 255', async () => {
  const r = await run('sc.exe', ['query', 'devpanel-no-such-service']);
  assert.equal(r.code, 1060);
});

test('run reports a missing program and a timeout', async () => {
  assert.equal((await run('devpanel-no-such-program.exe', [])).missing, true);
  const slow = await run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 200 });
  assert.equal(slow.timedOut, true);
});

test('expandPath fills in %NAME% whatever its case, and leaves unknown names', () => {
  assert.equal(expandPath('%LocalAppData%\\x.exe', { LOCALAPPDATA: 'C:\\Local' }), 'C:\\Local\\x.exe');
  assert.equal(expandPath('%NOPE%\\x', {}), '%NOPE%\\x');
});

test('childEnv drops the setting that makes Electron apps start as plain Node', () => {
  assert.deepEqual(childEnv({ PATH: 'p', ELECTRON_RUN_AS_NODE: '1' }), { PATH: 'p' });
});

test('runningPrograms lists this Node process', async () => {
  assert.ok((await runningPrograms(run)).has('node.exe'));
});

test('isAlive and startTimes tell live processes from missing ones', async () => {
  assert.equal(isAlive(process.pid), true);
  assert.equal(isAlive(99999999), false);
  const times = await startTimes(run, [process.pid, 99999999]);
  assert.match(times.get(process.pid), /^\d{15,}$/);
  assert.equal(times.has(99999999), false);
});

test('portOwner names the program using a port, on IPv4 and IPv6', async () => {
  for (const host of ['127.0.0.1', '::1']) {
    const server = createServer();
    await new Promise((r) => server.listen(0, host, r));
    const { port } = server.address();
    assert.deepEqual(await portOwner(run, port), { pid: process.pid, name: 'node.exe' });
    await new Promise((r) => server.close(r));
    assert.equal(await portOwner(run, port), null);
  }
});
