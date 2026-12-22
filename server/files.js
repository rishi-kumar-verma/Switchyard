import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { win32 } from 'node:path';
import { expandPath } from './processes.js';

/** Files matching a path in which `*` stands for part of one folder or file name. The newest version comes first. */
export function findFiles(pattern, env = process.env) {
  const path = expandPath(pattern, env);
  if (path.includes('%')) return []; // names something this PC does not have
  const [drive, ...parts] = path.split('\\');
  let found = [`${drive}\\`];
  for (const part of parts) {
    if (!part.includes('*')) {
      found = found.map((base) => win32.join(base, part));
      continue;
    }
    const wanted = new RegExp(`^${part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
    found = found.flatMap((base) => {
      let names = [];
      try { names = readdirSync(base); } catch { /* no such folder */ }
      return names.filter((name) => wanted.test(name)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((name) => win32.join(base, name));
    });
  }
  return found.filter((file) => existsSync(file));
}

// Programs from the Microsoft Store are links that existsSync cannot follow.
const isThere = (file) => existsSync(file) || Boolean(lstatSync(file, { throwIfNoEntry: false }));

/** Every place a program is found on PATH, in the order Windows looks. */
export function onPath(program, env = process.env) {
  const path = env[Object.keys(env).find((key) => key.toLowerCase() === 'path')] ?? '';
  const names = /\.\w+$/.test(program) ? [program] : ['.exe', '.cmd', '.bat'].map((end) => program + end);
  const files = path.split(';').map((folder) => folder.trim().replace(/^"|"$/g, '')).filter(Boolean)
    .flatMap((folder) => names.map((name) => win32.join(folder, name)).filter(isThere).slice(0, 1));
  return [...new Map(files.map((file) => [file.toLowerCase(), file])).values()];
}
