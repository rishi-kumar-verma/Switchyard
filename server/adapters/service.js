import { UserError } from '../errors.js';
import { wait } from '../processes.js';

const STATES = {
  1: 'stopped', 2: 'starting', 3: 'stopping', 4: 'running',
  5: 'starting', 6: 'stopping', 7: 'stopped',
};
const ACCESS_DENIED = 5;
const NOT_INSTALLED = 1060;
const ALREADY = { start: 1056, stop: 1062 };
const GOAL = { start: 'running', stop: 'stopped' };

const SETUP_NEEDED = 'Windows refused: your account may not control this service yet. Choose "Allow control" at the top of the page, or double-click setup-permissions.cmd in the panel folder, then try again.';

/** Controls Windows services through sc.exe. */
export function createServiceAdapter({ run, pollMs = 400, timeoutMs = 30000 }) {
  async function query(item) {
    const { code, stdout } = await run('sc.exe', ['query', item.service]);
    if (code === NOT_INSTALLED) return { state: 'unavailable', detail: 'Not installed' };
    // Windows translates the labels, so go by position: type, state, exit code.
    const [, stateCode, exitCode] = [...stdout.matchAll(/^[ \t]+[^:\r\n]+:\s*([0-9a-fx]+)/gim)].map((m) => m[1]);
    const state = STATES[stateCode];
    if (!state) return { state: 'unavailable', detail: 'Windows did not report a state' };
    return { state, exitCode: Number(exitCode) || 0 };
  }

  async function control(action, item) {
    const { code, stdout } = await run('sc.exe', [action, item.service]);
    if (code === ACCESS_DENIED) throw new UserError(SETUP_NEEDED, 403);
    if (code !== 0 && code !== ALREADY[action]) {
      const reason = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('[SC]')).join(' ');
      throw new UserError(`Windows could not ${action} ${item.name}. ${reason || `Error ${code}.`}`, 502);
    }

    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const now = await query(item);
      if (now.state === GOAL[action]) return;
      if (action === 'start' && now.state === 'stopped') {
        throw new UserError(`${item.name} stopped again straight away (Windows exit code ${now.exitCode}). Check its log.`, 502);
      }
      if (Date.now() > deadline) {
        const seconds = Math.round(timeoutMs / 1000);
        throw new UserError(`${item.name} is still ${action === 'start' ? 'starting' : 'stopping'} after ${seconds} seconds.`, 504);
      }
      await wait(pollMs);
    }
  }

  return {
    async status(items) {
      const results = await Promise.all(items.map(query));
      return new Map(items.map((item, i) => {
        const { state, detail } = results[i];
        return [item.id, detail ? { state, detail } : { state }];
      }));
    },
    start: (item) => control('start', item),
    stop: (item) => control('stop', item),
  };
}
