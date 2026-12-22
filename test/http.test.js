import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createPanelServer } from '../server/http.js';
import { createConfig } from '../server/config.js';
import { createManager } from '../server/manager.js';
import { tempDir, until } from './helpers.js';

const token = 'test-token-0123456789';
const TOOLS = JSON.parse(readFileSync(new URL('./fixtures/tools.json', import.meta.url), 'utf8')).items;
const publicDir = fileURLToPath(new URL('../public/', import.meta.url));

async function setup(t, { tools = TOOLS, extra = {} } = {}) {
  const dir = tempDir(t);
  const state = new Map();
  const calls = [];
  const adapter = {
    status: async (items) => new Map(items.map((i) => [i.id, { state: state.get(i.id) ?? 'stopped' }])),
    start: async (i) => { calls.push(`start ${i.id}`); state.set(i.id, 'running'); },
    stop: async (i) => { calls.push(`stop ${i.id}`); state.set(i.id, 'stopped'); },
    history: () => [], forget: (id) => calls.push(`forget ${id}`), shutdown: async () => {},
  };
  const config = createConfig({ tools: () => tools, userPath: join(dir, 'data', 'config.json') });
  const manager = createManager({ config, adapters: { service: adapter, docker: adapter, podman: adapter, project: adapter, app: adapter } });
  let shutdowns = 0;
  const server = createPanelServer({ manager, config, token, publicDir, pollMs: 25, usageMs: 25, onShutdown: () => { shutdowns++; }, ...(typeof extra === 'function' ? extra(config) : extra) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  t.after(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });

  function request(method, path, { body, headers = {}, raw } = {}) {
    return new Promise((resolve, reject) => {
      const all = { host: `localhost:${port}`, 'x-panel-token': token, ...(method === 'GET' ? {} : { origin: `http://localhost:${port}` }), ...headers };
      for (const key of Object.keys(all)) if (all[key] === null) delete all[key];
      const req = http.request({ host: '127.0.0.1', port, method, path, headers: all }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { text += c; });
        res.on('end', () => {
          let json;
          try { json = JSON.parse(text); } catch { /* not JSON */ }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      });
      req.on('error', reject);
      req.end(raw ?? (body === undefined ? undefined : JSON.stringify(body)));
    });
  }
  function stream(path) {
    const messages = [];
    const req = http.get({ host: '127.0.0.1', port, path, headers: { host: `localhost:${port}`, 'x-panel-token': token } }, (res) => {
      let partial = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        const lines = (partial + c).split('\n');
        partial = lines.pop();
        for (const line of lines) if (line) messages.push(JSON.parse(line));
      });
      res.on('error', () => {});
    });
    req.on('error', () => {});
    return { messages, close: () => req.destroy() };
  }
  return { dir, port, request, stream, state, calls, manager, shutdowns: () => shutdowns };
}

test('the page carries the token and strict browser rules, and allows no other site to read it', async (t) => {
  const { request } = await setup(t);
  const res = await request('GET', '/', { headers: { 'x-panel-token': null } });
  assert.equal(res.status, 200);
  assert.ok(res.text.includes(token));
  assert.match(res.headers['content-security-policy'], /default-src 'none'/);
  assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['access-control-allow-origin'], undefined);
});

test('refuses a disguised host everywhere, including the page that holds the token', async (t) => {
  const { request, calls } = await setup(t);
  for (const [method, path] of [['GET', '/'], ['GET', '/api/state'], ['GET', '/api/ping'], ['POST', '/api/items/mysql/start']]) {
    const res = await request(method, path, { headers: { host: 'evil.example' } });
    assert.equal(res.status, 403, path);
    assert.ok(!res.text.includes(token));
  }
  assert.deepEqual(calls, []);
});

