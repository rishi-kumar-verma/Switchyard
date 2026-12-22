import { existsSync, readFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { findFiles, onPath } from './files.js';

const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));

// Services that Windows itself brings are left out, except the web server.
const SERVICES = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$me = [Security.Principal.WindowsIdentity]::GetCurrent()
$list = Get-CimInstance Win32_Service -Property Name,DisplayName,PathName,StartMode |
  Where-Object { $_.PathName -and ($_.Name -eq 'W3SVC' -or -not $_.PathName.Trim('"').StartsWith($env:SystemRoot, 'OrdinalIgnoreCase')) } |
  ForEach-Object { @{ name = $_.Name; title = $_.DisplayName; path = $_.PathName; start = $_.StartMode } }
ConvertTo-Json -Compress -InputObject @{ sid = $me.User.Value; admin = ([Security.Principal.WindowsPrincipal]$me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator); services = @($list) }`;
const START_MENU = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$shell = New-Object -ComObject WScript.Shell
$list = Get-ChildItem ([Environment]::GetFolderPath('CommonStartMenu')), ([Environment]::GetFolderPath('StartMenu')) -Recurse -Filter *.lnk |
  ForEach-Object { @{ name = $_.BaseName; exe = $shell.CreateShortcut($_.FullName).TargetPath } } |
  Where-Object { $_.exe -like '*.exe' -and -not $_.exe.StartsWith($env:SystemRoot, 'OrdinalIgnoreCase') }
ConvertTo-Json -Compress -InputObject @($list)`;

function read(path) {
  try { return readFileSync(path, 'utf8'); } catch { return ''; }
}
const clean = (text) => text?.trim().replace(/^["']|["']$/g, '').replaceAll('/', '\\');
const portIn = (text, pattern) => Number(pattern.exec(text)?.[1]) || null;
/** The value after an option such as -D or --config, with or without quotes and "=". */
const option = (command, name) => {
  const match = new RegExp(`(?:^|\\s)${name}(?:=|\\s+)(?:"([^"]+)"|(\\S+))`, 'i').exec(command);
  return match?.[1] ?? match?.[2] ?? null;
};
/** The program at the start of a service's command line. Without quotes, the path may still hold spaces. */
const programOf = (command) => /^"([^"]+)"/.exec(command)?.[1] ?? /^(.*?\.exe)(?:\s|$)/i.exec(command)?.[1] ?? command;

