import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const LOCK_FILES = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun']];
const USUAL = ['dev', 'start', 'serve'];

/** Commands to offer for a folder, read from the scripts in its package.json. */
export function suggestCommands(folder) {
  if (typeof folder !== 'string' || !isAbsolute(folder)) return [];
  let scripts;
  try {
    scripts = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).scripts;
  } catch {
    return [];
  }
  const manager = LOCK_FILES.find(([file]) => existsSync(join(folder, file)))?.[1] ?? 'npm';
  const names = Object.keys(scripts ?? {}).filter((name) => /^[\w.:-]+$/.test(name));
  const rank = (name) => (USUAL.includes(name) ? USUAL.indexOf(name) : USUAL.length);
  return names.sort((a, b) => rank(a) - rank(b)).map((name) => `${manager} run ${name}`);
}
