import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { countStates, countTabs, opensInBrowser, portsToShow, shortName, visibleIds } from '../public/filter.js';
import { easyUpdates, updateText } from '../public/update-text.js';
import { newProblems } from '../public/problems.js';
import { CPU, MEMORY, addUsage, axisTop, formatBytes, formatPercent, latest, seriesOf } from '../public/usage.js';
import { ago, duration, gitText } from '../public/format.js';
import { continues, levelOf } from '../public/log-level.js';

const ITEMS = [
  { id: 'pg', kind: 'service', name: 'PostgreSQL 15', state: 'running', port: 5432 },
  { id: 'podman', kind: 'podman', name: 'Podman', state: 'running' },
  { id: 'g', kind: 'group', name: 'shop', state: 'running', members: ['web', 'db'] },
  { id: 'web', kind: 'container', name: 'shop-web-1', state: 'running', image: 'nginx', ports: [{ host: 8080, inside: 80 }] },
  { id: 'db', kind: 'container', name: 'shop-db-1', state: 'failed', image: 'postgres:17' },
  { id: 'code', kind: 'app', name: 'VS Code', state: 'stopped' },
];
const seen = (filter) => [...visibleIds(ITEMS, filter)].sort();

test('counts tools and containers, but not a group on top of its containers', () => {
  assert.deepEqual(countStates(ITEMS), { total: 5, running: 3, stopped: 1, failed: 1 });
  assert.deepEqual(countTabs(ITEMS), { all: 5, projects: 0, databases: 1, containers: 3, apps: 1 });
});

test('a tool with a problem counts as failed even while it runs', () => {
  assert.equal(countStates([{ kind: 'service', state: 'running', problem: true }]).failed, 1);
  assert.equal(countStates([{ kind: 'group', state: 'running', problem: true, members: [] }]).failed, 1);
});

test('finds tools by name, image and port, keeping the group around a match', () => {
  assert.deepEqual(seen({}), ['code', 'db', 'g', 'pg', 'podman', 'web']);
  assert.deepEqual(seen({ text: 'nginx' }), ['g', 'web']);
  assert.deepEqual(seen({ text: '8080' }), ['g', 'web']);
  assert.deepEqual(seen({ text: 'SHOP' }), ['db', 'g', 'web']);
  assert.deepEqual(seen({ text: 'postgres' }), ['db', 'g', 'pg']);
  assert.deepEqual(seen({ text: 'nothing like this' }), []);
});

test('combines the tab, the state and the search', () => {
  assert.deepEqual(seen({ tab: 'apps' }), ['code']);
  assert.deepEqual(seen({ state: 'failed' }), ['db', 'g']);
  assert.deepEqual(seen({ tab: 'databases', state: 'failed' }), []);
});

test('shortens container names inside their group only', () => {
  assert.equal(shortName({ name: 'shop-web-server-1', project: 'shop' }), 'web-server');
  assert.equal(shortName({ name: 'shop-web-2', project: 'shop' }), 'web-2');
  assert.equal(shortName({ name: 'romantic_kare', project: null }), 'romantic_kare');
  assert.equal(opensInBrowser({ inside: 80 }), true);
  assert.equal(opensInBrowser({ inside: 5432 }), false);
});

for (const [text, level] of [
  ['2026-12-22 IST ERROR:  relation "x" does not exist', 'error'], ['2026-12-22 IST LOG:  checkpoint complete', ''],
  ['{"level":50,"msg":"boom"}', 'error'], ['{"level":30,"msg":"0 errors, error: none"}', ''], ['{"level":"warn","msg":"slow"}', 'warn'],
  ['{"t":1,"s":"I","msg":"error count"}', ''], ['{"t":1,"s":"E","c":"NETWORK"}', 'error'], ['ts=1 level=error msg="x"', 'error'], ['level=info msg="error rate"', ''],
  ['TypeError: x is not a function', 'error'], ['npm warn deprecated', 'warn'], ['npm ERR! missing script', 'error'],
  ['Compiled with 0 errors', ''], ['Compiled with no errors', ''], ['GET /errors 200', ''], ['Server ready', ''],
]) {
  test(`reads the level of: ${text}`, () => assert.equal(levelOf(text), level));
}

test('a stack trace belongs to the error above it', () => {
  assert.equal(continues('    at run (app.js:3:1)'), true);
  assert.equal(continues('web |     at run (app.js:3:1)'), true);
  assert.equal(continues('Server ready at 3000'), false);
});

test('every icon and element the page asks for exists', () => {
  const read = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');
  const html = read('index.html');
  const scripts = readdirSync(new URL('../public/', import.meta.url)).filter((f) => f.endsWith('.js')).map(read).join('\n');
  for (const [, id] of scripts.matchAll(/\$\('([\w-]+)'\)/g)) assert.ok(html.includes(`id="${id}"`), `id ${id}`);
  for (const [, name] of `${html}${scripts}`.matchAll(/(?:href="#i-|icon\(')([\w-]+)/g)) assert.ok(html.includes(`id="i-${name}"`), `icon ${name}`);
});

test('closes a live connection when the page cannot use what it received', async () => {
  globalThis.document = { querySelector: () => ({ content: 'token' }) };
  const { readStream } = await import('../public/api.js');
  let closed = false;
  const body = new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('{"a":1}\n')); },
    cancel() { closed = true; },
  });
  globalThis.fetch = async () => ({ ok: true, body });
  await assert.rejects(readStream('/api/events', () => { throw new Error('page error'); }), /page error/);
  assert.equal(closed, true);
});