test('refuses changes without the token or from another site', async (t) => {
  const { request, calls } = await setup(t);
  assert.equal((await request('POST', '/api/items/mysql/start', { headers: { 'x-panel-token': null } })).status, 401);
  assert.equal((await request('POST', '/api/items/mysql/start', { headers: { origin: 'http://localhost:3000' } })).status, 403);
  assert.equal((await request('GET', '/api/state', { headers: { 'x-panel-token': 'nope' } })).status, 401);
  assert.equal((await request('OPTIONS', '/api/items/mysql/start', { headers: { origin: 'http://localhost:3000' } })).status, 403);
  assert.deepEqual(calls, []);
});

test('serves only its own files', async (t) => {
  const { request } = await setup(t);
  assert.equal((await request('GET', '/style.css')).status, 200);
  assert.match((await request('GET', '/app.js')).headers['content-type'], /javascript/);
  for (const path of ['/../package.json', '/..%2fpackage.json', '/config.default.json', '/api/nope', '/%']) {
    assert.equal((await request('GET', path)).status, 404, path);
  }
});

test('starts and stops a tool', async (t) => {
  const { request, calls } = await setup(t);
  assert.equal((await request('POST', '/api/items/mysql/start')).status, 200);
  const state = (await request('GET', '/api/state')).json;
  assert.equal(state.items.find((i) => i.id === 'mysql').state, 'running');
  assert.equal((await request('POST', '/api/items/mysql/stop')).status, 200);
  assert.deepEqual(calls, ['start mysql', 'stop mysql']);
});

test('answers unknown tools and actions with 404', async (t) => {
  const { request } = await setup(t);
  assert.equal((await request('POST', '/api/items/nope/start')).status, 404);
  assert.equal((await request('POST', '/api/items/mysql/explode')).status, 404);
  assert.equal((await request('POST', '/api/items/__proto__/start')).status, 404);
});

test('Start all and Stop all report what happened', async (t) => {
  const { request } = await setup(t);
  const started = await request('POST', '/api/start-all');
  assert.deepEqual(started.json.done.sort(), ['MongoDB', 'PostgreSQL 15', 'pgAgent']);
  assert.deepEqual(started.json.failed, []);
  assert.equal((await request('POST', '/api/stop-all')).json.done.length, 3);
});

test('saves the Start all tick', async (t) => {
  const { request } = await setup(t);
  assert.equal((await request('PUT', '/api/items/docker/include', { body: { include: true } })).status, 200);
  assert.equal((await request('GET', '/api/state')).json.items.find((i) => i.id === 'docker').include, true);
});

test('creates, edits and removes a project', async (t) => {
  const { request, dir, calls } = await setup(t);
  const made = await request('POST', '/api/projects', { body: { name: 'Web', folder: dir, command: 'npm run dev' } });
  assert.equal(made.status, 201);
  const { id } = made.json;
  assert.equal((await request('PUT', `/api/projects/${id}`, { body: { name: 'Web', folder: dir, command: 'npm start', port: 3000 } })).status, 200);
  const item = (await request('GET', '/api/state')).json.items.find((i) => i.id === id);
  assert.deepEqual([item.command, item.port], ['npm start', 3000]);

  await request('POST', `/api/items/${id}/start`);
  const refused = await request('DELETE', `/api/projects/${id}`);
  assert.equal(refused.status, 409);
  assert.match(refused.json.error, /Stop/);
  await request('POST', `/api/items/${id}/stop`);
  assert.equal((await request('DELETE', `/api/projects/${id}`)).status, 200);
  assert.ok(calls.includes(`forget ${id}`));
});

test('explains bad input', async (t) => {
  const { request } = await setup(t);
  const bad = await request('POST', '/api/projects', { body: { name: '', folder: 'x', command: 'x' } });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /name/i);
  assert.equal((await request('POST', '/api/projects', { raw: '{ nope' })).status, 400);
  assert.equal((await request('POST', '/api/projects', { raw: 'null' })).status, 400);
  assert.equal((await request('POST', '/api/projects', { raw: 'x'.repeat(20000) })).status, 413);
});

