import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { until } from './helpers.js';
import { createEngineAdapter, ENGINES } from '../server/adapters/engine.js';

const item = { id: 'podman', kind: 'podman', name: 'Podman' };
const container = (fields = {}) => ({
  Id: 'abc123', Names: ['/web'], Image: 'nginx:1', State: 'running', Status: 'Up 2 hours', Labels: {},
  Ports: [{ PrivatePort: 80, PublicPort: 8080, Type: 'tcp' }, { PrivatePort: 80, PublicPort: 8080, Type: 'tcp' }, { PrivatePort: 53, Type: 'udp' }], ...fields,
});
const frame = (stream, text) => {
  const body = Buffer.from(text);
  const head = Buffer.alloc(8);
  head[0] = stream;
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body]);
};
const OK = { code: 0, stdout: '', stderr: '' };
let pipeNumber = 0;

/** A real HTTP server on a real named pipe, standing in for the engine. */
async function engineOn(t, handle, { ran = OK, installed = true } = {}) {
  const pipe = `switchyard-test-${process.pid}-${++pipeNumber}`;
  const asked = [];
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    handle(req, res);
  });
  await new Promise((r) => server.listen(`\\\\.\\pipe\\${pipe}`, r));
  const close = () => new Promise((r) => { server.close(r); server.closeAllConnections(); });
  t.after(() => server.listening && close());
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, ...args].join(' '));
    return file === 'where.exe' ? { ...OK, code: installed ? 0 : 1 } : ran;
  };
  const adapter = createEngineAdapter({ run, engine: { ...ENGINES.podman, pipes: new RegExp(`^${pipe}$`) }, answerMs: 300 });
  return { adapter, asked, calls, close, status: async () => (await adapter.status([item])).get('podman') };
}
const json = (value, status = 200) => (_req, res) => { res.writeHead(status); res.end(JSON.stringify(value)); };
const one = async (t, fields) => {
  const { adapter, status } = await engineOn(t, json([container(fields)]));
  await status();
  return adapter.containers()[0];
};

test('is stopped, with no containers, when the engine is off', async (t) => {
  const { adapter, close, status } = await engineOn(t, json([container()]));
  assert.equal((await status()).state, 'running');
  assert.equal(adapter.containers().length, 1);
  await close();
  assert.equal((await status()).state, 'stopped');
  assert.deepEqual(adapter.containers(), []);
});

test('is unavailable when it is not installed', async (t) => {
  const { close, status } = await engineOn(t, json([]), { installed: false });
  await close();
  assert.deepEqual(await status(), { state: 'unavailable', detail: 'Not installed' });
});

test('reading the state launches no programs while the engine runs', async (t) => {
  const { status, calls, asked } = await engineOn(t, json([]));
  await status();
  assert.deepEqual(calls, []);
  assert.deepEqual(asked, ['GET /containers/json?all=1']);
});

test('lists a container with its image and ports, without repeats', async (t) => {
  const { item: web, status } = await one(t);
  assert.equal(web.id, 'container:podman:web');
  assert.deepEqual([web.kind, web.name, web.engine, web.group, web.image, web.ports], ['container', 'web', 'podman', 'Podman', 'nginx:1', [{ host: 8080, inside: 80 }]]);
  assert.deepEqual([status.state, status.detail], ['running', 'Up 2 hours']);
});

for (const [name, fields, state, detail] of [
  ['one that finished normally as stopped', { State: 'exited', Status: 'Exited (0) 6 days ago' }, 'stopped', 'Finished 6 days ago'],
  ['one that crashed as failed', { State: 'exited', Status: 'Exited (1) 3 minutes ago' }, 'failed', 'Ended with error code 1, 3 minutes ago'],
  ['one that was told to stop as stopped', { State: 'exited', Status: 'Exited (143) 2 hours ago' }, 'stopped', 'Stopped 2 hours ago'],
  ['one that had to be killed as stopped', { State: 'exited', Status: 'Exited (137) 2 hours ago' }, 'stopped', 'Stopped 2 hours ago'],
  ['a new one as stopped', { State: 'created', Status: 'Created' }, 'stopped', 'Created'],
  ['a restarting one as starting', { State: 'restarting', Status: 'Restarting (1) 5 seconds ago' }, 'starting', 'Restarting (1) 5 seconds ago'],
  ['a dead one as failed', { State: 'dead', Status: 'Dead' }, 'failed', 'Dead'],
]) {
  test(`shows ${name}`, async (t) => {
    const { status } = await one(t, fields);
    assert.deepEqual([status.state, status.detail], [state, detail]);
  });
}

