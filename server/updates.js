import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';
import { UserError } from './errors.js';
import { childEnv } from './processes.js';

const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
const WINGET_IDS = new Map(['versions', 'engines', 'apps'].flatMap((part) => catalog[part].filter((t) => t.winget).map((t) => [t.name, t.winget])));
const NPM_TOOLS = { npm: 'npm', pnpm: 'pnpm', Yarn: 'yarn' };
const NEEDS_RESTART = 0x8A150109; // winget: installed, but Windows must restart to finish
const PLAIN_VERSION = /^\d+(\.\d+)+$/;

const numbers = (version) => (version.match(/\d+/g) ?? []).map(Number);

/** Whether two programs name the same version: Git says 2.42.0.windows.2 where winget says 2.42.0.2. */
export function sameVersion(a, b) {
  const [x, y] = [numbers(a), numbers(b)];
  return [0, 1, 2].every((i) => (x[i] ?? 0) === (y[i] ?? 0));
}
export function isNewer(a, b) {
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
const isBig = (from, to) => numbers(from)[0] !== numbers(to)[0];

/** Rows of `winget upgrade`. Its headings are translated, so a row is known by its shape: id, version, version. */
export function parseWinget(stdout) {
  return stdout.split(/[\r\n]+/).flatMap((line) => {
    const match = /\s([\w+-]+(?:\.[\w+-]+)+)\s+(\d\S*)\s+(\d\S*)(?:\s+winget)?\s*$/.exec(line);
    return match ? [{ id: match[1], version: match[2], latest: match[3] }] : [];
  });
}

/** The lines of an installer that say something, without its progress bars. */
export function readable(output) {
  return output.split(/[\r\n]+/).map((line) => line.replace(/\x1b\[[\d;?]*[A-Za-z]/g, '').trim()).filter((line) => line && !/[█▒]/.test(line) && !/^[-\\|/ ]+$/.test(line));
}

function canWrite(folder) {
  const file = join(folder, `.switchyard-${process.pid}`);
  try {
    closeSync(openSync(file, 'wx'));
    rmSync(file);
    return true;
  } catch {
    return false;
  }
}

/** Starts an installer without a window of its own. Its output goes to a file, so it survives the panel. */
function launchInstaller({ file, args }, logFile) {
  mkdirSync(dirname(logFile), { recursive: true });
  const log = openSync(logFile, 'w');
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: ['ignore', log, log], windowsHide: true, env: childEnv() });
    closeSync(log);
    child.once('error', () => resolve(-1));
    child.once('exit', (code) => resolve(code ?? -1));
  }).then((code) => ({ code, output: readFileSync(logFile, 'utf8') }));
}

/**
 * Finds newer versions of the installed tools and installs them, one at a time.
 * An update is only offered for the copy that is really in use.
 */
