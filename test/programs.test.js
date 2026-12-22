import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createProgramList } from '../server/program-list.js';
import { ancestors, createPrograms, shortCommand } from '../server/programs.js';
import { isAlive } from '../server/processes.js';
import { run } from '../server/run.js';
import { until } from './helpers.js';

test('shows what a process runs, without passwords', () => {
  assert.equal(shortCommand('"C:\\Program Files\\node.exe" server.js --port 3000', 'node'), 'server.js --port 3000');
  assert.equal(shortCommand('node a.js --api-key abc --token=xyz postgres://me:pw@db', 'node'), 'a.js --api-key •••••• --token=•••••• postgres://me:••••••@db');
  assert.equal(shortCommand('Code.exe', 'Code'), 'Code');
});

test('finds what started a process, and is not fooled by an id that was used again', () => {
  const all = new Map([[1, { pid: 1, parent: 9, created: 1 }], [2, { pid: 2, parent: 1, created: 5 }], [3, { pid: 3, parent: 2, created: 3 }]]);
  assert.deepEqual([...ancestors(all, 2)], [2, 1]);
  assert.deepEqual([...ancestors(all, 3)], [3]);
});

function fake({ window = true, stays = false, self = 100 } = {}) {
  const calls = [];
  const list = [
    { pid: 10, parent: 1, name: 'Code.exe', command: 'Code.exe', bytes: 5, created: 1 }, { pid: 11, parent: 10, name: 'Code.exe', command: 'Code.exe --type=gpu', bytes: 9, created: 2 },
    { pid: 20, parent: 1, name: 'svchost.exe', command: '', bytes: 1, created: 1 }, { pid: 30, parent: 1, name: 'WindowsTerminal.exe', command: '', bytes: 1, created: 1 }, { pid: 100, parent: 30, name: 'node.exe', command: 'node x', bytes: 1, created: 3 },
  ];
  let open = true;
  const programs = createPrograms({
    self, env: { SystemRoot: 'C:\\Windows' }, closeMs: 20, pollMs: 1,
    run: async (file, args) => { calls.push([file, ...args].join(' ')); if (file === 'taskkill.exe' && !stays) open = false; return { code: 0, stdout: JSON.stringify(list) }; },
    helper: {
      details: async (pids) => new Map(pids.map((pid) => [pid, { path: pid === 20 ? 'C:\\Windows\\System32\\svchost.exe' : 'C:\\x.exe', started: String(pid), session: 1 }])),
      hasWindow: async () => window, names: async () => new Set(open ? ['code'] : []),
    },
  });
  return { programs, killed: () => calls.filter((c) => c.startsWith('taskkill')) };
}

test('asks an app to close and says how that went', async () => {
  const good = fake();
  assert.deepEqual(await good.programs.close('Code'), { closed: true });
  assert.deepEqual(good.killed(), ['taskkill.exe /IM Code.exe']);
  assert.deepEqual(await fake({ stays: true }).programs.close('Code'), { closed: false, background: false });
});

test('keeps Windows, itself, and the terminal it runs in', async () => {
  const { programs, killed } = fake();
  assert.equal((await programs.look('node')).processes[0].keep, 'This panel');
  assert.equal((await programs.look('WindowsTerminal')).processes[0].keep, 'This panel runs in it');
  for (const name of ['svchost', 'node', 'WindowsTerminal']) await assert.rejects(programs.close(name), /cannot be closed/);
  await assert.rejects(programs.end({ name: 'svchost', pid: 20, started: '20' }), /Part of Windows/);
  await assert.rejects(programs.end({ name: 'Code', pid: 10, started: '999' }), /ended already/);
  await assert.rejects(programs.end({ name: 'Code', pid: 20, started: '20' }), /ended already/);
  await assert.rejects(programs.close('nothing'), /not running/);
  assert.deepEqual(killed(), []);
});

test('ends a real process and what it started', async (t) => {
  const helper = createProgramList();
  const child = spawn(process.execPath, ['-e', "require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e3)','inner-one']);setInterval(()=>{},1e3)", 'outer-one']);
  t.after(() => { child.kill(); helper.close(); });
  const programs = createPrograms({ run, helper });
  const seen = await until(async () => { const { processes } = await programs.look('node'); return processes.some((p) => p.what.endsWith('inner-one')) && processes; }, { timeoutMs: 30000 });
  const [outer, inner] = ['outer-one', 'inner-one'].map((word) => seen.find((p) => p.what.endsWith(word)));
  assert.deepEqual([outer.pid, outer.by, inner.by, seen.find((p) => p.pid === process.pid).keep], [child.pid, 'node', 'node', 'This panel']);
  await programs.end({ name: 'node', pid: outer.pid, started: outer.started });
  await until(() => !isAlive(inner.pid));
});
