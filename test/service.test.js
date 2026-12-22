import test from 'node:test';
import assert from 'node:assert/strict';
import { createServiceAdapter } from '../server/adapters/service.js';

// Text recorded from sc.exe on the PC this was built for.
const query = (name, code, word, exit = '0  (0x0)') => `
SERVICE_NAME: ${name} \r
        TYPE               : 10  WIN32_OWN_PROCESS  \r
        STATE              : ${code}  ${word} \r
        WIN32_EXIT_CODE    : ${exit}\r
        SERVICE_EXIT_CODE  : 0  (0x0)\r
        CHECKPOINT         : 0x0\r
        WAIT_HINT          : 0x0\r
`;
const MISSING = { code: 1060, stdout: '[SC] EnumQueryServicesStatus:OpenService FAILED 1060:\r\n\r\nThe specified service does not exist as an installed service.\r\n', stderr: '' };
const DENIED = { code: 5, stdout: '[SC] StartService: OpenService FAILED 5:\r\n\r\nAccess is denied.\r\n', stderr: '' };
const db = { id: 'db', name: 'MariaDB', service: 'wampmariadb64' };

/** `states` are the answers to successive queries; the last one repeats. */
function setup(states, control = { code: 0, stdout: '', stderr: '' }, options = {}) {
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, ...args].join(' '));
    if (args[0] !== 'query') return control;
    const next = states.length > 1 ? states.shift() : states[0];
    return typeof next === 'string' ? { code: 0, stdout: next, stderr: '' } : next;
  };
  return { calls, adapter: createServiceAdapter({ run, pollMs: 1, timeoutMs: 200, ...options }) };
}
const RUNNING = query('x', 4, 'RUNNING');
const STOPPED = query('x', 1, 'STOPPED', '1077  (0x435)');
const STARTING = query('x', 2, 'START_PENDING');
const STOPPING = query('x', 3, 'STOP_PENDING');

for (const [text, state] of [[RUNNING, 'running'], [STOPPED, 'stopped'], [STARTING, 'starting'], [STOPPING, 'stopping'], [MISSING, 'unavailable']]) {
  test(`reads the ${state} state`, async () => {
    const { adapter } = setup([text]);
    assert.equal((await adapter.status([db])).get('db').state, state);
  });
}

test('reads the state on a Windows in another language', async () => {
  const german = RUNNING.replace('TYPE ', 'TYP ').replace('STATE ', 'STATUS ').replace('WIN32_EXIT_CODE', 'WIN32_BEENDIGUNGSCODE');
  assert.equal((await setup([german]).adapter.status([db])).get('db').state, 'running');
});

test('start waits until the service is running', async () => {
  const { adapter, calls } = setup([STARTING, STARTING, RUNNING]);
  await adapter.start(db);
  assert.deepEqual(calls, ['sc.exe start wampmariadb64', ...Array(3).fill('sc.exe query wampmariadb64')]);
});

test('stop waits until the service has stopped', async () => {
  const { adapter, calls } = setup([STOPPING, STOPPED]);
  await adapter.stop(db);
  assert.equal(calls[0], 'sc.exe stop wampmariadb64');
  assert.equal(calls.length, 3);
});

test('access denied points to the one-time setup', async () => {
  const { adapter } = setup([STOPPED], DENIED);
  await assert.rejects(adapter.start(db), /setup-permissions/);
  await assert.rejects(adapter.stop(db), /setup-permissions/);
});

test('already running and already stopped are not errors', async () => {
  await setup([RUNNING], { code: 1056, stdout: '', stderr: '' }).adapter.start(db);
  await setup([STOPPED], { code: 1062, stdout: '', stderr: '' }).adapter.stop(db);
});

test('reports a service that stops again straight away, with its exit code', async () => {
  const { adapter } = setup([STARTING, query('x', 1, 'STOPPED', '1067  (0x42b)')]);
  await assert.rejects(adapter.start(db), /MariaDB stopped again.*1067/);
});

test('gives up when a service never finishes starting', async () => {
  const { adapter } = setup([STARTING], undefined, { timeoutMs: 20 });
  await assert.rejects(adapter.start(db), /MariaDB.*still starting/);
});

test('passes on any other reason Windows gives', async () => {
  const { adapter } = setup([STOPPED], { code: 1058, stdout: '[SC] StartService FAILED 1058:\r\n\r\nThe service cannot be started because it is disabled.\r\n', stderr: '' });
  await assert.rejects(adapter.start(db), /because it is disabled/);
});