export function createUpdates({ run, logFile, env = process.env, launch = launchInstaller, writable = canWrite, exists = existsSync }) {
  let checking = null;
  let found = new Map(); // tool name -> { name, latest, big, note, command }
  const jobs = new Map(); // tool name -> { name, state, text }
  let queue = Promise.resolve();

  const cmd = (...args) => ({ file: 'cmd.exe', args: ['/d', '/c', 'call', ...args] });
  const offer = (tool, latest, command) => (isNewer(latest, tool.version) ? { name: tool.name, latest, big: isBig(tool.version, latest), by: command.file === 'winget.exe' ? 'winget' : NPM_TOOLS[tool.name] ? 'npm' : 'pip', command } : null);

  async function fromNpm(tool) {
    const name = NPM_TOOLS[tool.name];
    const folder = win32.dirname(tool.path);
    if (!exists(win32.join(folder, 'node_modules', name, 'package.json'))) return null;
    const npm = win32.join(folder, 'npm.cmd');
    // A new major version of npm may not support the Node.js that is here.
    const range = name === 'npm' ? `npm@${numbers(tool.version)[0]}` : `${name}@latest`;
    const asked = cmd(exists(npm) ? npm : 'npm', 'view', range, 'version', '--json');
    const { code, stdout } = await run(asked.file, asked.args, { timeoutMs: 30000 });
    if (code !== 0) return null;
    const answer = [JSON.parse(stdout)].flat().filter((v) => PLAIN_VERSION.test(v)).sort((a, b) => (isNewer(a, b) ? 1 : -1)).at(-1);
    return answer ? offer(tool, answer, cmd(exists(npm) ? npm : 'npm', 'install', '--global', '--prefix', folder, `${name}@${answer}`)) : null;
  }

  async function fromPip(tool) {
    const home = win32.dirname(win32.dirname(tool.path));
    const python = win32.join(home, 'python.exe');
    if (!exists(python)) return null;
    const { code, stdout } = await run(python, ['-m', 'pip', 'index', 'versions', 'pip', '--disable-pip-version-check'], { timeoutMs: 30000 });
    const latest = code === 0 && /^pip \((\d[\d.]*)\)/m.exec(stdout)?.[1];
    if (!latest) return null;
    const update = offer(tool, latest, { file: python, args: ['-m', 'pip', 'install', '--upgrade', `pip==${latest}`] });
    // Without write access pip would quietly install a second copy somewhere else.
    if (update && !writable(win32.join(home, 'Lib', 'site-packages'))) return { ...update, command: null, note: `Needs an administrator terminal: "${python}" -m pip install --upgrade pip` };
    return update;
  }

  const nvm = (tool) => tool.name === 'Node.js' && (/\\nvm/i.test(tool.path) || (env.NVM_SYMLINK && tool.path.toLowerCase().startsWith(`${env.NVM_SYMLINK.toLowerCase()}\\`)));

  async function look(tools) {
    const problems = [];
    const installed = tools.filter((t) => t.version && t.path);
    const [winget, ...others] = await Promise.all([
      run('winget.exe', ['upgrade', '--source', 'winget', '--disable-interactivity'], { timeoutMs: 90000 }),
      ...installed.filter((t) => NPM_TOOLS[t.name]).map((t) => fromNpm(t).catch(() => null)),
      ...installed.filter((t) => t.name === 'pip').map((t) => fromPip(t).catch(() => null)),
    ]);
    if (winget.missing) problems.push('winget is not on this PC, so most updates cannot be found. It comes with "App Installer" in the Microsoft Store.');
    else if (winget.code !== 0) problems.push(`winget could not look for updates. ${readable(winget.stdout).at(-1) ?? ''}`.trim());
    const rows = parseWinget(winget.stdout);
    const result = new Map(others.filter(Boolean).map((u) => [u.name, u]));
    for (const tool of installed) {
      if (nvm(tool)) {
        result.set(tool.name, { name: tool.name, latest: null, big: false, command: null, note: `Managed by nvm. To update: nvm install ${numbers(tool.version)[0]}, then nvm use ${numbers(tool.version)[0]}` });
        continue;
      }
      const row = !result.has(tool.name) && rows.find((r) => sameVersion(r.version, tool.version) && WINGET_IDS.get(tool.name)?.some((id) => r.id === id || r.id.startsWith(`${id}.`)));
      const update = row && offer(tool, row.latest, { file: 'winget.exe', args: ['upgrade', '--id', row.id, '--exact', '--source', 'winget', '--disable-interactivity', '--accept-package-agreements', '--accept-source-agreements'] });
      if (update) result.set(tool.name, update);
    }
    found = result;
    return problems;
  }

  async function install(job, { command, latest }) {
    job.state = 'running';
    const { code, output } = await launch(command, logFile);
    const lines = readable(output);
    if (code === 0 || code >>> 0 === NEEDS_RESTART) {
      job.state = 'done';
      job.text = code === 0 ? `Updated to ${latest}.` : `Updated to ${latest}. Restart Windows to finish.`;
      found.delete(job.name);
    } else {
      job.state = 'failed';
      job.text = lines.slice(-4).join('\n') || `The installer stopped with code ${code}.`;
    }
  }

  return {
    /** Asks winget, npm and pip. The answers are kept until `again`. */
    async check(tools, again = false) {
      if (again) checking = null;
      checking ??= look(tools).catch((error) => { checking = null; throw error; });
      const problems = await checking;
      return { updates: [...found.values()].map(({ command, ...u }) => ({ ...u, ready: Boolean(command) })), problems, jobs: [...jobs.values()] };
    },
    jobs: () => [...jobs.values()],
    /** Puts updates in the queue. Windows installs one program at a time. */
    start(names) {
      const wanted = Array.isArray(names) ? [...new Set(names)] : [];
      if (!wanted.length || wanted.some((name) => !found.get(name)?.command)) throw new UserError('There is no update for that tool. Check again first.', 409);
      for (const name of wanted) {
        if (['waiting', 'running'].includes(jobs.get(name)?.state)) continue;
        const job = { name, state: 'waiting', text: '' };
        jobs.set(name, job);
        const update = found.get(name);
        queue = queue.then(() => install(job, update)).catch((error) => { job.state = 'failed'; job.text = error.message; });
      }
      return queue;
    },
  };
}
