import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProgramList } from '../server/program-list.js';
import { createPermissions } from '../server/permissions.js';
import { inTurns } from '../server/processes.js';
import { createSystemInfo } from '../server/system.js';
import { run } from '../server/run.js';
import { tempDir, until } from './helpers.js';

test('reports this computer', async (t) => {
  const programs = createProgramList();
  t.after(() => programs.close());
  const now = await createSystemInfo({ run, programs }).now();
  assert.ok(now.cpu >= 0 && now.cpu <= 100);
  assert.ok(now.memory.free > 0 && now.memory.free < now.memory.total);
  assert.ok(now.disks.some((d) => d.total > d.free));
  assert.ok(now.heaviest.length > 0 && now.heaviest[0].bytes >= now.heaviest.at(-1).bytes);
  assert.match(await programs.fileVersion(process.execPath), /^\d+\./);
});

test('a drive that does not answer is asked only once', async () => {
  let asked = 0;
  const disk = (path) => { if (path === 'Z:\\') { asked++; return new Promise(() => {}); } return Promise.reject(new Error('none')); };
  const info = createSystemInfo({ run, programs: { heaviest: async () => null }, disk });
  await info.now();
  assert.deepEqual((await info.now()).disks, []);
  assert.equal(asked, 1);
});

test('reads versions, skips a stand-in that only opens the Store, and keeps the answers', async (t) => {
  const [store, real] = [tempDir(t), tempDir(t)];
  for (const dir of [store, real]) writeFileSync(join(dir, 'python.exe'), '');
  writeFileSync(join(real, 'npm.cmd'), '');
  const calls = [];
  const fake = async (file, args) => {
    calls.push([file, ...args]);
    if (file.startsWith(store)) return { code: 9009, stdout: '', stderr: 'Python was not found' };
    return { code: 0, stdout: file === 'cmd.exe' ? '11.2.0\r\n' : 'Python 3.12.1\r\n', stderr: '' };
  };
  const info = createSystemInfo({ run: fake, programs: { fileVersion: async () => '4.9' }, env: { PATH: `${store};${real}` } });
  const versions = await info.versions([{ name: 'Docker Desktop', exe: 'x' }]);
  const of = (name) => versions.find((v) => v.name === name);
  assert.deepEqual([of('Python').version, of('Python').path, of('npm').version, of('Go').version, of('Docker Desktop').version], ['3.12.1', join(real, 'python.exe'), '11.2.0', null, '4.9']);
  const before = calls.length;
  await info.versions();
  assert.equal(calls.length, before);
});

test('works through a list a few at a time, in order', async () => {
  let [now, most] = [0, 0];
  const result = await inTurns([3, 1, 2, 0], 2, async (n) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, n * 5)); now--; return n; });
  assert.deepEqual([result, most], [[3, 1, 2, 0], 2]);
});

test('knows which services still need permission, and notices when it was given', async () => {
  const allowed = new Set();
  const make = (account, launch) => createPermissions({
    run: async (_f, [, service]) => ({ code: service === 'gone' ? 1060 : 0, stdout: `D:(A;;CC;;;SY)${allowed.has(service) ? '(A;;RPWP;;;S-1-5-21-1)' : ''}` }),
    services: () => [{ name: 'PostgreSQL', service: 'pg' }, { name: 'Gone', service: 'gone' }], account: () => account, everyMs: 5, launch,
  });
  const p = make({ sid: 'S-1-5-21-1', admin: false }, () => { allowed.add('pg'); });
  await p.check();
  assert.deepEqual(p.missing(), ['PostgreSQL']);
  await p.setUp();
  await until(() => p.missing().length === 0);
  allowed.clear();
  const admin = make({ sid: 'S-1-5-21-1', admin: true });
  await admin.check();
  assert.deepEqual(admin.missing(), []);
});

test('tidies versions that are written in program files', async () => {
  const written = ['3, 67, 0, 0', '9.5"', '1.151.0', null];
  const info = createSystemInfo({ run: async () => ({ code: 1 }), programs: { fileVersion: async (i) => written[i] }, env: { PATH: '' } });
  const versions = await info.versions(written.map((_, i) => ({ name: `app ${i}`, exe: i })));
  assert.deepEqual(versions.filter((v) => v.version).map((v) => v.version), ['3.67.0.0', '9.5', '1.151.0']);
});
