import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import { UserError } from '../errors.js';
import { childEnv, expandPath, wait } from '../processes.js';

function launchDetached(exe) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [], { detached: true, stdio: 'ignore', env: childEnv(), cwd: win32.dirname(exe) });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

/**
 * Opens and closes desktop apps. An app counts as running while its program name does.
 * `programs` answers with the names from createProgramList.
 */
export function createAppAdapter({
  run, programs, pollMs = 500, timeoutMs = 10000, env = process.env, exists = existsSync, launch = launchDetached,
}) {
  const exePath = (item) => expandPath(item.exe, env);
  const program = (item) => win32.basename(exePath(item));
  const listedIn = (names, item) => names.has(program(item).toLowerCase().replace(/\.exe$/, ''));

  async function isOpen(item) {
    const names = await programs();
    if (!names) throw new UserError('Windows did not list the running programs. Try again.', 502);
    return listedIn(names, item);
  }

  async function becomes(item, open) {
    const deadline = Date.now() + timeoutMs;
    while ((await isOpen(item)) !== open) {
      if (Date.now() > deadline) return false;
      await wait(pollMs);
    }
    return true;
  }

  return {
    async status(items) {
      const names = await programs();
      return new Map(items.map((item) => {
        if (!exists(exePath(item))) return [item.id, { state: 'unavailable', detail: 'Not installed' }];
        if (!names) return [item.id, { state: 'unavailable', detail: 'Windows did not list the running programs' }];
        return [item.id, { state: listedIn(names, item) ? 'running' : 'stopped' }];
      }));
    },
    async start(item) {
      if (!exists(exePath(item))) throw new UserError(`${item.name} is not installed at ${exePath(item)}.`, 404);
      try {
        await launch(exePath(item));
      } catch (error) {
        throw new UserError(`${item.name} could not be opened: ${error.message}`, 502);
      }
      if (!(await becomes(item, true))) throw new UserError(`${item.name} did not open.`, 504);
    },
    /** Asks the app to close, like clicking its X, so it can still ask about unsaved work. */
    async stop(item) {
      // taskkill reports failure for windowless helper processes, so check the result instead.
      await run('taskkill.exe', ['/IM', program(item)]);
      return { stillOpen: !(await becomes(item, false)) };
    },
    async forceStop(item) {
      await run('taskkill.exe', ['/IM', program(item), '/F']);
      if (!(await becomes(item, false))) throw new UserError(`${item.name} could not be stopped.`, 502);
    },
  };
}
