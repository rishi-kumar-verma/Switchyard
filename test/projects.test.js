import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createProjects, findProjects, gitInfo } from '../server/projects.js';
import { suggestCommands } from '../server/project-scripts.js';
import { run } from '../server/run.js';
import { tempDir } from './helpers.js';

const put = (path, text = '') => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };

test('finds projects a few levels deep, without looking inside them or in node_modules', async (t) => {
  const root = tempDir(t);
  put(join(root, 'shop', 'package.json'), '{"scripts":{"build":"x","dev":"vite"}}');
  put(join(root, 'shop', 'packages', 'inner', 'package.json'), '{}');
  put(join(root, 'work', 'api', 'go.mod'));
  put(join(root, 'work', 'api', 'main.go'));
  put(join(root, 'node_modules', 'x', 'package.json'), '{}');
  put(join(root, 'notes', 'todo.txt'));
  const { projects, cut } = await findProjects(root);
  assert.deepEqual(projects.map((p) => [p.name, p.kind, p.commands]), [['shop', 'Node.js', ['npm run dev', 'npm run build']], ['api', 'Go', ['go run .']]]);
  assert.equal(cut, false);
});

test('suggests commands for other languages', (t) => {
  const dir = tempDir(t);
  const make = (name, files) => { for (const [f, text] of Object.entries(files)) put(join(dir, name, f), text); return suggestCommands(join(dir, name)); };
  assert.deepEqual(make('django', { 'manage.py': '', '.venv/Scripts/python.exe': '' }), ['.venv\\Scripts\\python.exe manage.py runserver']);
  assert.deepEqual(make('fast', { 'main.py': '', 'requirements.txt': 'fastapi==1' }), ['python -m uvicorn main:app --reload']);
  assert.deepEqual(make('laravel', { artisan: '', 'package.json': '{"scripts":{"dev":"vite"}}' }), ['php artisan serve', 'npm run dev']);
  assert.deepEqual(make('net', { 'Api.csproj': '' }), ['dotnet run']);
  assert.deepEqual(make('spring', { 'pom.xml': '<artifactId>spring-boot</artifactId>', 'mvnw.cmd': '' }), ['mvnw.cmd spring-boot:run']);
});

test('reads the branch, changes and last commit, and nothing for a folder without Git', async (t) => {
  const dir = tempDir(t);
  assert.equal(await gitInfo(run, dir), null);
  const git = (...args) => run('git.exe', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
  await git('init', '-q', '-b', 'topic');
  assert.deepEqual(await gitInfo(run, dir), { branch: 'topic', changes: 0, ahead: 0, behind: 0, commit: null });
  put(join(dir, 'a.txt'), 'a');
  await git('add', '.');
  await git('commit', '-q', '-m', 'First\tone');
  put(join(dir, 'b.txt'));
  const info = await gitInfo(run, dir);
  assert.deepEqual([info.branch, info.changes, info.commit.subject], ['topic', 1, 'First\tone']);
  assert.ok(Math.abs(Date.now() - info.commit.time) < 60000);
});

test('opens only folders the panel shows', async (t) => {
  const root = tempDir(t);
  const inside = join(root, 'my & project');
  mkdirSync(inside);
  const opened = [];
  let folder = null;
  const config = { items: () => [], get projectsFolder() { return folder; }, setProjectsFolder: (f) => { folder = f; } };
  let terminal = true;
  const projects = createProjects({ run, config, editors: () => [{ id: 'vscode', name: 'VS Code', exe: 'C:\\Code.exe' }], launch: async (...a) => { if (a[0] === 'wt.exe' && !terminal) throw new Error('ENOENT'); opened.push(a); } });
  await assert.rejects(projects.open(inside, 'vscode'), /does not know/);
  assert.throws(() => projects.setFolder('nope'), /not found/);
  projects.setFolder(`"${root}"`);
  await projects.open(inside, 'vscode');
  await projects.open(inside, 'terminal');
  terminal = false;
  await projects.open(inside, 'terminal');
  assert.deepEqual(opened, [['C:\\Code.exe', [inside], inside], ['wt.exe', ['-d', '.'], inside], ['cmd.exe', ['/d', '/c', 'start', 'powershell.exe', '-NoLogo'], inside]]);
  await assert.rejects(projects.open(dirname(root), 'vscode'), /does not know/);
  await assert.rejects(projects.open(`${root}-other`, 'vscode'), /does not know/);
  await assert.rejects(projects.open(inside, 'calc.exe'), /not found/);
});
