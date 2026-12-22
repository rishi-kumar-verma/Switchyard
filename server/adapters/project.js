import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UserError } from '../errors.js';
import { readLines } from '../logs/lines.js';
import { RotatingFile } from '../logs/rotate.js';
import { childEnv, isAlive, portOwner, startTimes, wait } from '../processes.js';

/**
 * Runs project commands such as `npm run dev`.
 * @param {{ run: Function, dataDir: string, settleMs?: number,
 *           onLog?: (id: string, text: string, stream: string) => void, onExit?: (id: string) => void }} options
 */
export function createProjectAdapter({ run, dataDir, settleMs = 1500, onLog = () => {}, onExit = () => {} }) {
  const running = new Map(); // id -> { pid, started, child?, stopping? }
  const failures = new Map(); // id -> reason the last run ended badly
  const files = new Map();
  const savedPath = join(dataDir, 'running.json');
  const logPath = (id) => join(dataDir, 'logs', `${id}.log`);

  function saveRunning() {
    const list = [...running].filter(([, r]) => r.started).map(([id, r]) => ({ id, pid: r.pid, started: r.started }));
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(savedPath, JSON.stringify(list));
  }

  function log(id, text, stream) {
    // Dev servers print their address, and may pick another port than usual.
    const port = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d+)/.exec(text.replace(/\u001b\[[\d;]*m/g, ''))?.[1];
    const entry = running.get(id);
    if (port && entry && !entry.openPort) entry.openPort = Number(port);
    if (!files.has(id)) files.set(id, new RotatingFile(logPath(id)));
    files.get(id).write(`${text}\n`);
    onLog(id, text, stream);
  }

  /** The current run, dropping a recovered one that has ended since. */
  function current(id) {
    const entry = running.get(id);
    if (entry && !entry.child && !isAlive(entry.pid)) {
      running.delete(id);
      saveRunning();
      return undefined;
    }
    return entry;
  }

  async function start(item) {
    if (current(item.id)) return;
    failures.delete(item.id);
    if (!statSync(item.folder, { throwIfNoEntry: false })?.isDirectory()) {
      throw new UserError(`Folder not found: ${item.folder}`);
    }
    if (item.port) {
      const owner = await portOwner(run, item.port);
      if (owner) {
        throw new UserError(`Port ${item.port} is already in use by ${owner.name} (process ${owner.pid}). Close it, or change this project's port.`);
      }
    }

    const child = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${item.command}"`], {
      cwd: item.folder, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true, windowsVerbatimArguments: true,
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', (error) => reject(new UserError(`Could not run the command: ${error.message}`, 502)));
    });

    const entry = { pid: child.pid, child, started: null };
    running.set(item.id, entry);
    readLines(child.stdout, (line) => log(item.id, line, 'out'));
    readLines(child.stderr, (line) => log(item.id, line, 'err'));

    entry.ended = new Promise((resolve) => {
      child.once('exit', (code) => {
        if (running.get(item.id) === entry) running.delete(item.id);
        if (!entry.stopping && code !== 0) failures.set(item.id, `Stopped with exit code ${code}`);
        saveRunning();
        onExit(item.id);
        resolve(code);
      });
    });
    startTimes(run, [child.pid]).then((times) => {
      entry.started = times.get(child.pid) ?? null;
      if (running.get(item.id) === entry) saveRunning();
    });

    const code = await Promise.race([entry.ended, wait(settleMs).then(() => 0)]);
    if (code !== 0 && !entry.stopping) {
      throw new UserError(`The command stopped with exit code ${code}. Check the log.`, 502);
    }
  }

  async function stop(item) {
    failures.delete(item.id);
    const entry = current(item.id);
    if (!entry) return;
    entry.stopping = true;
    await run('taskkill.exe', ['/PID', String(entry.pid), '/T', '/F']);
    for (let tries = 0; isAlive(entry.pid); tries++) {
      if (tries === 50) {
        entry.stopping = false;
        throw new UserError(`${item.name} could not be stopped.`, 502);
      }
      await wait(100);
    }
    if (entry.child) await entry.ended;
    running.delete(item.id);
    saveRunning();
  }

  return {
    async status(items) {
      return new Map(items.map((item) => {
        const entry = current(item.id);
        if (entry) return [item.id, { state: 'running', openPort: entry.openPort }];
        const detail = failures.get(item.id);
        return [item.id, detail ? { state: 'failed', detail } : { state: 'stopped' }];
      }));
    },
    start,
    stop,
    /** Finds servers left running by a panel that crashed. */
    async recover() {
      let saved;
      try {
        saved = JSON.parse(readFileSync(savedPath, 'utf8'));
      } catch {
        return;
      }
      if (!Array.isArray(saved)) return;
      const times = await startTimes(run, saved.map((s) => s.pid));
      for (const { id, pid, started } of saved) {
        if (started && times.get(pid) === started) running.set(id, { pid, started });
      }
      saveRunning();
    },
    /** The last lines saved to disk for a project. */
    history(id, count = 500) {
      try {
        return readFileSync(logPath(id), 'utf8').split(/\r?\n/).slice(0, -1).slice(-count);
      } catch {
        return [];
      }
    },
    /** Deletes the saved output of a removed project. */
    forget(id) {
      files.delete(id);
      failures.delete(id);
      for (const path of [logPath(id), `${logPath(id)}.1`]) rmSync(path, { force: true });
    },
    async shutdown() {
      await Promise.allSettled([...running.keys()].map((id) => stop({ id, name: id })));
    },
  };
}