test('reads health from either engine', async (t) => {
  assert.equal((await one(t, { Health: { Status: 'healthy' } })).status.health, 'healthy');
  assert.equal((await one(t, { Status: 'Up 1 minute (unhealthy)' })).status.health, 'unhealthy');
  assert.equal((await one(t, { Status: 'Up 1 second (health: starting)' })).status.health, 'starting');
  assert.equal((await one(t, {})).status.health, null);
});

test('reads the compose project a container belongs to and what it waits for', async (t) => {
  const { item: web } = await one(t, { Labels: {
    'com.docker.compose.project': 'shop', 'com.docker.compose.service': 'web',
    'com.docker.compose.depends_on': 'db:service_healthy:false,setup:service_completed_successfully:true',
  } });
  assert.deepEqual([web.project, web.service], ['shop', 'web']);
  assert.deepEqual(web.dependsOn, [{ service: 'db', condition: 'service_healthy' }, { service: 'setup', condition: 'service_completed_successfully' }]);
});

test('a slow engine keeps its last known state', async (t) => {
  let slow = false;
  const { adapter, status } = await engineOn(t, (req, res) => { if (!slow) json([container()])(req, res); });
  await status();
  slow = true;
  const answer = await status();
  assert.equal(answer.state, 'running');
  assert.match(answer.detail, /not answering/);
  assert.equal(adapter.containers().length, 1);
});

test('an engine that is up but not ready is not called running', async (t) => {
  const { status } = await engineOn(t, json({ message: 'starting' }, 500));
  const answer = await status();
  assert.equal(answer.state, 'stopped');
  assert.match(answer.detail, /not ready/);
});

test('starts and stops containers directly, and the engine with its own command', async (t) => {
  const { adapter, asked, calls, status } = await engineOn(t, (req, res) => (
    req.method === 'POST' ? res.writeHead(req.url.endsWith('stop') ? 304 : 204).end() : json([container()])(req, res)));
  await status();
  const { item: web } = adapter.containers()[0];
  await adapter.start(web); await adapter.stop(web); await adapter.start(item); await adapter.stop(item);
  assert.deepEqual(asked.slice(1), ['POST /containers/abc123/start', 'POST /containers/abc123/stop']);
  assert.deepEqual(calls, ['podman.exe machine start', 'podman.exe machine stop']);
});

test('Docker Desktop is controlled with its own command', async () => {
  const calls = [];
  const adapter = createEngineAdapter({ run: async (...a) => { calls.push(a.slice(0, 2).flat().join(' ')); return OK; }, engine: ENGINES.docker });
  await adapter.start({ kind: 'docker' });
  await adapter.stop({ kind: 'docker' });
  assert.deepEqual(calls, ['docker.exe desktop start', 'docker.exe desktop stop']);
});

test('passes on the reason the engine gives', async (t) => {
  const { adapter, status } = await engineOn(t, (req, res) => (
    req.method === 'POST' ? json({ message: 'port is already allocated' }, 500)(req, res) : json([container()])(req, res)));
  await status();
  await assert.rejects(adapter.start(adapter.containers()[0].item), /port is already allocated/);
});

test('says where to look when the engine does not start in time', async (t) => {
  const { adapter } = await engineOn(t, json([]), { ran: { code: -1, stdout: '', stderr: '', timedOut: true } });
  await assert.rejects(adapter.start(item), /Podman did not start within \d+ seconds/);
});