test('suggests commands from package.json, using the right package manager', async (t) => {
  const { request, dir } = await setup(t);
  const ask = async (folder) => (await request('POST', '/api/project-scripts', { body: { folder } })).json.commands;
  const web = join(dir, 'web');
  mkdirSync(web);
  assert.deepEqual(await ask(web), []);
  writeFileSync(join(web, 'package.json'), JSON.stringify({ scripts: { build: 'x', dev: 'x', 'bad & name': 'x', start: 'x' } }));
  assert.deepEqual(await ask(web), ['npm run dev', 'npm run start', 'npm run build']);
  writeFileSync(join(web, 'pnpm-lock.yaml'), '');
  assert.equal((await ask(web))[0], 'pnpm run dev');
  writeFileSync(join(web, 'package.json'), '{ broken');
  assert.deepEqual(await ask(web), []);
  assert.deepEqual(await ask(join(dir, 'missing')), []);
  assert.deepEqual(await ask(undefined), []);
});

test('streams state: everything first, then each change, and polls only while watched', async (t) => {
  const { stream, state, manager } = await setup(t);
  let polls = 0;
  const original = manager.poll;
  manager.poll = (...args) => { polls++; return original(...args); };
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(polls, 0);
  const events = stream('/api/events');
  await until(() => events.messages.length >= 1);
  assert.equal(events.messages[0].items.length, 14);
  state.set('mysql', 'running');
  await until(() => events.messages.findLast((m) => m.items).items.find((i) => i.id === 'mysql').state === 'running');
  events.close();
  await new Promise((r) => setTimeout(r, 60));
  const after = polls;
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(polls, after);
});

test('sends container usage while a page is open, and what was measured before to a new page', async (t) => {
  const { stream, manager } = await setup(t);
  let reads = 0;
  manager.usage.sample = async () => ({ t: ++reads, points: { a: [1, 2, 3, 4] } });
  manager.usage.history = () => [{ t: 0, points: {} }];
  const events = stream('/api/events');
  const usage = () => events.messages.filter((m) => m.usage).flatMap((m) => m.usage);
  await until(() => usage().length >= 3);
  assert.deepEqual(usage()[0], { t: 0, points: {} });
  assert.deepEqual(usage()[1].points, { a: [1, 2, 3, 4] });
  events.close();
  await new Promise((r) => setTimeout(r, 60));
  const after = reads;
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(reads, after);
});

test('never shows a running tool as stopped, not even in the first update', async (t) => {
  const { stream, state } = await setup(t);
  state.set('mysql', 'running');
  const events = stream('/api/events');
  await until(() => events.messages.length >= 1);
  assert.equal(events.messages[0].items.find((i) => i.id === 'mysql').state, 'running');
  events.close();
});

test('streams a log: recent lines first, then new ones', async (t) => {
  const { stream, manager } = await setup(t);
  manager.log('vscode', 'before');
  const log = stream('/api/items/vscode/logs');
  await until(() => log.messages.length === 1);
  assert.deepEqual(log.messages[0].lines.map((l) => l.text), ['before']);
  manager.log('vscode', '<b>after</b>');
  await until(() => log.messages.length === 2);
  assert.equal(log.messages[1].lines[0].text, '<b>after</b>');
  log.close();
});

test('shut down answers first, then closes the panel', async (t) => {
  const { request, shutdowns } = await setup(t);
  assert.equal((await request('POST', '/api/shutdown')).status, 200);
  await until(() => shutdowns() === 1);
});

test('ping identifies the panel without giving anything away', async (t) => {
  const { request } = await setup(t);
  assert.deepEqual((await request('GET', '/api/ping', { headers: { 'x-panel-token': null } })).json, { app: 'switchyard' });
});

const detector = {
  looking: () => false, problems: () => [], items: () => [], programs: () => [], refresh: async () => ({ rest: Promise.resolve() }),
  available: () => ({ services: [{ service: 'MyQueue', name: 'My queue' }], apps: [] }),
};
const permissions = { missing: () => ['MySQL'], check: async () => {}, setUp: async () => {} };

