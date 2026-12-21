import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createManager } from '../server/manager.js';
import { UserError } from '../server/errors.js';
import { tempDir, until } from './helpers.js';

const ITEMS = [
  { id: 'pg', kind: 'service', name: 'PostgreSQL', include: true },
  { id: 'agent', kind: 'service', name: 'pgAgent', requires: ['pg'], include: true },
  { id: 'mysql', kind: 'service', name: 'MySQL', include: false },
  { id: 'docker', kind: 'docker', name: 'Docker', include: true },
  { id: 'web', kind: 'project', name: 'Web', include: true },
  { id: 'code', kind: 'app', name: 'VS Code', include: true },
];

/** Stand-ins for the adapters that change state in memory and record the order of events. */
function setup({ running = [], fail = {}, items = ITEMS, containers = [], delayMs = 0, follow } = {}) {
  const state = new Map(items.map((i) => [i.id, running.includes(i.id) ? 'running' : 'stopped']));
  const events = [];
  const pause = () => new Promise((r) => setTimeout(r, delayMs));
  const adapter = {
    async status(list) { return new Map(list.map((i) => [i.id, { state: state.get(i.id) }])); },
    async start(i) {
      events.push(`start ${i.id}`); await pause();
      if (fail[i.id]) throw new UserError(fail[i.id]);
      state.set(i.id, 'running'); events.push(`started ${i.id}`);
    },
    async stop(i) {
      events.push(`stop ${i.id}`); await pause();
      if (fail[i.id]) throw new UserError(fail[i.id]);
      state.set(i.id, 'stopped'); events.push(`stopped ${i.id}`);
    },
  };
  const config = { error: null, items: () => items };
  const manager = createManager({
    config,
    adapters: { service: adapter, docker: { ...adapter, containers: () => containers, follow }, project: { ...adapter, history: () => ['earlier output'], shutdown: async () => events.push('shutdown') }, app: { ...adapter, forceStop: async (i) => { state.set(i.id, 'stopped'); events.push(`force ${i.id}`); } } },
    tailIntervalMs: 20,
  });
  const view = (id) => manager.list().find((i) => i.id === id);
  return { manager, events, state, view, adapter };
}
const only = (events, word) => events.filter((e) => e.startsWith(`${word} `)).map((e) => e.split(' ')[1]);

test('lists every tool with its state', async () => {
  const { manager, view } = setup({ running: ['pg'] });
  await manager.poll();
  assert.equal(view('pg').state, 'running');
  assert.equal(view('mysql').state, 'stopped');
  assert.equal(manager.list().length, 6);
});

test('starting pgAgent starts PostgreSQL first and waits for it', async () => {
  const { manager, events } = setup();
  await manager.start('agent');
  assert.deepEqual(events, ['start pg', 'started pg', 'start agent', 'started agent']);
});

test('starting pgAgent leaves a running PostgreSQL alone', async () => {
  const { manager, events } = setup({ running: ['pg'] });
  await manager.start('agent');
  assert.deepEqual(events, ['start agent', 'started agent']);
});

test('stopping PostgreSQL stops pgAgent first', async () => {
  const { manager, events } = setup({ running: ['pg', 'agent'] });
  await manager.stop('pg');
  assert.deepEqual(events, ['stop agent', 'stopped agent', 'stop pg', 'stopped pg']);
});

test('restart of PostgreSQL brings pgAgent back as well', async () => {
  const { manager, events, view } = setup({ running: ['pg', 'agent'] });
  await manager.restart('pg');
  assert.deepEqual(only(events, 'stopped'), ['agent', 'pg']);
  assert.deepEqual(only(events, 'started'), ['pg', 'agent']);
  assert.equal(view('agent').state, 'running');
});

test('Start all covers ticked tools only: services, Docker, projects, then apps', async () => {
  const { manager, events, view } = setup({ delayMs: 5 });
  const result = await manager.startAll();
  assert.deepEqual(only(events, 'started'), ['pg', 'agent', 'docker', 'web', 'code']);
  assert.equal(view('mysql').state, 'stopped');
  assert.deepEqual(result.failed, []);
  assert.equal(result.done.length, 5);
});

test('Start all skips what is already running', async () => {
  const { manager, events } = setup({ running: ['pg', 'docker'] });
  await manager.startAll();
  assert.deepEqual(only(events, 'start'), ['agent', 'web', 'code']);
});

test('Stop all goes in the opposite order', async () => {
  const { manager, events } = setup({ running: ITEMS.map((i) => i.id) });
  await manager.stopAll();
  assert.deepEqual(only(events, 'stopped'), ['code', 'web', 'docker', 'agent', 'pg']);
});

test('one failure does not stop the rest, and is reported', async () => {
  const { manager, view } = setup({ fail: { docker: 'No disk space' } });
  const result = await manager.startAll();
  assert.deepEqual(result.failed, [{ id: 'docker', name: 'Docker', error: 'No disk space' }]);
  assert.equal(view('code').state, 'running');
});

test('a failed start shows as failed with the reason until the next try', async () => {
  const fail = { pg: 'Data folder is damaged' };
  const { manager, view } = setup({ fail });
  await assert.rejects(manager.start('pg'), /damaged/);
  assert.deepEqual([view('pg').state, view('pg').detail], ['failed', 'Data folder is damaged']);
  delete fail.pg;
  await manager.start('pg');
  assert.deepEqual([view('pg').state, view('pg').detail], ['running', undefined]);
});

test('a failed stop keeps showing running, with the reason', async () => {
  const { manager, view } = setup({ running: ['mysql'], fail: { mysql: 'Refused' } });
  await assert.rejects(manager.stop('mysql'), /Refused/);
  assert.deepEqual([view('mysql').state, view('mysql').detail], ['running', 'Refused']);
});

