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
function setup({ running = [], fail = {}, items = ITEMS, containers = [], delayMs = 0, follow, ticked = [] } = {}) {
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
  const config = { error: null, items: () => items, ticked: (id) => ticked.includes(id), tickedGroups: () => ticked };
  const dockerAdapter = { ...adapter, containers: () => containers, follow };
  const manager = createManager({
    config,
    gatherMs: 30,
    adapters: { service: adapter, docker: dockerAdapter, project: { ...adapter, history: () => ['earlier output'], shutdown: async () => events.push('shutdown') }, app: { ...adapter, forceStop: async (i) => { state.set(i.id, 'stopped'); events.push(`force ${i.id}`); } } },
    tailIntervalMs: 20,
  });
  const view = (id) => manager.list().find((i) => i.id === id);
  return { manager, events, state, view, adapter, dockerAdapter };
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

test('an app that stays open without a window is said to run in the background', async () => {
  const app = {
    status: async (items) => new Map(items.map((i) => [i.id, { state: 'running' }])),
    stop: async () => ({ stillOpen: true, background: true }),
  };
  const item = { id: 'code', kind: 'app', name: 'Code', include: true };
  const m = createManager({ config: { items: () => [item], ticked: () => false, tickedGroups: () => [] }, adapters: { app } });
  await m.stop('code');
  const v = m.list()[0];
  assert.match(v.detail, /running in the background/);
  assert.doesNotMatch(v.detail, /save/i);
  assert.equal(v.canForceStop, true);
  const { failed } = await m.stopAll();
  assert.match(failed[0].error, /running in the background/);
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
  const container = { item: { id: 'container:web', kind: 'container', name: 'web', group: 'Docker', engine: 'docker', containerId: 'abc' }, status: { state: 'running' } };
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

/** Two containers of one compose project that react to start and stop. */
function withShop(options = {}) {
  const make = (service, state, exitCode) => ({
    item: { id: `container:docker:${service}`, kind: 'container', name: service, service, group: 'Docker', engine: 'docker', project: 'shop', dependsOn: service === 'web' ? [{ service: 'db', condition: 'service_started' }] : [] },
    status: { state, exitCode },
  });
  const containers = [make('web', options.web ?? 'stopped'), make('db', options.db ?? 'stopped'), make('setup', 'stopped', 0)];
  const context = setup({ running: options.engine === false ? [] : ['docker'], items: ITEMS.filter((i) => i.id === 'docker').map((i) => ({ ...i, include: false })), containers, ...options });
  const adapter = context.adapter;
  const { start, stop } = adapter;
  const change = (fn, state) => async (item) => { await fn(item); const c = containers.find((x) => x.item.id === item.id); if (c) c.status = { state }; };
  Object.assign(context.dockerAdapter, { start: change(start, 'running'), stop: change(stop, 'stopped') });
  return { ...context, containers };
}
const SHOP = 'group:docker:shop';

test('a compose project is one tool that starts its containers in order', async () => {
  const { manager, events, view } = withShop();
  await manager.poll();
  assert.deepEqual([view(SHOP).kind, view(SHOP).state, view(SHOP).members.length], ['group', 'stopped', 3]);
  await manager.start(SHOP);
  assert.ok(events.indexOf('started container:docker:db') < events.indexOf('start container:docker:web'));
  assert.deepEqual([view(SHOP).state, view(SHOP).detail], ['running', '3 of 3 running']);
});

test('restarting a group leaves finished setup containers alone', async () => {
  const { manager, events } = withShop({ web: 'running', db: 'running' });
  await manager.restart(SHOP);
  assert.deepEqual(only(events, 'stopped').concat(only(events, 'started')).map((id) => id.split(':')[2]), ['web', 'db', 'db', 'web']);
});

test('a group shows why part of it did not start, until the next try', async () => {
  const { manager, view } = withShop({ fail: { 'container:docker:db': 'port is taken' } });
  await assert.rejects(manager.start(SHOP), /db: port is taken/);
  assert.match(view(SHOP).detail, /db: port is taken[^]*web/);
  assert.equal(view(SHOP).problem, true);
});

test('Start all and Stop all touch ticked groups only', async () => {
  const unticked = withShop();
  await unticked.manager.startAll();
  assert.deepEqual(unticked.events, []);
  const { manager, events } = withShop({ ticked: [SHOP] });
  assert.deepEqual((await manager.startAll()).done, ['shop']);
  assert.equal(only(events, 'started').length, 3);
  assert.deepEqual((await manager.stopAll()).done, ['shop']);
});

test('Start all leaves a complete group alone, but not one with a stopped container', async () => {
  const complete = withShop({ ticked: [SHOP], web: 'running', db: 'running' });
  await complete.manager.startAll();
  assert.deepEqual(complete.events, []);
  const partial = withShop({ ticked: [SHOP], db: 'running' });
  await partial.manager.startAll();
  assert.ok(only(partial.events, 'started').includes('container:docker:web'));
});

test('Start all says so when a ticked group cannot start because its engine is off', async () => {
  const { manager } = withShop({ ticked: [SHOP], engine: false, containers: [] });
  assert.deepEqual((await manager.startAll()).failed, [{ id: SHOP, name: 'shop', error: 'Docker is not running, so its containers were not started.' }]);
});

test('a group log mixes its containers in time order and picks up restarted ones', async () => {
  const feeds = {};
  const { manager, containers } = withShop({ web: 'running', db: 'running', follow: (item, options) => { feeds[item.name] = options; return { stop: () => options.onEnd() }; } });
  await manager.poll();
  const seen = [];
  const watch = await manager.watchLogs(SHOP, (lines) => seen.push(...lines.filter((l) => l.stream !== 'panel').map((l) => l.text)));
  feeds.web.onLine('second', 'out', '2026-01-01T00:00:02Z');
  feeds.db.onLine('first', 'out', '2026-01-01T00:00:01Z');
  await until(() => seen.length === 2);
  assert.deepEqual(seen, ['db | first', 'web | second']);
  const old = feeds.db;
  old.onEnd();
  containers[1].status = { state: 'stopped' };
  await manager.poll();
  assert.equal(feeds.db, old);
  containers[1].status = { state: 'running' };
  await manager.poll();
  assert.notEqual(feeds.db, old);
  assert.ok(feeds.db.since);
  watch.stop();
});