test('works on a PC where nothing was found, and a tool can be added, hidden and shown', async (t) => {
  const { request } = await setup(t, { tools: [], extra: { detector, permissions } });
  const state = await request('GET', '/api/state');
  assert.deepEqual([state.status, state.json.items, state.json.looking, state.json.notAllowed], [200, [], false, ['MySQL']]);
  assert.equal((await request('GET', '/api/tools')).json.services[0].service, 'MyQueue');
  const added = await request('POST', '/api/tools', { body: { kind: 'service', name: 'My queue', service: 'MyQueue' } });
  assert.equal(added.status, 201);
  assert.equal((await request('GET', '/api/state')).json.items[0].added, true);
  assert.equal((await request('POST', `/api/tools/${added.json.id}/hide`)).status, 200);
  assert.deepEqual((await request('GET', '/api/state')).json.items, []);
  assert.equal((await request('POST', '/api/tools/nope/hide')).status, 404);
});

test('the new changing requests also need the token and the right site', async (t) => {
  const calls = [];
  const note = (name) => async () => { calls.push(name); };
  const { request } = await setup(t, { extra: { detector, permissions: { ...permissions, setUp: note('setUp') }, ports: { list: async () => [], stop: note('stop') }, projects: { open: note('open'), setFolder: note('folder') } } });
  const all = [['POST', '/api/ports/3000/stop'], ['POST', '/api/open-folder'], ['PUT', '/api/projects-folder'], ['POST', '/api/permissions'], ['POST', '/api/tools']];
  for (const [method, path] of all) {
    assert.equal((await request(method, path, { headers: { 'x-panel-token': null } })).status, 401, path);
    assert.equal((await request(method, path, { headers: { origin: 'http://localhost:3000' } })).status, 403, path);
  }
  assert.deepEqual(calls, []);
  assert.equal((await request('POST', '/api/ports/3000/stop', { body: { pid: 1 } })).status, 200);
  assert.deepEqual(calls, ['stop']);
});

test('passes the actions of the System page on, and stops engines before WSL', async (t) => {
  const did = [];
  const note = (what) => async (...args) => { did.push([what, ...args]); };
  const tool = { name: 'Java', version: '11.0.1', path: 'C:\\a\\java.exe', others: [] };
  const { request, calls, state } = await setup(t, { extra: {
    detector: { programs: () => [], looking: () => false, problems: () => [] }, system: { versions: async () => [tool] },
    path: { choices: async (tools) => tools, refresh: note('refresh'), use: note('use'), add: note('add'), remove: note('remove'), undo: note('undo'), list: async () => ({ entries: [], undo: null }) },
    updates: { check: async (tools, again) => ({ updates: tools.map((v) => v.name), again }), jobs: () => ['job'], start: (names) => { did.push(['start', names]); } },
    programs: { look: async (name) => ({ name }), close: note('close'), end: note('end'), stopWsl: note('stopWsl') },
  } });
  const post = async (path, body = {}) => (await request('POST', path, { body })).status;
  assert.deepEqual((await request('GET', '/api/versions')).json, { versions: [tool] });
  assert.deepEqual((await request('GET', '/api/updates')).json, { updates: ['Java'] });
  assert.equal(await post('/api/updates/start', { names: ['Java'] }), 202);
  assert.equal(await post('/api/path/use', { name: 'Java', file: 'C:\\b\\java.exe' }), 200);
  assert.equal(await post('/api/path/add', { folder: 'C:\\x' }), 200);
  assert.equal(await post('/api/path/list'), 404);
  assert.equal(await post('/api/programs/close', { name: 'Code' }), 200);
  assert.equal(await post('/api/programs/stopWsl'), 404);
  state.set('podman', 'running');
  assert.equal(await post('/api/wsl/stop'), 200);
  assert.ok(calls.includes('stop podman'));
  assert.deepEqual(did, [['start', ['Java']], ['use', tool, 'C:\\b\\java.exe'], ['add', 'C:\\x'], ['close', 'Code'], ['stopWsl']]);
  assert.equal((await request('POST', '/api/wsl/stop', { headers: { 'x-panel-token': null } })).status, 401);
});
