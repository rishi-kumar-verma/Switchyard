import { hideSecret } from './details.js';
import { UserError } from './errors.js';
import { isAlive, wait } from './processes.js';

const WSL = /^vmmem/i;
const FLAG_SECRET = /((?:--?|\/)[\w-]*(?:pass|pwd|secret|token|key|auth)[\w-]*[=:\s]+)("[^"]*"|\S+)/gi;

/** The command of a process without its passwords, starting with what it runs instead of with its own path. */
export function shortCommand(command, name) {
  const rest = command.replace(/^\s*("[^"]*"|\S+)\s*/, '');
  return hideSecret('', (rest || name).replace(FLAG_SECRET, '$1••••••'));
}

/** The process and everything that started it. */
export function ancestors(all, pid) {
  const found = new Set();
  for (let p = all.get(pid); p && !found.has(p.pid); p = parentOf(all, p)) found.add(p.pid);
  return found;
}
// Windows reuses ids, so an older process is the parent and a younger one is a stranger.
function parentOf(all, p) {
  const parent = all.get(p.parent);
  return parent && parent.pid !== p.pid && parent.created <= p.created ? parent : null;
}

/** Shows what a program's processes do, and closes them to free memory. */
export function createPrograms({ run, helper, env = process.env, self = process.pid, closeMs = 8000, pollMs = 400 }) {
  const windows = `${(env.SystemRoot ?? 'C:\\Windows').toLowerCase()}\\`;

  async function everyProcess() {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | ForEach-Object { @{ pid = $_.ProcessId; parent = $_.ParentProcessId; name = $_.Name; command = [string]$_.CommandLine; bytes = $_.WorkingSetSize; created = $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }) } })"], { timeoutMs: 30000 });
    try {
      return new Map(JSON.parse(stdout).map((p) => [p.pid, { ...p, name: p.name.replace(/\.exe$/i, '') }]));
    } catch {
      throw new UserError('Windows did not list the running programs. Try again.', 502);
    }
  }

  const same = (a, b) => a.toLowerCase() === b.toLowerCase();

  async function look(name) {
    if (typeof name !== 'string' || !name) throw new UserError('Program not found.', 404);
    const all = await everyProcess();
    const mine = [...all.values()].filter((p) => same(p.name, name));
    const [known, window] = [await helper.details(mine.map((p) => p.pid)) ?? new Map(), await helper.hasWindow(name)];
    const above = ancestors(all, self);
    const processes = mine.map((p) => {
      const { path, started, session } = known.get(p.pid) ?? {};
      let keep = null; // why it cannot be ended here
      if (p.pid === self) keep = 'This panel';
      else if (above.has(p.pid)) keep = 'This panel runs in it';
      else if (p.pid <= 4 || session === undefined || path?.toLowerCase().startsWith(windows)) keep = 'Part of Windows';
      else if (WSL.test(p.name)) keep = 'WSL';
      else if (session === 0) keep = 'A Windows service';
      else if (!started) keep = 'Runs as administrator';
      return { pid: p.pid, bytes: p.bytes, created: p.created, started: started ?? null, what: shortCommand(p.command, p.name), by: parentOf(all, p)?.name ?? null, keep };
    }).sort((a, b) => b.bytes - a.bytes);
    return { name, processes, canClose: window === true && processes.length > 0 && processes.every((p) => !p.keep) };
  }

  return {
    look,
    /** Asks a program to close, like clicking its X. It may still ask about unsaved work. */
    async close(name) {
      const { canClose, processes } = await look(name);
      if (!processes.length) throw new UserError('That program is not running any more.', 409);
      if (!canClose) throw new UserError('That program cannot be closed from here.', 409);
      await run('taskkill.exe', ['/IM', `${name}.exe`]);
      for (const until = Date.now() + closeMs; ; await wait(pollMs)) {
        const names = await helper.names();
        if (names && !names.has(name.toLowerCase())) return { closed: true };
        if (Date.now() > until) return { closed: false, background: await helper.hasWindow(name) === false };
      }
    },
    /** Ends one process with what it started. `started` says which one the user saw, because Windows reuses ids. */
    async end({ name, pid, started }) {
      const entry = (await look(name)).processes.find((p) => p.pid === pid);
      if (!entry || entry.started !== started) throw new UserError('That process has ended already.', 409);
      if (entry.keep) throw new UserError(`It cannot be ended from here. ${entry.keep}.`, 409);
      await run('taskkill.exe', ['/PID', String(pid), '/T', '/F']);
      for (let tries = 0; isAlive(pid); tries++) {
        if (tries === 30) throw new UserError('It could not be ended.', 502);
        await wait(100);
      }
    },
    async stopWsl() {
      const { code } = await run('wsl.exe', ['--shutdown'], { timeoutMs: 60000 });
      if (code !== 0) throw new UserError('WSL could not be shut down.', 502);
    },
  };
}
