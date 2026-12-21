import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { until } from './helpers.js';
import { createDockerAdapter } from '../server/adapters/docker.js';

const docker = { id: 'docker', kind: 'docker', name: 'Docker Desktop' };
const row = (fields) => JSON.stringify({ ID: 'abc123', Names: 'web', Image: 'nginx:1', State: 'running', Status: 'Up 2 hours', Ports: '0.0.0.0:8080->80/tcp, [::]:8080->80/tcp', Labels: '', ...fields });
const OFF = { code: 1, stdout: '', stderr: 'failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine' };

function setup(ps, other = { code: 0, stdout: '', stderr: '' }) {
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, ...args].join(' '));
    return args[0] === 'ps' ? (typeof ps === 'string' ? { code: 0, stdout: ps, stderr: '' } : ps) : other;
  };
  return { calls, adapter: createDockerAdapter({ run }) };
}
const engine = async (adapter) => (await adapter.status([docker])).get('docker').state;

test('is stopped when the engine cannot be reached, with no containers', async () => {
  const { adapter } = setup(OFF);
  assert.equal(await engine(adapter), 'stopped');
  assert.deepEqual(adapter.containers(), []);
});

test('is unavailable when docker.exe is missing', async () => {
  assert.equal(await engine(setup({ code: -1, missing: true, stdout: '', stderr: '' }).adapter), 'unavailable');
});

test('lists containers with their state, image and ports', async () => {
  const { adapter } = setup([row({}), row({ ID: 'def', Names: 'db', State: 'exited', Status: 'Exited (1) 3 minutes ago', Ports: '' })].join('\n') + '\n');
  assert.equal(await engine(adapter), 'running');
  const [web, db] = adapter.containers();
  assert.deepEqual([web.item.id, web.item.name, web.item.kind, web.item.image, web.item.port, web.status.state], ['container:web', 'web', 'container', 'nginx:1', 8080, 'running']);
  assert.deepEqual([db.item.port, db.status.state, db.status.detail], [null, 'stopped', 'Exited (1) 3 minutes ago']);
});

for (const [state, expected] of [['restarting', 'starting'], ['paused', 'running'], ['created', 'stopped'], ['removing', 'stopping'], ['dead', 'failed']]) {
  test(`shows a ${state} container as ${expected}`, async () => {
    const { adapter } = setup(row({ State: state }));
    await adapter.status([docker]);
    assert.equal(adapter.containers()[0].status.state, expected);
  });
}

test('forgets containers when Docker stops', async () => {
  const answers = [{ code: 0, stdout: row({}), stderr: '' }, OFF];
  const adapter = createDockerAdapter({ run: async () => answers.shift() });
  await adapter.status([docker]);
  assert.equal(adapter.containers().length, 1);
  await adapter.status([docker]);
  assert.equal(adapter.containers().length, 0);
});

test('controls containers by their Docker id and Docker Desktop by its own command', async () => {
  const { adapter, calls } = setup(row({}));
  await adapter.status([docker]);
  const { item } = adapter.containers()[0];
  await adapter.start(item); await adapter.stop(item); await adapter.start(docker); await adapter.stop(docker);
  assert.deepEqual(calls.slice(1), ['docker.exe start abc123', 'docker.exe stop abc123', 'docker.exe desktop start', 'docker.exe desktop stop']);
});

test('passes on the reason Docker gives', async () => {
  const { adapter } = setup(row({}), { code: 1, stdout: '', stderr: 'Error response from daemon: port is already allocated\nError: failed to start containers: abc123\n' });
  await adapter.status([docker]);
  await assert.rejects(adapter.start(adapter.containers()[0].item), /port is already allocated/);
});

test('follows container logs line by line until told to stop', async () => {
  const asked = [];
  const script = 'process.stdout.write("one\\ntw"); setTimeout(() => process.stdout.write("o\\n"), 50); process.stderr.write("bad\\n"); setInterval(() => {}, 1000)';
  const adapter = createDockerAdapter({
    run: async () => ({ code: 0, stdout: row({}), stderr: '' }),
    spawn: (file, args, options) => { asked.push([file, ...args].join(' ')); return spawn(process.execPath, ['-e', script], options); },
  });
  await adapter.status([docker]);
  const lines = [];
  let ended = false;
  const follower = adapter.follow(adapter.containers()[0].item, { onLine: (text, stream) => lines.push([text, stream]), onEnd: () => { ended = true; } });
  await until(() => lines.length === 3);
  assert.deepEqual(lines.filter((l) => l[1] === 'out'), [['one', 'out'], ['two', 'out']]);
  assert.deepEqual(lines.filter((l) => l[1] === 'err'), [['bad', 'err']]);
  assert.deepEqual(asked, ['docker.exe logs --follow --tail 500 abc123']);
  follower.stop();
  await until(() => ended);
});

test('when Docker is slow to answer, keeps the last known state instead of calling it stopped', async () => {
  const limits = [];
  const answers = [{ code: 0, stdout: row({}), stderr: '' }, { code: -1, stdout: '', stderr: '', timedOut: true }, OFF];
  const adapter = createDockerAdapter({ run: async (_file, _args, { timeoutMs }) => { limits.push(timeoutMs); return answers.shift(); } });
  await adapter.status([docker]);
  const slow = (await adapter.status([docker])).get('docker');
  assert.equal(slow.state, 'running');
  assert.match(slow.detail, /not answering/);
  assert.equal(adapter.containers().length, 1);
  assert.equal(await engine(adapter), 'stopped');
  assert.ok(limits.every((ms) => ms <= 2500), 'a slow Docker must not hold up the other tools');
});