async function follow(t, write, options = {}) {
  const { adapter, asked, status } = await engineOn(t, (req, res) => (req.url.includes('/logs') ? write(res) : json([container()])(req, res)));
  await status();
  const lines = [];
  const state = { ended: 0 };
  const handle = adapter.follow(adapter.containers()[0].item, { onLine: (...line) => lines.push(line), onEnd: () => { state.ended++; }, ...options });
  return { lines, state, handle, asked };
}

test('splits the log into output and errors, even when frames arrive in pieces', async (t) => {
  const all = Buffer.concat([frame(1, 'one\ntw'), frame(2, 'bad\n'), frame(1, 'o ✓\n')]);
  const { lines, state, handle, asked } = await follow(t, async (res) => {
    for (const byte of all) { res.write(Buffer.from([byte])); await new Promise(setImmediate); }
  });
  await until(() => lines.length === 3);
  assert.deepEqual(lines, [['one', 'out'], ['bad', 'err'], ['two ✓', 'out']]);
  assert.equal(asked[1], 'GET /containers/abc123/logs?follow=1&stdout=1&stderr=1&tail=500');
  handle.stop();
  await until(() => state.ended === 1);
});

test('reads the plain log of a container with a terminal', async (t) => {
  const { lines, state } = await follow(t, (res) => res.end('hello\nworld\n'));
  await until(() => state.ended === 1);
  assert.deepEqual(lines, [['hello', 'out'], ['world', 'out']]);
});

test('continues a log from a time, and can pass on when each line was written', async (t) => {
  const { lines, asked } = await follow(t, (res) => res.end(frame(1, '2026-12-22T04:00:00.5Z hi there\n')), { since: '2026-12-22T04:00:00.000Z', times: true });
  await until(() => lines.length === 1);
  assert.deepEqual(lines, [['hi there', 'out', '2026-12-22T04:00:00.5Z']]);
  assert.match(asked[1], /since=1797912000\.000&timestamps=1$/);
});

test('reads usage of running containers only, and leaves out one that does not answer', async (t) => {
  const stats = { cpu_stats: { cpu_usage: { total_usage: 7 } }, memory_stats: { usage: 100, stats: { inactive_file: 30 } }, networks: { eth0: { rx_bytes: 1, tx_bytes: 2 }, eth1: { rx_bytes: 10, tx_bytes: 20 } } };
  const { adapter, asked, status } = await engineOn(t, (req, res) => {
    if (req.url.startsWith('/containers/json')) return json([container(), container({ Id: 'gone', Names: ['/gone'] }), container({ Id: 'off', Names: ['/off'], State: 'exited', Status: 'Exited (0) 1 day ago' })])(req, res);
    return json(req.url.includes('gone') ? {} : stats, req.url.includes('gone') ? 404 : 200)(req, res);
  });
  await status();
  assert.deepEqual([...await adapter.usage()], [['container:podman:web', { cpuNs: 7, memory: 70, rx: 11, tx: 22 }]]);
  assert.ok(!asked.some((a) => a.includes('/off/')));
});

test('knows the pipes of any Podman machine and of Docker Desktop, but not each other\'s', () => {
  for (const name of ['podman-machine-default', 'podman-work']) assert.ok(ENGINES.podman.pipes.test(name));
  for (const name of ['docker_engine', 'dockerDesktopLinuxEngine']) assert.ok(!ENGINES.podman.pipes.test(name));
  assert.ok(ENGINES.docker.pipes.test('dockerDesktopLinuxEngine'));
  assert.ok(!ENGINES.docker.pipes.test('docker_engine')); // Podman answers on this one too
});

test('uses the program where it was found, even when it is not on PATH', async (t) => {
  const { adapter, calls, close } = await engineOn(t, json([]));
  await close();
  await adapter.status([{ ...item, exe: 'D:\\Podman\\podman.exe' }]);
  await adapter.start(item);
  assert.deepEqual(calls, ['D:\\Podman\\podman.exe machine start']);
});
