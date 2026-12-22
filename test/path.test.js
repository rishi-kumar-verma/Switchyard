import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createPath, describe, moved, planUse } from '../server/path.js';
import { run } from '../server/run.js';
import { tempDir } from './helpers.js';

const env = { JDK: 'C:\\jdk' };
const LISTS = { machine: '%JDK%\\bin;C:\\Oracle\\javapath\\;C:\\Windows', user: 'C:\\npm;C:\\node;"C:\\gone";C:\\jdk\\bin\\;C:\\py' };
const exists = (folder) => !folder.includes('gone');

test('lists folders in the order Windows looks, and marks missing and repeated ones', () => {
  const entries = describe(LISTS, { env, exists });
  assert.deepEqual(entries.map((e) => [e.scope, e.missing, e.repeated].join()), ['machine,false,false', 'machine,false,false', 'machine,false,false', 'user,false,false', 'user,false,false', 'user,true,false', 'user,false,true', 'user,false,false']);
  assert.equal(entries[0].folder, 'C:\\jdk\\bin');
});

test('puts another copy first by moving its folder within its own list', () => {
  assert.deepEqual(planUse(LISTS, 'C:\\Oracle\\javapath\\java.exe', 'C:\\jdk\\bin\\java.exe', env), { scope: 'machine', from: 1, to: 0 });
  assert.deepEqual(planUse(LISTS, 'C:\\node\\pnpm.cmd', 'C:\\npm\\pnpm.cmd', env), { scope: 'user', from: 1, to: 0 });
  assert.equal(moved(LISTS.user, 1, 0), 'C:\\node;C:\\npm;"C:\\gone";C:\\jdk\\bin\\;C:\\py');
});

test('never moves a folder of the user in front of the system', () => {
  assert.match(planUse(LISTS, 'C:\\py\\java.exe', 'C:\\jdk\\bin\\java.exe', env).reason, /system folders first/);
  assert.match(planUse(LISTS, 'C:\\else\\java.exe', 'C:\\jdk\\bin\\java.exe', env).reason, /not on the saved PATH/);
});

/** The registry, played by a variable. Runs the real script against a stand-in for the key. */
function setup(t, lists = LISTS, afterRead = () => {}) {
  const saved = { ...lists };
  const changes = [];
  const asked = [];
  const fake = async (_file, args) => {
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    if (script.includes('ConvertTo-Json')) {
      const stdout = JSON.stringify(saved);
      afterRead(saved);
      return { code: 0, stdout };
    }
    const inner = /-EncodedCommand (\S+)' \}/.exec(script);
    const scope = inner ? 'machine' : 'user';
    const real = (inner ? Buffer.from(inner[1], 'base64').toString('utf16le') : script)
      .replace(/\$key = .*/, `$key = New-Object PSObject\n$key | Add-Member ScriptMethod GetValue { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(saved[scope]).toString('base64')}')) }\n$key | Add-Member ScriptMethod SetValue { param($n, $v, $k) [Console]::Out.Write("$k|$v") }\n$key | Add-Member ScriptMethod Close { }`)
      .replace(/\[Environment\]::SetEnv.*/, '');
    const { status, stdout } = spawnSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(real, 'utf16le').toString('base64')], { encoding: 'utf8' });
    if (status === 0) {
      const [kind, ...value] = stdout.split('|');
      assert.equal(kind, 'ExpandString');
      saved[scope] = value.join('|');
    }
    return { code: status, stdout };
  };
  const path = createPath({ run: fake, undoFile: join(tempDir(t), 'undo.json'), env, exists, versionAt: async (_name, file) => { asked.push(file); return file.startsWith('C:\\Oracle') || file.startsWith('C:\\node') ? '1.8.0' : null; }, onChange: (l) => changes.push(l) });
  return { path, saved, changes, asked };
}

test('adds, removes and undoes, leaving everything else as it was', async (t) => {
  const { path, saved, changes } = setup(t);
  await path.add('C:\\Tools\\bin');
  assert.equal(saved.user, `${LISTS.user};C:\\Tools\\bin`);
  await path.undo();
  assert.equal(saved.user, LISTS.user);
  await path.remove('"C:\\gone"');
  assert.equal(saved.user, 'C:\\npm;C:\\node;C:\\jdk\\bin\\;C:\\py');
  assert.deepEqual([saved.machine, changes.length, (await path.list()).undo], [LISTS.machine, 3, 'Removed "C:\\gone"']);
  saved.user += ';C:\\other';
  await assert.rejects(path.undo(), /something else since/);
});

test('refuses a folder that is missing, there already, or not a folder', async (t) => {
  const { path, saved } = setup(t);
  await assert.rejects(path.add('C:\\gone\\x'), /no folder/);
  await assert.rejects(path.add('C:\\NODE\\'), /already/);
  for (const bad of ['node', 'C:\\a;C:\\b', '', null]) await assert.rejects(path.add(bad), /full path/);
  await assert.rejects(path.remove('C:\\Windows'), /not on your own/);
  assert.deepEqual(saved, LISTS);
});

test('chooses a copy in the list of the system, keeps %NAMES%, and undoes it', async (t) => {
  const { path, saved, asked } = setup(t);
  const java = { name: 'Java', path: 'C:\\jdk\\bin\\java.exe', others: ['C:\\Oracle\\javapath\\java.exe', 'C:\\py\\java.exe', 'C:\\Windows\\java.exe'] };
  const [{ others }, missing] = await path.choices([java, { name: 'Go', version: null }]);
  assert.deepEqual(others.map((o) => [o.version, /^\S+ \S+/.exec(o.reason ?? '')?.[0] ?? null, o.admin]), [['1.8.0', null, true], [null, 'Windows searches', false], [null, 'This copy', true]]);
  assert.equal(missing.name, 'Go');
  assert.deepEqual(asked, [java.others[0], java.others[2]]); // no time is spent on a copy that cannot be chosen
  await path.use(java, 'C:\\Oracle\\javapath\\java.exe');
  assert.equal(saved.machine, 'C:\\Oracle\\javapath\\;%JDK%\\bin;C:\\Windows');
  await path.undo();
  assert.deepEqual(saved, LISTS);
  await assert.rejects(path.use(java, 'C:\\evil\\java.exe'), /not found/);
});

test('does not write over a newer change', async (t) => {
  const { path, saved } = setup(t, LISTS, (now) => { now.user = 'C:\\newer'; });
  await assert.rejects(path.add('C:\\Tools'), /something else in the meantime/);
  assert.equal(saved.user, 'C:\\newer');
});

test('keeps folders only the panel was started with', (t) => {
  const { path } = setup(t);
  assert.equal(path.combine({ machine: '%JDK%\\bin', user: 'C:\\new' }, 'C:\\venv;C:\\jdk\\bin;C:\\old', { machine: '%JDK%\\bin', user: 'C:\\old' }), 'C:\\venv;C:\\jdk\\bin;C:\\new');
});

test('reads the real PATH of this PC', async (t) => {
  const { entries } = await createPath({ run, undoFile: join(tempDir(t), 'undo.json') }).list();
  assert.ok(entries.some((e) => e.scope === 'machine' && /\\system32$/i.test(e.folder) && !e.missing));
});
