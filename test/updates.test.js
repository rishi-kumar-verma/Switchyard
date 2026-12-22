import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createUpdates, isNewer, parseWinget, readable, sameVersion } from '../server/updates.js';
import { tempDir } from './helpers.js';

// Headings as in German Windows. The rows are what counts.
const WINGET = `
   - 
Name                                         ID                     Version        Verfügbar      Quelle
-------------------------------------------------------------------------------------------------------
Git                                          Git.Git                2.42.0.2       2.56.1.2       winget
Microsoft Build of OpenJDK 11.0.20+8 (x64)   Microsoft.OpenJDK.11   11.0.20.8      11.0.33.102    winget
MongoDB 7.0.6 2008R2Plus SSL (64 bit)        MongoDB.Server         7.0.6          9.0.9          winget
Node.js                                      OpenJS.NodeJS.20       20.11.0        20.20.2        winget
WinHTTrack Website Copier                    XavierRoche.HTTrack    < 3.52.0       3.52.0         winget
Python 3.12.5 (64-bit)                       Python.Python.3.12     3.12.5         3.12.10
25 upgrades available.
`;
const TOOLS = [
  { name: 'Git', version: '2.42.0.windows.2', path: 'C:\\Git\\cmd\\git.exe' }, { name: 'Java', version: '11.0.20', path: 'C:\\jdk\\bin\\java.exe' },
  { name: 'Node.js', version: '22.22.0', path: 'C:\\node\\node.exe' }, { name: 'npm', version: '10.9.4', path: 'C:\\node\\npm.cmd' },
  { name: 'pnpm', version: '10.33.2', path: 'C:\\node\\pnpm.cmd' }, { name: 'pip', version: '24.2', path: 'C:\\Py\\Scripts\\pip.exe' }, { name: 'Go', version: null },
];

function setup(t, { winget = { code: 0, stdout: WINGET }, tools = TOOLS, ...options } = {}) {
  const launched = [];
  const run = async (file, args) => {
    if (file === 'winget.exe') return winget;
    if (args.includes('pip')) return { code: 0, stdout: 'pip (26.3.1)\nAvailable versions: 26.3.1, 26.3' };
    return { code: 0, stdout: args.includes('npm@10') ? '["10.9.4","10.9.10","10.9.9"]' : '"11.1.0"' };
  };
  const updates = createUpdates({
    run, logFile: join(tempDir(t), 'update.log'), env: {}, exists: () => true, writable: () => true,
    launch: async (command) => { launched.push(command); return { code: 0, output: '' }; }, ...options,
  });
  return { updates, launched, check: async () => new Map((await updates.check(tools)).updates.map((u) => [u.name, u])) };
}

test('compares versions as different programs write them', () => {
  assert.ok(sameVersion('2.42.0.windows.2', '2.42.0.2') && sameVersion('9.5', '9.5.0') && !sameVersion('22.22.0', '20.11.0'));
  assert.ok(isNewer('3.12.10', '3.12.5') && !isNewer('3.12.5', '3.12.10') && !isNewer('1.2', '1.2.0'));
});

test('reads winget rows in any language, and skips versions it is not sure of', () => {
  assert.deepEqual(parseWinget(WINGET).map((r) => r.id), ['Git.Git', 'Microsoft.OpenJDK.11', 'MongoDB.Server', 'OpenJS.NodeJS.20', 'Python.Python.3.12']);
});

test('offers updates only for the copy in use, and never for a database server', async (t) => {
  const found = await setup(t).check();
  assert.deepEqual([...found.keys()].sort(), ['Git', 'Java', 'npm', 'pip', 'pnpm']); // winget knows Node.js 20, but 22 is in use
  assert.deepEqual([found.get('Git').latest, found.get('Git').big, found.get('npm').latest, found.get('pnpm').big], ['2.56.1.2', false, '10.9.10', true]);
});

test('explains what it cannot update itself', async (t) => {
  const tools = [{ name: 'Node.js', version: '22.22.0', path: 'C:\\nvm4w\\nodejs\\node.exe' }, TOOLS[5]];
  const { check, updates } = setup(t, { tools, env: { NVM_SYMLINK: 'C:\\nvm4w\\nodejs' }, writable: () => false });
  const found = await check();
  assert.match(found.get('Node.js').note, /nvm install 22/);
  assert.match(found.get('pip').note, /administrator/);
  assert.throws(() => updates.start(['pip']), /no update/);
});

test('says when winget is missing', async (t) => {
  const { updates } = setup(t, { winget: { code: -1, stdout: '', missing: true } });
  assert.match((await updates.check(TOOLS)).problems[0], /winget is not on this PC/);
});

test('installs one at a time, and only what was found', async (t) => {
  let [now, most] = [0, 0];
  const ids = [];
  const { updates, check } = setup(t, { launch: async ({ args }) => {
    most = Math.max(most, ++now);
    ids.push(args.find((a) => /Git\.Git|OpenJDK/.test(a)));
    await new Promise((r) => setTimeout(r, 5));
    now--;
    return ids.length === 1 ? { code: 0, output: '' } : { code: 5, output: '  ██▒▒ 10%\r\n   -\r\nYou cancelled the installation.\r\n' };
  } });
  await check();
  assert.throws(() => updates.start(['MongoDB']), /no update/);
  assert.throws(() => updates.start('Git'), /no update/);
  const done = updates.start(['Git', 'Java']);
  assert.deepEqual(updates.jobs().map((j) => j.state), ['waiting', 'waiting']);
  updates.start(['Java']); // asked twice, installed once
  await done;
  assert.equal(most, 1);
  assert.deepEqual(ids, ['Git.Git', 'Microsoft.OpenJDK.11']);
  assert.deepEqual(updates.jobs().map((j) => [j.state, j.text]), [['done', 'Updated to 2.56.1.2.'], ['failed', 'You cancelled the installation.']]);
});

test('runs a real program and keeps its last words', async (t) => {
  const { updates, check } = setup(t, { launch: undefined, tools: [TOOLS[5]] });
  await check(); // C:\Py\python.exe does not exist, so it cannot start
  await updates.start(['pip']);
  assert.deepEqual(updates.jobs()[0].state, 'failed');
  assert.deepEqual(readable('a\r\n\x1b[1mb\x1b[0m\r\n  \\\r\n'), ['a', 'b']);
});
