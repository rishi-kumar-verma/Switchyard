import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { run } from '../server/run.js';
import { isAlive } from '../server/processes.js';
import { createProjectAdapter } from '../server/adapters/project.js';
import { tempDir, until } from './helpers.js';

const fixture = fileURLToPath(new URL('./fixtures/dev-server.js', import.meta.url));

function setup(t, dir) {
  // Clean-up runs in this order: stop the servers first, then delete the folder they run in.
  let adapter;
  t.after(() => adapter.shutdown());
  dir ??= tempDir(t);
  const lines = [];
  adapter = createProjectAdapter({
    run, dataDir: dir, settleMs: 600, onLog: (id, text, stream) => lines.push({ id, text, stream }),
  });
  const project = (command, extra = {}) => ({ id: 'project-web', name: 'Web', folder: dir, command, port: null, ...extra });
  const state = async (p) => (await adapter.status([p])).get(p.id);
  const childPid = () => Number(lines.find((l) => /^child \d+/.test(l.text))?.text.split(' ')[1]);
  return { dir, lines, adapter, project, state, childPid };
}
const DEV = `node "${fixture}"`;

// Each test has its own folder, port and processes, so they can run side by side.
describe('projects', { concurrency: 4 }, () => {
  test('runs a command, captures both streams and saves the output', async (t) => {
    const { adapter, project, state, lines, dir } = setup(t);
    const p = project(DEV);
    assert.equal((await state(p)).state, 'stopped');
    await adapter.start(p);
    await until(() => lines.some((l) => l.text.includes('listening')));
    assert.equal((await state(p)).state, 'running');
    assert.equal(lines.find((l) => l.text === 'a warning').stream, 'err');
    assert.match(readFileSync(join(dir, 'logs', 'project-web.log'), 'utf8'), /a warning/);
    assert.ok(adapter.history('project-web').some((l) => l.includes('listening')));
  });

  test('stop ends the command and everything it launched', async (t) => {
    const { adapter, project, state, childPid } = setup(t);
    const p = project(DEV);
    await adapter.start(p);
    const pid = await until(childPid);
    assert.equal(isAlive(pid), true);
    await adapter.stop(p);
    await until(() => !isAlive(pid), { what: 'the child process to end' });
    assert.deepEqual(await state(p), { state: 'stopped' });
  });

  test('reports a command that fails straight away', async (t) => {
    const { adapter, project, state, lines } = setup(t);
    const p = project('echo broken config && exit 7');
    await assert.rejects(adapter.start(p), /exit code 7/);
    assert.ok(lines.some((l) => l.text.startsWith('broken config')));
    assert.equal((await state(p)).state, 'failed');
  });

  test('a command that finishes normally is stopped, not failed', async (t) => {
    const { adapter, project, state } = setup(t);
    const p = project('echo done');
    await adapter.start(p);
    await until(async () => (await state(p)).state !== 'running'); // on a busy PC even this takes a while
    assert.equal((await state(p)).state, 'stopped');
  });

  test('notices a server that crashes later', async (t) => {
    const { adapter, project, state } = setup(t);
    const p = project(`node -e "setTimeout(() => process.exit(9), 900)"`);
    await adapter.start(p);
    assert.equal((await state(p)).state, 'running');
    await until(async () => (await state(p)).state === 'failed');
    assert.match((await state(p)).detail, /exit code 9/);
  });

  test('names the program using the port and leaves it alone', async (t) => {
    const { adapter, project } = setup(t);
    const server = createServer();
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    const { port } = server.address();
    await assert.rejects(adapter.start(project(DEV, { port })), new RegExp(`Port ${port} is already in use by node\\.exe`));
    assert.equal(server.listening, true);
  });

  test('explains a missing folder', async (t) => {
    const { adapter, project } = setup(t);
    await assert.rejects(adapter.start(project('echo x', { folder: 'C:\\switchyard\\nope' })), /Folder not found/);
  });

  test('starting twice does not run it twice', async (t) => {
    const { adapter, project, lines } = setup(t);
    const p = project(DEV);
    await adapter.start(p);
    await until(() => lines.some((l) => l.text.includes('listening')));
    await adapter.start(p);
    assert.equal(lines.filter((l) => /^child /.test(l.text)).length, 1);
  });

  test('after a panel crash, finds the running server again and can stop it', async (t) => {
    const before = setup(t);
    const p = before.project(DEV);
    await before.adapter.start(p);
    const pid = await until(before.childPid);
    await until(() => existsSync(join(before.dir, 'running.json')));

    const after = setup(t, before.dir);
    await after.adapter.recover();
    assert.equal((await after.state(p)).state, 'running');
    await after.adapter.stop(p);
    await until(() => !isAlive(pid), { what: 'the child process to end' });
    assert.equal((await after.state(p)).state, 'stopped');
  });

  test('ignores a saved process id that now belongs to another program', async (t) => {
    const { adapter, project, state, dir } = setup(t);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'running.json'), JSON.stringify([{ id: 'project-web', pid: process.pid, started: '123' }]));
    await adapter.recover();
    const p = project(DEV);
    assert.equal((await state(p)).state, 'stopped');
    await adapter.stop(p);
    assert.equal(isAlive(process.pid), true);
  });

  test('shutdown stops every project', async (t) => {
    const { adapter, project, childPid } = setup(t);
    await adapter.start(project(DEV));
    const pid = await until(childPid);
    await adapter.shutdown();
    await until(() => !isAlive(pid), { what: 'the child process to end' });
  });

  test('forget deletes the saved output of a removed project', async (t) => {
    const { adapter, project, dir } = setup(t);
    await adapter.start(project('echo hi'));
    await until(() => existsSync(join(dir, 'logs', 'project-web.log')));
    adapter.forget('project-web');
    assert.equal(existsSync(join(dir, 'logs', 'project-web.log')), false);
    assert.deepEqual(adapter.history('project-web'), []);
  });
});
