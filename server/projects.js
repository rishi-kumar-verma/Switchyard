import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { UserError } from './errors.js';
import { childEnv, inTurns } from './processes.js';
import { projectKind, suggestCommands } from './project-scripts.js';

const SKIP = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', 'bin', 'obj', 'venv', 'env', '__pycache__', 'windows', 'program files', 'program files (x86)', 'programdata', 'appdata', '$recycle.bin']);
const DEEPEST = 3;
const MOST_FOLDERS = 4000;
const MOST_PROJECTS = 150;

const isFolder = (path) => Boolean(statSync(path, { throwIfNoEntry: false })?.isDirectory());
const isInside = (folder, parent) => {
  const path = relative(resolve(parent), resolve(folder));
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
};

/** Looks for projects in a folder, a few levels deep. It does not look inside a project it found. */
export async function findProjects(root) {
  const found = [];
  let level = [root];
  let looked = 0;
  let cut = false;
  for (let depth = 0; depth <= DEEPEST && level.length; depth++) {
    const next = [];
    await inTurns(level, 8, async (folder) => {
      if (++looked > MOST_FOLDERS || found.length >= MOST_PROJECTS) { cut = true; return; }
      const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
      const names = entries.map((e) => e.name);
      const kind = projectKind(names);
      if (depth > 0 && (kind || names.includes('.git'))) {
        found.push({ name: basename(folder), folder, kind: kind ?? 'Git', commands: suggestCommands(folder).slice(0, 6) });
        return;
      }
      for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name.toLowerCase())) next.push(join(folder, e.name));
    });
    level = next;
  }
  return { projects: found.sort((a, b) => a.folder.localeCompare(b.folder)), cut };
}

/** Branch, changes and last commit of a folder, or null if it is not in a Git repository. */
export async function gitInfo(run, folder) {
  // Reads only: no locks that could disturb a Git command of yours, and no helper program from the repository's settings.
  const git = (...args) => run('git.exe', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', folder, ...args], { timeoutMs: 10000 });
  const [status, log] = await Promise.all([git('status', '--porcelain=v2', '--branch'), git('log', '-1', '--format=%ct%x09%s')]);
  if (status.missing || status.code !== 0) return null;
  const lines = status.stdout.split(/\r?\n/).filter(Boolean);
  const head = (name) => lines.find((l) => l.startsWith(`# branch.${name} `))?.slice(name.length + 10);
  const [, ahead, behind] = /^\+(\d+) -(\d+)$/.exec(head('ab') ?? '') ?? [];
  const [time, ...subject] = log.code === 0 ? log.stdout.trim().split('\t') : [];
  return {
    branch: head('head') === '(detached)' ? `at ${head('oid')?.slice(0, 7)}` : head('head') ?? '', changes: lines.filter((l) => !l.startsWith('#')).length,
    ahead: Number(ahead ?? 0), behind: Number(behind ?? 0), commit: time ? { time: Number(time) * 1000, subject: subject.join('\t') } : null,
  };
}

function launchProgram(file, args, cwd) {
  return new Promise((done, reject) => {
    const child = spawn(file, args, { cwd, detached: true, stdio: 'ignore', env: childEnv() });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); done(); });
  });
}

/** Finds the user's projects and opens their folders. */
export function createProjects({ run, config, editors, launch = launchProgram }) {
  const known = (folder) => typeof folder === 'string' && isAbsolute(folder) && isFolder(folder)
    && (config.items().some((i) => i.folder && resolve(i.folder) === resolve(folder)) || (config.projectsFolder && isInside(folder, config.projectsFolder)));

  return {
    async found() {
      const folder = config.projectsFolder;
      if (!folder) return { folder: null, projects: [], cut: false };
      if (!isFolder(folder)) return { folder, projects: [], cut: false, problem: `Folder not found: ${folder}` };
      const { projects, cut } = await findProjects(folder);
      const added = new Map(config.items().filter((i) => i.kind === 'project').map((i) => [resolve(i.folder).toLowerCase(), i.id]));
      const git = await inTurns(projects, 6, (p) => gitInfo(run, p.folder));
      return { folder, cut, projects: projects.map((p, i) => ({ ...p, git: git[i], added: added.get(resolve(p.folder).toLowerCase()) ?? null })) };
    },
    setFolder(input) {
      const folder = typeof input === 'string' ? input.trim().replace(/^"(.*)"$/, '$1') : '';
      if (!isAbsolute(folder) || !isFolder(folder)) throw new UserError(`Folder not found: ${folder || '(empty)'}. Enter the full path.`);
      config.setProjectsFolder(resolve(folder));
    },
    git: (folder) => gitInfo(run, folder),
    editors: () => editors().map(({ id, name }) => ({ id, name })),
    /** Opens a folder in a code editor, a terminal or File Explorer. Only folders the panel shows. */
    async open(folder, target) {
      if (!known(folder)) throw new UserError('The panel does not know this folder.', 403);
      try {
        if (target === 'explorer') return await launch('explorer.exe', [folder], folder);
        // The folder is passed as the place to start in, never as part of a command.
        if (target === 'terminal') {
          return await launch('wt.exe', ['-d', '.'], folder).catch(() => launch('cmd.exe', ['/d', '/c', 'start', 'powershell.exe', '-NoLogo'], folder));
        }
        const editor = editors().find((e) => e.id === target);
        if (!editor) throw new UserError('That editor was not found on this PC.', 404);
        return await launch(editor.exe, [folder], folder);
      } catch (error) {
        throw error instanceof UserError ? error : new UserError(`It could not be opened: ${error.message}`, 502);
      }
    },
  };
}