test('adds up usage over containers, keeps gaps, and skips samples it already has', () => {
  addUsage([{ t: 1000, points: { a: [null, 10, 0, 0], b: [null, 5, 0, 0] } }, { t: 2000, points: { a: [3, 10, 0, 0], b: [4, 5, 0, 0] } }]);
  addUsage([{ t: 2000, points: { a: [99, 99, 0, 0] } }, { t: 3000, points: { a: [1, 20, 0, 0] } }]);
  assert.deepEqual(seriesOf(['a', 'b'], CPU), [[1000, null], [2000, 7], [3000, 1]]);
  assert.equal(latest(['a', 'b'], MEMORY), 20);
  assert.equal(latest(['b'], MEMORY), null);
  addUsage([{ t: 302500, points: {} }]);
  assert.deepEqual(seriesOf(['a'], CPU).map((p) => p[0]), [3000, 302500]);
});

test('writes amounts briefly and ends the axis on a round number', () => {
  assert.deepEqual([0, 900, 1536, 209276928, 1024 ** 3 * 2].map(formatBytes), ['0 B', '900 B', '1.5 KB', '200 MB', '2.0 GB']);
  assert.deepEqual([0, 12.345, 250].map(formatPercent), ['0.0%', '12.3%', '250%']);
  assert.deepEqual([axisTop(0), axisTop(3.2), axisTop(10), axisTop(130)], [1, 5, 10, 200]);
  assert.equal(axisTop(209276928, { bytes: true }), 200 * 1024 ** 2);
  assert.equal(axisTop(800 * 1024 ** 2, { bytes: true }), 1000 * 1024 ** 2);
});

test('reports what broke, but not what was stopped from the panel', () => {
  const of = (before, after) => newProblems([{ id: 'x', name: 'X', kind: 'service', ...before }], [{ id: 'x', name: 'X', kind: 'service', ...after }]).map((p) => p.text);
  assert.deepEqual(of({ state: 'running' }, { state: 'stopped' }), ['Stopped outside the panel']);
  assert.deepEqual(of({ state: 'stopping' }, { state: 'stopped' }), []);
  assert.deepEqual(of({ state: 'running', kind: 'project' }, { state: 'failed', kind: 'project', detail: 'Stopped with exit code 1' }), ['Stopped with exit code 1']);
  assert.deepEqual(of({ state: 'failed' }, { state: 'failed' }), []);
  assert.deepEqual(of({ state: 'running', kind: 'container' }, { state: 'starting', kind: 'container' }), ['Ended and is being restarted by its engine']);
  assert.deepEqual(of({ state: 'running', kind: 'container' }, { state: 'stopped', kind: 'container' }), []);
  assert.deepEqual(newProblems([], [{ id: 'x', kind: 'container', state: 'failed' }]), []);
});

test('lists the ports a developer cares about, and any port that is searched', () => {
  const ports = [{ port: 135, program: 'svchost', system: true }, { port: 3000, program: 'node' }, { port: 5432, program: 'postgres', tool: { name: 'PostgreSQL 15' } }];
  const shown = (o) => portsToShow(ports, o).map((p) => p.port);
  assert.deepEqual(shown({}), [3000, 5432]);
  assert.deepEqual(shown({ windows: true }), [135, 3000, 5432]);
  assert.deepEqual([shown({ text: '13' }), shown({ text: 'NODE' }), shown({ text: 'sql' })], [[135], [3000], [5432]]);
});

test('writes times and Git states in words', () => {
  assert.deepEqual([ago(0, 30000), ago(0, 6e4), ago(0, 7.3e6), ago(0, 864e5 * 40)], ['just now', '1 minute ago', '2 hours ago', '1 month ago']);
  assert.deepEqual([duration(59), duration(3660), duration(90000 * 2)], ['0 minutes', '1 hour 1 minute', '2 days 2 hours']);
  assert.equal(gitText({ changes: 1, ahead: 2, behind: 0 }), '1 uncommitted change, 2 to push');
  assert.equal(gitText({ changes: 0, ahead: 0, behind: 0 }), 'No changes');
});

test('every id the page scripts use is on the page', () => {
  const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const ids = new Set([...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  const folder = new URL('../public/', import.meta.url);
  for (const file of readdirSync(folder).filter((f) => f.endsWith('.js'))) {
    for (const [, id] of readFileSync(new URL(file, folder), 'utf8').matchAll(/\$\('([^']+)'\)/g)) assert.ok(ids.has(id), `${file}: ${id}`);
  }
});

test('says what an update does, and keeps big steps out of updating all at once', () => {
  const git = { name: 'Git', latest: '2.56', by: 'winget', ready: true, big: false };
  const pnpm = { name: 'pnpm', latest: '11.0.0', by: 'npm', ready: true, big: true };
  assert.deepEqual(easyUpdates([git, pnpm, { name: 'pip', ready: false, big: false }]), [git]);
  const { title, text } = updateText([pnpm], [{ name: 'pnpm', version: '10.1.0' }]);
  assert.equal(title, 'Update pnpm?');
  assert.match(text, /10\.1\.0 to 11\.0\.0, with npm[^]*major version/);
  assert.doesNotMatch(text, /licence/);
  assert.match(updateText([git, { ...git, name: 'Podman' }], []).text, /Containers of Podman stop[^]*licence/);
});
