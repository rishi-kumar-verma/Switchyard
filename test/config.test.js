import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createConfig } from '../server/config.js';
import { tempDir } from './helpers.js';

const TOOLS = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/tools.json', import.meta.url)), 'utf8')).items;
const setup = (t) => {
  const dir = tempDir(t);
  const userPath = join(dir, 'data', 'config.json');
  return { dir, userPath, open: () => createConfig({ tools: () => TOOLS, userPath }) };
};
const find = (c, id) => c.items().find((i) => i.id === id);

test('first run has the tools that were found, with their own ticks', (t) => {
  const { open, userPath } = setup(t);
  const c = open();
  assert.equal(c.error, null);
  assert.deepEqual(c.items().map((i) => i.id), ['postgres', 'pgagent', 'mongodb', 'apache', 'mysql', 'mariadb', 'docker', 'podman', 'vscode', 'android-studio', 'postman', 'pgadmin', 'compass', 'podman-desktop']);
  assert.deepEqual(c.items().filter((i) => i.include).map((i) => i.id), ['postgres', 'pgagent', 'mongodb']);
  assert.equal(existsSync(userPath), false);
});

test('ticks survive a reload', (t) => {
  const { open } = setup(t);
  const c = open();
  c.setInclude('docker', true);
  c.setInclude('mongodb', false);
  assert.equal(find(open(), 'docker').include, true);
  assert.equal(find(open(), 'mongodb').include, false);
});

test('adds a project, ticked by default, and keeps it after a reload', (t) => {
  const { open, dir } = setup(t);
  const p = open().addProject({ name: 'My Shop', folder: dir, command: 'npm run dev', port: 3000 });
  assert.equal(p.id, 'project-my-shop');
  const saved = find(open(), p.id);
  assert.deepEqual(
    [saved.kind, saved.name, saved.folder, saved.command, saved.port, saved.include],
    ['project', 'My Shop', dir, 'npm run dev', 3000, true]);
});

test('projects with the same name get different ids', (t) => {
  const { open, dir } = setup(t);
  const c = open();
  const a = c.addProject({ name: 'API', folder: dir, command: 'x' });
  const b = c.addProject({ name: 'api', folder: dir, command: 'x' });
  const other = c.addProject({ name: 'दुकान', folder: dir, command: 'x' });
  assert.equal(new Set([a.id, b.id, other.id]).size, 3);
  assert.match(other.id, /^project-[a-z0-9-]+$/);
});

test('edits and removes a project', (t) => {
  const { open, dir } = setup(t);
  const c = open();
  const { id } = c.addProject({ name: 'API', folder: dir, command: 'old', port: 1 });
  c.updateProject(id, { name: 'API 2', folder: dir, command: 'new', port: '' });
  assert.equal(find(open(), id).command, 'new');
  assert.equal(find(open(), id).port, null);
  c.removeProject(id);
  assert.equal(find(open(), id), undefined);
});

test('explains what is wrong with a project', (t) => {
  const { open, dir } = setup(t);
  const c = open();
  const ok = { name: 'API', folder: dir, command: 'x' };
  assert.throws(() => c.addProject({ ...ok, name: ' ' }), /name/i);
  assert.throws(() => c.addProject({ ...ok, command: '' }), /command/i);
  assert.throws(() => c.addProject({ ...ok, command: 'a\nb' }), /command/i);
  assert.throws(() => c.addProject({ ...ok, folder: join(dir, 'nope') }), /folder/i);
  assert.throws(() => c.addProject({ ...ok, folder: 'relative' }), /folder/i);
  for (const port of [0, 70000, 'abc', 1.5]) assert.throws(() => c.addProject({ ...ok, port }), /port/i);
  assert.equal(c.items().filter((i) => i.kind === 'project').length, 0);
});

test('built-in tools cannot be edited or removed as projects', (t) => {
  const { open, dir } = setup(t);
  const c = open();
  assert.throws(() => c.removeProject('postgres'), /not found/i);
  assert.throws(() => c.updateProject('postgres', { name: 'x', folder: dir, command: 'x' }), /not found/i);
  assert.throws(() => c.setInclude('nope', true), /not found/i);
});

test('a broken settings file is reported and never overwritten', (t) => {
  const { open, userPath } = setup(t);
  open().setInclude('docker', true);
  writeFileSync(userPath, '{ broken');
  const c = open();
  assert.match(c.error, /config\.json/);
  assert.throws(() => c.setInclude('docker', false), /config\.json/);
  assert.equal(readFileSync(userPath, 'utf8'), '{ broken');
  assert.equal(c.items().length, 14);
});

test('saving leaves no temporary files behind', (t) => {
  const { open, dir } = setup(t);
  open().setInclude('docker', true);
  assert.deepEqual(readdirSync(join(dir, 'data')), ['config.json']);
});

test('remembers ticked container groups, which are not in the list of tools', (t) => {
  const { open } = setup(t);
  assert.throws(() => open().setInclude('group:podman:shop', true), /not found/i);
  open().setInclude('group:podman:shop', true, true);
  assert.equal(open().ticked('group:podman:shop'), true);
  assert.deepEqual(open().tickedGroups(), ['group:podman:shop']);
  open().setInclude('group:podman:shop', false, true);
  assert.deepEqual(open().tickedGroups(), []);
});

test('adds a service or an app by hand, once, and forgets it when removed', (t) => {
  const { open, dir } = setup(t);
  const exe = join(dir, 'My Tool.exe');
  writeFileSync(exe, '');
  const c = open();
  const app = c.addTool({ kind: 'app', name: 'My Tool', exe: `"${exe}"` });
  const service = c.addTool({ kind: 'service', name: 'Queue', service: 'MyQueue' });
  assert.deepEqual([find(open(), app.id).exe, find(open(), app.id).group, find(open(), service.id).group], [exe, 'Apps', 'Other services']);
  assert.throws(() => c.addTool({ kind: 'service', name: 'Again', service: 'myqueue' }), /already/);
  c.hide(service.id);
  assert.equal(find(open(), service.id), undefined);
  assert.deepEqual(open().hidden(), []);
});

test('refuses tools that make no sense', (t) => {
  const c = setup(t).open();
  for (const bad of [{}, { kind: 'app', name: 'x', exe: 'C:\\nope.exe' }, { kind: 'app', name: 'x', exe: 'relative.exe' }, { kind: 'service', name: 'x', service: 'a"b' }, { kind: 'service', name: '', service: 'a' }]) {
    assert.throws(() => c.addTool(bad));
  }
});

test('hides a found tool, takes it out of Start all, and can show it again', (t) => {
  const { open } = setup(t);
  open().hide('postgres');
  assert.equal(find(open(), 'postgres'), undefined);
  assert.deepEqual(open().hidden(), [{ id: 'postgres', name: 'PostgreSQL 15' }]);
  open().show('postgres');
  assert.equal(find(open(), 'postgres').include, false);
});

test('removing a project keeps the other settings', (t) => {
  const { open, dir } = setup(t);
  const c = open();
  c.setProjectsFolder(dir);
  c.removeProject(c.addProject({ name: 'x', folder: dir, command: 'x' }).id);
  assert.equal(open().projectsFolder, dir);
});
