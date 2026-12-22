import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppAdapter } from '../server/adapters/app.js';

const code = { id: 'vscode', name: 'VS Code', exe: '%LOCALAPPDATA%\\Code\\Code.exe' };

function setup({ open = [], installed = true, closes = true, launches = true, window = true } = {}) {
  const programs = new Set(open);
  let looks = 0;
  const calls = [];
  const launched = [];
  const asked = [];
  const run = async (file, args) => {
    calls.push([file, ...args].join(' '));
    if (file === 'taskkill.exe' && (closes || args.includes('/F'))) programs.delete(args[1]);
    return { code: 0, stdout: '', stderr: '' };
  };
  const names = async () => { looks++; return new Set([...programs].map((p) => p.toLowerCase().replace(/\.exe$/, ''))); };
  const adapter = createAppAdapter({
    run, programs: names, hasWindow: async (name) => { asked.push(name); return window; }, pollMs: 1, timeoutMs: 30, env: { LOCALAPPDATA: 'C:\\L' }, exists: () => installed,
    launch: async (exe) => { launched.push(exe); if (launches) programs.add('Code.exe'); },
  });
  return { adapter, calls, launched, asked, looks: () => looks };
}
const state = async (adapter) => (await adapter.status([code])).get('vscode').state;

test('is running when its program is in the process list, whatever the case', async () => {
  assert.equal(await state(setup({ open: ['CODE.EXE'] }).adapter), 'running');
  assert.equal(await state(setup({ open: ['VSCode.exe'] }).adapter), 'stopped');
});

test('is unavailable when not installed', async () => {
  const { adapter } = setup({ installed: false });
  assert.equal(await state(adapter), 'unavailable');
  await assert.rejects(adapter.start(code), /not installed/i);
});

test('looks at the process list once for all apps', async () => {
  const { adapter, looks } = setup();
  await adapter.status([code, { ...code, id: 'b' }, { ...code, id: 'c' }]);
  assert.equal(looks(), 1);
});

test('starts the program from its full path', async () => {
  const { adapter, launched } = setup();
  await adapter.start(code);
  assert.deepEqual(launched, ['C:\\L\\Code\\Code.exe']);
});

test('reports an app that does not open', async () => {
  await assert.rejects(setup({ launches: false }).adapter.start(code), /VS Code did not open/);
});

test('stop asks the app to close and never forces it', async () => {
  const { adapter, calls } = setup({ open: ['Code.exe'] });
  assert.deepEqual(await adapter.stop(code), { stillOpen: false });
  assert.deepEqual(calls, ['taskkill.exe /IM Code.exe']);
});

test('stop says when the app is still open', async () => {
  const { adapter, asked } = setup({ open: ['Code.exe'], closes: false });
  assert.deepEqual(await adapter.stop(code), { stillOpen: true, background: false });
  assert.deepEqual(asked, ['Code']);
  assert.equal(await state(adapter), 'running');
});

test('stop says when the app only closed its window', async () => {
  const { adapter } = setup({ open: ['Code.exe'], closes: false, window: false });
  assert.deepEqual(await adapter.stop(code), { stillOpen: true, background: true });
});

test('stop does not claim an app is in the background when Windows did not say', async () => {
  const { adapter } = setup({ open: ['Code.exe'], closes: false, window: null });
  assert.deepEqual(await adapter.stop(code), { stillOpen: true, background: false });
});

test('force stop ends the app', async () => {
  const { adapter } = setup({ open: ['Code.exe'], closes: false });
  await adapter.forceStop(code);
  assert.equal(await state(adapter), 'stopped');
});

test('is unavailable when Windows does not list the programs', async () => {
  const adapter = createAppAdapter({ run: async () => ({}), programs: async () => null, exists: () => true });
  assert.equal(await state(adapter), 'unavailable');
});
