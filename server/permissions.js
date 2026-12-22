import { spawn } from 'node:child_process';
import { wait } from './processes.js';

/** Knows which services this account may not control yet, and opens the one-time setup. */
export function createPermissions({ run, root, services, account, onChange = () => {}, everyMs = 3000, forMs = 300000, launch }) {
  let missing = [];
  let waiting = false;
  launch ??= () => spawn('cmd.exe', ['/d', '/c', 'start', 'Switchyard setup', 'setup-permissions.cmd'], { cwd: root, detached: true, stdio: 'ignore' }).unref();

  async function check() {
    const { sid, admin } = account();
    const found = !sid || admin ? [] : (await Promise.all(services().map(async ({ name, service }) => {
      const { code, stdout } = await run('sc.exe', ['sdshow', service]);
      return code === 0 && !stdout.includes(`(A;;RPWP;;;${sid})`) ? name : null;
    }))).filter(Boolean);
    if (found.join('|') === missing.join('|')) return;
    missing = found;
    onChange();
  }

  return {
    missing: () => missing,
    check,
    /** Opens the setup window, where Windows asks the user. Then looks now and then whether it is done. */
    async setUp() {
      launch();
      if (waiting) return;
      waiting = true;
      const until = Date.now() + forMs;
      (async () => {
        while (missing.length && Date.now() < until) {
          await wait(everyMs);
          await check().catch(() => {});
        }
        waiting = false;
      })();
    },
  };
}
