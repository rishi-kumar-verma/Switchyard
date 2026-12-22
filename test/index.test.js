import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { isAlive } from '../server/processes.js';
import { tempDir, until } from './helpers.js';

const entry = fileURLToPath(new URL('../server/index.js', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/dev-server.js', import.meta.url));

async function freePort() {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  return port;
}

function launch(t, port, dir) {
  const child = spawn(process.execPath, [entry], { env: { ...process.env, SWITCHYARD_PORT: String(port), SWITCHYARD_DATA: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (c) => { output += c; });
  child.stderr.on('data', (c) => { output += c; });
  const exited = new Promise((r) => child.once('exit', r));
  t.after(async () => { child.kill(); await exited; });
  return { child, exited, output: () => output };
}

// Each test has its own folder, port and processes, so they can run side by side.
describe('panel program', { concurrency: 2 }, () => {
  test('runs, refuses a second copy, and shutting down stops the projects it started', async (t) => {
    const port = await freePort();
    let dir;
    const first = launch(t, port, dir = tempDirLater(t));
    const base = `http://localhost:${port}`;
    await until(() => first.output().includes(base), { what: 'the panel to start' });

    const second = launch(t, port, dir);
    assert.equal(await second.exited, 0);
    assert.match(second.output(), /already running/);

    const page = await (await fetch(base)).text();
    const token = /name="panel-token" content="([^"]+)"/.exec(page)[1];
    const call = (method, path, body) => fetch(base + path, { method, headers: { 'x-panel-token': token, origin: base }, body: body && JSON.stringify(body) });

    const { id } = await (await call('POST', '/api/projects', { name: 'Fixture', folder: dir, command: `node "${fixture}"` })).json();
    assert.equal((await call('POST', `/api/items/${id}/start`)).status, 200);
    const controller = new AbortController();
    const logs = await fetch(`${base}/api/items/${id}/logs`, { headers: { 'x-panel-token': token }, signal: controller.signal });
    const reader = logs.body.getReader();
    let text = '';
    while (!/child \d+/.test(text)) text += Buffer.from((await reader.read()).value).toString();
    controller.abort();
    const pid = Number(/child (\d+)/.exec(text)[1]);
    assert.equal(isAlive(pid), true);

    assert.equal((await call('POST', '/api/shutdown')).status, 200);
    assert.equal(await first.exited, 0);
    await until(() => !isAlive(pid), { what: 'the project to stop' });
  });

  test('says so when another program uses the port', async (t) => {
    const other = createServer((s) => s.end());
    await new Promise((r) => other.listen(0, '127.0.0.1', r));
    t.after(() => other.close());
    const run = launch(t, other.address().port, tempDir(t));
    assert.equal(await run.exited, 1);
    assert.match(run.output(), /used by another program/);
  });
});

/** Registers folder deletion after the process clean-up that launch() adds. */
function tempDirLater(t) {
  const hooks = [];
  const dir = tempDir({ after: (fn) => hooks.push(fn) });
  setImmediate(() => t.after(() => hooks.forEach((fn) => fn())));
  return dir;
}