test('shows starting while it works, and joins a second identical request', async () => {
  const { manager, events, view } = setup({ delayMs: 40 });
  const first = manager.start('mysql');
  const second = manager.start('mysql');
  await until(() => events.length === 1);
  assert.equal(view('mysql').state, 'starting');
  await assert.rejects(manager.stop('mysql'), /still starting/);
  await Promise.all([first, second]);
  assert.deepEqual(events, ['start mysql', 'started mysql']);
});

test('an app that stays open can be force stopped', async () => {
  const { manager, adapter, view, events } = setup({ running: ['code'] });
  adapter.stop = async () => ({ stillOpen: true });
  const m = createManagerWithApp(adapter);
  await m.stop('code');
  const v = m.list()[0];
  assert.equal(v.state, 'running');
  assert.equal(v.canForceStop, true);
  assert.match(v.detail, /save/i);
  await assert.rejects(m.restart('code'), /still open/);
  await m.forceStop('code');
  assert.equal(m.list()[0].state, 'stopped');
  assert.ok(!m.list()[0].canForceStop);

  function createManagerWithApp(app) {
    let open = true;
    return createManager({
      config: { error: null, items: () => [ITEMS[5]] },
      adapters: { app: { ...app, status: async () => new Map([['code', { state: open ? 'running' : 'stopped' }]]), forceStop: async () => { open = false; } } },
    });
  }
});

test('only apps can be force stopped', async () => {
  await assert.rejects(setup({ running: ['pg'] }).manager.forceStop('pg'), /not available/i);
});

test('unknown tools are refused with 404', async () => {
  const { manager } = setup();
  await assert.rejects(manager.start('nope'), { status: 404 });
  await assert.rejects(manager.watchLogs('nope', () => {}), { status: 404 });
});

test('tells listeners about changes, and only about changes', async () => {
  const { manager, state } = setup();
  await manager.poll();
  let count = 0;
  const off = manager.onChange(() => { count++; });
  await manager.poll();
  assert.equal(count, 0);
  state.set('pg', 'running');
  await manager.poll();
  assert.equal(count, 1);
  off();
  state.set('pg', 'stopped');
  await manager.poll();
  assert.equal(count, 1);
});

test('one adapter failing does not hide the other tools', async () => {
  const { manager, view, adapter } = setup({ running: ['web'] });
  const broken = createManager({
    config: { error: null, items: () => [ITEMS[0], ITEMS[4]] },
    adapters: { service: { ...adapter, status: async () => { throw new Error('boom'); } }, project: { ...adapter, history: () => [] } },
  });
  await broken.poll();
  assert.deepEqual(broken.list().map((i) => i.state), ['unavailable', 'running']);
  assert.ok(manager && view);
});

test('writes what it did, and changes made elsewhere, to the tool log', async () => {
  const { manager, state } = setup();
  await manager.start('mysql');
  state.set('mysql', 'stopped');
  await manager.poll();
  const { lines, stop } = await manager.watchLogs('mysql', () => {});
  stop();
  const texts = lines.filter((l) => l.stream === 'panel').map((l) => l.text);
  assert.deepEqual(texts, ['Starting', 'Started', 'Stopped outside the panel']);
});

test('follows a service log only while someone is watching', async (t) => {
  const file = join(tempDir(t), 'db.log');
  writeFileSync(file, 'old line\n');
  const { manager } = setup({ items: [{ id: 'db', kind: 'service', name: 'DB', log: { file } }] });
  const seen = [];
  const watch = await manager.watchLogs('db', (lines) => seen.push(...lines.map((l) => l.text)));
  assert.deepEqual(watch.lines.map((l) => l.text), ['old line']);
  appendFileSync(file, 'live\n');
  await until(() => seen.includes('live'));
  watch.stop();
  appendFileSync(file, 'while away\n');
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(seen, ['live']);
  const again = await manager.watchLogs('db', () => {});
  t.after(() => again.stop());
  await until(async () => again.lines.length === 3);
  assert.deepEqual(again.lines.map((l) => l.text), ['old line', 'live', 'while away']);
});

test('project logs begin with the output saved earlier', async () => {
  const { manager } = setup();
  manager.log('web', 'new output', 'out');
  const { lines } = await manager.watchLogs('web', () => {});
  assert.deepEqual(lines.map((l) => l.text), ['earlier output', 'new output']);
});

test('lists containers and picks their logs up again after a restart', async () => {
  const container = { item: { id: 'container:web', kind: 'container', name: 'web', group: 'Containers', containerId: 'abc' }, status: { state: 'running' } };
  const follows = [];
  const { manager, view } = setup({ running: ['docker'], containers: [container], follow: (item, options) => { follows.push(options); return { stop: () => options.onEnd() }; } });
  await manager.poll();
  assert.equal(view('container:web').state, 'running');
  const seen = [];
  const watch = await manager.watchLogs('container:web', (lines) => seen.push(...lines.map((l) => l.text)));
  follows[0].onLine('hello', 'out');
  assert.deepEqual(seen, ['hello']);
  assert.equal(follows[0].since, undefined);
  follows[0].onEnd();
  await manager.poll();
  assert.equal(follows.length, 2);
  assert.match(follows[1].since, /^\d{4}-/);
  watch.stop();
  await manager.poll();
  assert.equal(follows.length, 2);
});

test('shutdown stops projects and nothing else', async () => {
  const { manager, events } = setup({ running: ITEMS.map((i) => i.id) });
  await manager.shutdown();
  assert.deepEqual(events, ['shutdown']);
});
