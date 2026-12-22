import { readFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import { onPath } from './files.js';
import { inTurns, wait } from './processes.js';

const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
const VERSION = /\d+(?:\.\d+)+[\w.+-]*/;
/** Makers write it freely: `3, 67, 0, 0`, or with a stray quote. */
const fileVersion = (text) => /\d+(?:(?:\.|,\s*)\d+)*/.exec(text ?? '')?.[0].replace(/,\s*/g, '.') ?? null;
const LETTERS = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

const processorTimes = () => os.cpus().reduce((sum, { times }) => {
  const total = Object.values(times).reduce((a, b) => a + b, 0);
  return { total: sum.total + total, idle: sum.idle + times.idle };
}, { total: 0, idle: 0 });

/** What this computer is doing, and which versions of the usual tools it has. */
export function createSystemInfo({ run, programs, env = process.env, disk = statfs }) {
  let last = null; // { at, times, value }
  let versions = null;
  const copies = new Map(); // file -> version of a copy that is not in use
  const slowDrives = new Set(); // such as a network drive that is not connected

  async function processor() {
    if (last && Date.now() - last.at < 800) return last.value;
    if (!last || Date.now() - last.at > 30000) {
      last = { times: processorTimes() };
      await wait(250);
    }
    const times = processorTimes();
    const total = times.total - last.times.total;
    const value = total > 0 ? Math.round((1 - (times.idle - last.times.idle) / total) * 100) : last.value ?? 0;
    last = { at: Date.now(), times, value };
    return value;
  }

  async function disks() {
    const found = await Promise.all(LETTERS.filter((l) => !slowDrives.has(l)).map(async (letter) => {
      try {
        const answer = await Promise.race([disk(`${letter}:\\`), wait(1500).then(() => null)]);
        if (!answer) slowDrives.add(letter);
        return answer?.blocks ? { name: `${letter}:`, total: answer.blocks * answer.bsize, free: answer.bavail * answer.bsize } : null;
      } catch {
        return null; // no such drive, or nothing in it
      }
    }));
    return found.filter(Boolean);
  }

  async function ask(file, args) {
    const script = /\.(cmd|bat)$/i.test(file);
    const answer = script
      ? await run('cmd.exe', ['/d', '/c', 'call', file, ...args], { timeoutMs: 15000 })
      : await run(file, args, { timeoutMs: 15000 });
    return (answer.code === 0 && VERSION.exec(answer.stdout || answer.stderr)?.[0]) || null;
  }

  /** The first program on PATH that answers, and the copies behind it. The Store puts a stand-in for Python there that does not answer. */
  async function versionOf({ name, program, args = ['--version'] }) {
    const files = onPath(program, env);
    for (const file of files) {
      const version = await ask(file, args);
      if (version) return { name, version, path: file, others: files.filter((f) => f !== file) };
    }
    return { name, version: null };
  }

  return {
    async now() {
      const [cpu, drives, heaviest] = await Promise.all([processor(), disks(), programs.heaviest()]);
      return {
        cpu, cores: os.cpus().length, model: os.cpus()[0]?.model.trim() ?? '', memory: { total: os.totalmem(), free: os.freemem() },
        disks: drives, uptime: os.uptime(), windows: `${os.version()} (${os.release()})`, heaviest: heaviest ?? [],
      };
    },
    versionAt(name, file) {
      if (!copies.has(file)) copies.set(file, ask(file, catalog.versions.find((v) => v.name === name)?.args ?? ['--version']));
      return copies.get(file);
    },
    /** Asking every tool takes a few seconds, so the answers are kept until `again`. */
    versions(apps = [], again = false) {
      if (again) {
        versions = null;
        copies.clear();
      }
      versions ??= (async () => {
        const tools = await inTurns(catalog.versions, 4, versionOf);
        const withFiles = await Promise.all(apps.map(async ({ name, exe }) => ({ name, version: fileVersion(await programs.fileVersion(exe)), path: exe, others: [] })));
        return [...tools, ...withFiles.filter((a) => a.version)];
      })().catch((error) => { versions = null; throw error; });
      return versions;
    },
  };
}
