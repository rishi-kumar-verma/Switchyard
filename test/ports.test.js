import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPorts, parseListening } from '../server/ports.js';
import { createProgramList } from '../server/program-list.js';
import { isAlive } from '../server/processes.js';
import { run } from '../server/run.js';

const NETSTAT = `
  Proto  Lokale Adresse         Remoteadresse          Status           PID
  TCP    0.0.0.0:5432           0.0.0.0:0              ABHÖREN          50
  TCP    127.0.0.1:3000         0.0.0.0:0              ABHÖREN          60
  TCP    127.0.0.1:3000         127.0.0.1:50111        HERGESTELLT      60
  TCP    [::]:5432              [::]:0                 ABHÖREN          50
  TCP    [::1]:8080             [::]:0                 ABHÖREN          70
  TCP    0.0.0.0:445            0.0.0.0:0              ABHÖREN          4
  UDP    0.0.0.0:3000           *:*                                     60
`;
const program = (pid, name, path, session = 1, started = 's') => [pid, { pid, name, path, session, started }];
const PROGRAMS = new Map([program(50, 'postgres', 'D:\\PG\\postgres.exe', 0), program(60, 'node', 'C:\\n\\node.exe'), program(70, 'wslrelay', 'C:\\w\\wslrelay.exe')]);

test('reads listening ports in any language, once per program', () => {
  assert.deepEqual(parseListening(NETSTAT), [
    { port: 445, pid: 4, open: true }, { port: 3000, pid: 60, open: false }, { port: 5432, pid: 50, open: true }, { port: 8080, pid: 70, open: false }]);
});

test('names the program and says what must not be stopped here', async () => {
  const ports = createPorts({ run: async () => ({ code: 0, stdout: NETSTAT }), details: async () => PROGRAMS, env: { SystemRoot: 'C:\\Windows' } });
  const [windows, node, pg, relay] = await ports.list([{ id: 'pg', name: 'PostgreSQL', state: 'running', port: 5432 }]);
  assert.deepEqual([windows.system, windows.keep], [true, 'Part of Windows']);
  assert.deepEqual([node.program, node.keep, node.system], ['node', null, false]);
  assert.deepEqual([pg.tool, pg.keep, pg.system], [{ id: 'pg', name: 'PostgreSQL' }, 'Stop PostgreSQL instead', false]);
  assert.equal(relay.keep, 'Belongs to containers or WSL');
});

test('never ends a program it should keep, or another one that took the same id', async () => {
  const calls = [];
  const ports = createPorts({ run: async (file) => { calls.push(file); return { code: 0, stdout: NETSTAT }; }, details: async () => PROGRAMS });
  await assert.rejects(ports.stop({ port: 445, pid: 4, started: null }), /Part of Windows/);
  await assert.rejects(ports.stop({ port: 5432, pid: 50, started: 's' }), /Windows service/);
  await assert.rejects(ports.stop({ port: 3000, pid: 61, started: 's' }), /no longer/);
  await assert.rejects(ports.stop({ port: 3000, pid: 60, started: 'other' }), /Another program/);
  assert.ok(!calls.includes('taskkill.exe'));
});

test('finds and ends a real program', async (t) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/dev-server.js', import.meta.url))], { stdio: ['ignore', 'pipe', 'ignore'] });
  const programs = createProgramList();
  t.after(() => { child.kill(); programs.close(); });
  let text = '';
  for await (const chunk of child.stdout) { text += chunk; if (/listening.*\n/.test(text)) break; }
  const port = Number(/(\d+)\s*$/.exec(text)[1]);
  const ports = createPorts({ run, details: programs.details });
  const entry = (await ports.list()).find((p) => p.port === port);
  assert.deepEqual([entry.pid, entry.program, entry.keep, entry.open], [child.pid, 'node', null, false]);
  await ports.stop(entry);
  assert.equal(isAlive(child.pid), false);
});