/** Port and log of each kind of server, taken from its own settings. */
const READERS = {
  postgres(command) {
    const data = option(command, '-D');
    if (!data) return {};
    const settings = read(win32.join(data, 'postgresql.conf'));
    const folder = clean(/^\s*log_directory\s*=\s*('[^']*'|\S+)/m.exec(settings)?.[1]) ?? 'log';
    return { port: portIn(settings, /^\s*port\s*=\s*'?(\d+)/m), log: { folder: win32.resolve(data, folder), pattern: '\\.log$' } };
  },
  mongo(command) {
    const file = option(command, '--config') ?? option(command, '-f');
    const settings = file ? read(file) : '';
    const log = clean(/^\s*path:\s*(.+)$/m.exec(settings)?.[1]) ?? clean(option(command, '--logpath'));
    return { port: portIn(settings, /^\s*port:\s*(\d+)/m), log: log ? { file: log } : null };
  },
  mysql(command, name) {
    const home = win32.dirname(win32.dirname(programOf(command)));
    const file = option(command, '--defaults-file') ?? win32.join(home, 'my.ini');
    // WAMP names the section after the service instead of [mysqld].
    const server = read(file).split(/^(?=\s*\[)/m).filter((part) => {
      const section = /^\s*\[([^\]]+)\]/.exec(part)?.[1].toLowerCase() ?? '';
      return /^(mysqld|mariadb|server)/.test(section) || section === name.toLowerCase();
    }).join('\n');
    const log = clean(/^\s*log[-_]error\s*=\s*(.+)$/im.exec(server)?.[1]);
    const data = clean(/^\s*datadir\s*=\s*(.+)$/im.exec(server)?.[1]);
    const port = portIn(server, /^\s*port\s*=\s*(\d+)/im);
    if (log) return { port, log: { file: win32.resolve(data ?? home, log) } };
    return { port, log: data ? { folder: win32.resolve(home, data), pattern: '\\.err$' } : null };
  },
  apache(command) {
    const home = option(command, '-d') ?? win32.dirname(win32.dirname(programOf(command)));
    const settings = read(win32.join(home, 'conf', 'httpd.conf'));
    const names = new Map([...settings.matchAll(/^\s*Define\s+(\S+)\s+"?([^"\r\n]+)"?/gim)].map((m) => [m[1], m[2].trim()]));
    const fill = (text) => text?.replace(/\$\{(\w+)\}/g, (whole, name) => names.get(name) ?? whole);
    const log = clean(fill(fill(/^\s*ErrorLog\s+"?([^"\r\n|]+)"?/im.exec(settings)?.[1]))) ?? 'logs\\error.log';
    return { port: portIn(settings, /^\s*Listen\s+(?:\S+:)?(\d+)/im), log: { file: win32.resolve(home, log) } };
  },
};

const idOf = (service) => `service-${service.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-')}`;
/** The version in a service's name or folder: postgresql-x64-15, MySQL80, tomcat10. */
function versionOf(name, entry) {
  const rest = name.replace(/x64|x86|(?:win|wamp|apache|mysqld?|mariadb)(?:32|64)/gi, '');
  if (entry.name === 'MySQL') return /mysql(\d)(\d)$/i.exec(name)?.slice(1).join('.') ?? '';
  if (entry.name === 'SQL Server') return /\$(.+)$/.exec(name)?.[1] ?? '';
  return ['PostgreSQL', 'Tomcat'].includes(entry.name) ? /(\d+(?:\.\d+)*)\s*$/.exec(rest)?.[1] ?? '' : '';
}

/** Turns the services of a PC into tools. Those the catalog does not know are left out. */
export function toolsFromServices(services) {
  const found = services.flatMap(({ name, path, start }) => {
    const entry = catalog.services.find((e) => new RegExp(e.match, 'i').test(name));
    if (!entry) return [];
    const { port = null, log = null } = (entry.reader && READERS[entry.reader](path, name)) || {};
    const bundle = /\\(wamp|xampp|laragon)[^\\]*\\/i.exec(path)?.[1].toUpperCase();
    return [{
      id: idOf(name), kind: 'service', name: [entry.name, versionOf(name, entry)].filter(Boolean).join(' '),
      group: bundle === 'LARAGON' ? 'Laragon' : bundle ?? entry.group, service: name, port: port ?? entry.port ?? null, usualPort: entry.port,
      include: start === 'Auto', ...(log ? { log } : {}), needs: entry.requires,
    }];
  });
  const order = (tool) => catalog.services.findIndex((e) => tool.name.startsWith(e.name));
  const count = (name) => found.filter((t) => t.name === name).length;
  return found.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name, 'en', { numeric: true })).map(({ needs, ...tool }) => {
    // The one it names in its own name comes first: pgagent-pg15 belongs to postgresql-x64-15.
    const candidates = needs ? found.filter((t) => new RegExp(needs, 'i').test(t.service)) : [];
    const digits = /(\d+)$/.exec(tool.service)?.[1];
    const needed = candidates.find((t) => digits && t.service.endsWith(digits)) ?? candidates[0];
    return {
      ...tool, name: count(tool.name) > 1 ? `${tool.name} (${tool.service})` : tool.name, ...(needed ? { requires: [needed.id] } : {}),
    };
  });
}

/** Finds the engines and apps of the catalog. `links` are the programs in the Start menu, for unusual folders. */
export function toolsFromFiles({ env = process.env, links = [] } = {}) {
  const linked = new Map(links.map(({ exe }) => [win32.basename(exe).toLowerCase(), exe]));
  const locate = ({ program, places }) => places.flatMap((place) => findFiles(place, env))[0]
    ?? onPath(program, env)[0] ?? [linked.get(program.toLowerCase())].find((exe) => exe && existsSync(exe));
  const tool = ({ places: _, program: __, winget: ___, ...entry }, exe) => ({ ...entry, exe, include: false });
  return [
    ...catalog.engines.map((e) => [e, locate(e)]).filter(([, exe]) => exe).map(([e, exe]) => tool(e, exe)),
    ...catalog.apps.map((e) => [e, locate(e)]).filter(([, exe]) => exe).map(([e, exe]) => tool({ ...e, kind: 'app', group: 'Apps' }, exe)),
  ];
}

const NOT_AN_APP = /(?:^|\\)(?:unins|uninstall|setup|update)[^\\]*\.exe$/i;

/** Finds the development tools of this PC. Looks again on request. */
export function createDetector({ run, env = process.env }) {
  let services = [];
  let links = [];
  let tools = [];
  let account = { sid: null, admin: false };
  const problems = [];
  let looking = 0;

  async function ask(script, timeoutMs, what) {
    const { code, stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeoutMs });
    try {
      if (code === 0) return JSON.parse(stdout);
    } catch { /* reported below */ }
    problems.push(`Windows did not list ${what}.`);
    return null;
  }

  async function readServices() {
    const answer = await ask(SERVICES, 30000, 'its services');
    if (!answer) return;
    services = answer.services;
    account = { sid: answer.sid, admin: answer.admin };
  }
  const update = () => { tools = [...toolsFromServices(services), ...toolsFromFiles({ env, links })]; };

  return {
    items: () => tools,
    account: () => account,
    problems: () => problems,
    looking: () => looking > 0,
    /** Programs whose version is written in their file. Asking docker.exe would open Docker's settings, see engine.js. */
    programs: () => tools.filter((t) => t.id === 'docker' || t.kind === 'app').map(({ id, name, exe }) => ({ name, exe: (id === 'docker' && findFiles('%ProgramFiles%\\Docker\\Docker\\Docker Desktop.exe', env)[0]) || exe })),
    /** What the user may add: services and Start menu programs. Also covers what the catalog does not know. */
    available: () => ({
      services: services.map(({ name, title }) => ({ service: name, name: title })).sort((a, b) => a.name.localeCompare(b.name)),
      apps: [...new Map(links.filter((l) => !NOT_AN_APP.test(l.exe)).map((l) => [l.exe.toLowerCase(), l])).values()].sort((a, b) => a.name.localeCompare(b.name)),
    }),
    /** Services come first, because the Start menu takes a few seconds longer. */
    async refresh() {
      problems.length = 0;
      looking++;
      const slow = ask(START_MENU, 60000, 'the Start menu');
      await readServices();
      update();
      return { rest: slow.then((answer) => { if (answer) links = answer; update(); looking--; }) };
    },
    async services() {
      if (!services.length) await readServices();
      return toolsFromServices(services);
    },
  };
}
