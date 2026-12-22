import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { run } from '../server/run.js';

const library = fileURLToPath(new URL('../scripts/service-permissions.ps1', import.meta.url));
const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const ENTRY = `(A;;RPWP;;;${SID})`;
// Recorded from this PC. All six services had this same text.
const ORIGINAL = 'D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;SU)';
const AUDIT = 'S:(AU;FA;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;WD)';

async function ps(expression) {
  const { code, stdout, stderr } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `$ErrorActionPreference='Stop'; . '${library}'; ${expression}`]);
  return { code, out: stdout.trim(), err: stderr };
}

describe('service permissions', { concurrency: 3 }, () => {
  test('adds one start and stop entry and keeps every existing entry', async () => {
    assert.equal((await ps(`Add-ControlEntry '${ORIGINAL}' '${SID}'`)).out, ORIGINAL + ENTRY);
  });

  test('puts the entry before the audit part when there is one', async () => {
    assert.equal((await ps(`Add-ControlEntry '${ORIGINAL}${AUDIT}' '${SID}'`)).out, ORIGINAL + ENTRY + AUDIT);
  });

  test('running it twice changes nothing more', async () => {
    assert.equal((await ps(`Add-ControlEntry (Add-ControlEntry '${ORIGINAL}' '${SID}') '${SID}'`)).out, ORIGINAL + ENTRY);
  });

  test('undo gives back exactly the original text', async () => {
    assert.equal((await ps(`Remove-ControlEntry (Add-ControlEntry '${ORIGINAL}${AUDIT}' '${SID}') '${SID}'`)).out, ORIGINAL + AUDIT);
    assert.equal((await ps(`Remove-ControlEntry '${ORIGINAL}' '${SID}'`)).out, ORIGINAL);
  });

  test('refuses text it does not understand and ids that are not a user account', async () => {
    assert.notEqual((await ps(`Add-ControlEntry 'nonsense' '${SID}'`)).code, 0);
    for (const sid of ['WD', 'S-1-1-0', 'S-1-5-32-545', `${SID})(A;;GA;;;WD`]) {
      assert.notEqual((await ps(`Add-ControlEntry '${ORIGINAL}' '${sid}'`)).code, 0, sid);
    }
  });

  test('covers the services the panel finds on this PC, and only plain names', async () => {
    const list = await run(process.execPath, [fileURLToPath(new URL('../scripts/list-services.js', import.meta.url))]);
    assert.equal(list.code, 0);
    assert.equal((await ps('(Get-PanelServices) -join "|"')).out, list.stdout.trim().split(/\r?\n/).join('|'));
    assert.equal((await ps(`(Confirm-ServiceNames 'MSSQL$X','My Service') -join '|'`)).out, 'MSSQL$X|My Service');
    for (const name of ['a" -Command calc', 'a;b', 'a|b']) assert.notEqual((await ps(`Confirm-ServiceNames '${name}'`)).code, 0, name);
  });
});

test('setup and undo explain an error in plain words, before asking for admin rights', async () => {
  await Promise.all(['setup', 'undo'].map(async (name) => {
    const script = fileURLToPath(new URL(`../scripts/${name}-permissions.ps1`, import.meta.url));
    const { code, stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Sid', 'WD']);
    assert.equal(code, 1, name);
    assert.match(stdout, /Stopped early: Not a user account id: WD/);
  }));
});
