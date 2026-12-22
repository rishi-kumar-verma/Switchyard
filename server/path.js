import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, win32 } from 'node:path';
import { UserError } from './errors.js';
import { expandPath, inTurns } from './processes.js';

const KEYS = { user: "[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)", machine: "[Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', $true)" };
const CHANGED = 3;
const DECLINED = 4;
const LONGEST = 8000; // Windows programs start to misread longer ones

const hash = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const encoded = (script) => Buffer.from(script, 'utf16le').toString('base64');
const parts = (value) => value.split(';').filter((p) => p.trim());

/** A folder as Windows sees it, for comparing. */
const normal = (entry, env) => expandPath(entry.trim().replace(/^"|"$/g, ''), env).replace(/\//g, '\\').replace(/(?!^\w:)\\+$/, '').toLowerCase();

/** The folders Windows searches, in its order: those of the system first, then those of the user. */
export function describe({ machine, user }, { env = process.env, exists = existsSync } = {}) {
  const seen = new Set();
  return [['machine', machine], ['user', user]].flatMap(([scope, value]) => parts(value).map((text) => {
    const key = normal(text, env);
    const folder = expandPath(text.trim().replace(/^"|"$/g, ''), env);
    const entry = { scope, text, folder, missing: !exists(folder), repeated: seen.has(key) };
    seen.add(key);
    return entry;
  }));
}

/**
 * How to make Windows find `file` before `winner`: which list, and which of its folders goes where.
 * Only folders that are on PATH already are moved, and never from the user's list to that of the system,
 * because then any program of the user could take the place of a system one.
 */
export function planUse(lists, file, winner, env = process.env) {
  const at = (scope, path) => parts(lists[scope]).findIndex((p) => normal(p, env) === normal(win32.dirname(path), env));
  for (const scope of ['machine', 'user']) {
    const to = at(scope, winner);
    if (to < 0) continue;
    const from = at(scope, file);
    if (from >= 0) return from > to ? { scope, from, to } : { reason: 'It already comes first.' };
    return { reason: at('user', file) >= 0 ? 'Windows searches the system folders first, and this copy is only in yours.' : 'Its folder is not on the saved PATH.' };
  }
  return { reason: 'The copy in use is not on the saved PATH.' };
}

export function moved(value, from, to) {
  const list = parts(value);
  list.splice(to, 0, ...list.splice(from, 1));
  return list.join(';');
}

// Setting any variable through .NET also tells open programs, such as Explorer, that PATH changed.
const TELL = "[Environment]::SetEnvironmentVariable('SWITCHYARD_CHANGED', $null, 'User')";
const READ = "$old = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')";
const CHECK = (before) => `$sha = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($old))).Replace('-', '').ToLower()
if ($sha -ne '${hash(before)}') { exit ${CHANGED} }`;
const WRITE = "$key.SetValue('Path', $new, 'ExpandString')\n$key.Close()";

/** Reads and changes the saved PATH. Every change can be undone, and none is made over a newer one. */
export function createPath({ run, undoFile, env = process.env, exists = existsSync, onChange = () => {}, versionAt }) {
  const powershell = (script, timeoutMs = 20000) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded(`$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n${script}`)], { timeoutMs });

  let known = null; // PATH as last seen, to tell which folders only this panel has

  async function read() {
    const { code, stdout } = await powershell(`[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$user = [string][Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$machine = [string][Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')
ConvertTo-Json -Compress @{ user = $user; machine = $machine }`);
    if (code !== 0) throw new UserError('Windows did not say what is on PATH. Try again.', 502);
    const lists = JSON.parse(stdout);
    known ??= lists;
    return lists;
  }

  function apply(lists) {
    const current = env[Object.keys(env).find((key) => key.toLowerCase() === 'path')] ?? '';
    onChange(combine(lists, current, known ?? lists));
    known = lists;
  }

  function check({ code }) {
    if (code === CHANGED) throw new UserError('PATH was changed by something else in the meantime. Look again first.', 409);
    if (code === DECLINED) throw new UserError('Windows was not given permission, so nothing was changed.', 403);
    if (code !== 0) throw new UserError('PATH could not be changed.', 502);
  }

  async function writeUser(before, after) {
    if (after.length > LONGEST) throw new UserError('PATH would become too long.');
    check(await powershell(`$key = ${KEYS.user}\n${READ}\n${CHECK(before)}
$new = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(after, 'utf8').toString('base64')}'))
${WRITE}\n${TELL}`));
  }

  /** The system's list may only be changed by an administrator, so Windows asks. Only positions are handed over. */
  async function moveMachine(before, from, to) {
    const inner = `$ErrorActionPreference = 'Stop'\n$key = ${KEYS.machine}\n${READ}\n${CHECK(before)}
$list = New-Object Collections.Generic.List[string]
$old.Split(';') | Where-Object { $_.Trim() } | ForEach-Object { $list.Add($_) }
$item = $list[${from}]; $list.RemoveAt(${from}); $list.Insert(${to}, $item)
$new = $list -join ';'\n${WRITE}`;
    check(await powershell(`try { $p = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded(inner)}' } catch { exit ${DECLINED} }
if ($p.ExitCode -ne 0) { exit $p.ExitCode }\n${TELL}`, 300000));
  }

  /** The PATH a new program gets. Folders only this panel was started with are kept, in front. */
  function combine(lists, current, before) {
    const saved = new Set([...parts(before.machine), ...parts(before.user)].map((p) => normal(p, env)));
    const extra = parts(current).filter((p) => !saved.has(normal(p, env)));
    return [...extra, ...parts(lists.machine), ...parts(lists.user)].map((p) => expandPath(p, env)).join(';');
  }

  const undoable = () => {
    try { return JSON.parse(readFileSync(undoFile, 'utf8')); } catch { return null; }
  };
  const remember = (change) => {
    mkdirSync(dirname(undoFile), { recursive: true });
    writeFileSync(undoFile, JSON.stringify(change, null, 2));
  };

  async function changeUser(lists, after, what) {
    await writeUser(lists.user, after);
    remember({ what, scope: 'user', before: lists.user, after: hash(after) });
    apply({ ...lists, user: after });
  }

  return {
    read,
    async list() {
      return { entries: describe(await read(), { env, exists }), undo: undoable()?.what ?? null };
    },
    /** For each other copy of a tool: why it cannot be put first, or whether Windows will ask. */
    async choices(tools) {
      const lists = await read();
      return inTurns(tools, 4, async (tool) => ({ ...tool, others: await inTurns(tool.others ?? [], 1, async (file) => {
        const plan = planUse(lists, file, tool.path, env);
        const version = plan.reason ? null : await versionAt(tool.name, file); // each takes a second or so
        return { path: file, version, reason: plan.reason ?? (version ? null : 'This copy does not answer.'), admin: plan.scope === 'machine' };
      }) }));
    },
    async use(tool, file) {
      if (!tool?.others?.includes(file) || !await versionAt(tool.name, file)) throw new UserError('That copy was not found. Check again first.', 404);
      const lists = await read();
      const plan = planUse(lists, file, tool.path, env);
      if (plan.reason) throw new UserError(plan.reason, 409);
      const what = `${tool.name}: ${win32.dirname(file)} before ${win32.dirname(tool.path)}`;
      const after = moved(lists[plan.scope], plan.from, plan.to);
      if (plan.scope === 'user') return changeUser(lists, after, what);
      await moveMachine(lists.machine, plan.from, plan.to);
      remember({ what, scope: 'machine', from: plan.to, to: plan.from, after: hash(after) });
      apply({ ...lists, machine: after });
    },
    async add(folder) {
      const text = typeof folder === 'string' ? folder.trim().replace(/^"|"$/g, '') : '';
      const full = expandPath(text, env);
      if (!/^[a-z]:[\\/]/i.test(full) || /[;"<>|\r\n]/.test(text)) throw new UserError('Enter the full path of a folder, such as C:\\Tools\\bin.');
      if (!exists(win32.join(full, '.'))) throw new UserError(`There is no folder ${full}.`, 404);
      const lists = await read();
      if (describe(lists, { env, exists }).some((e) => normal(e.text, env) === normal(text, env))) throw new UserError('That folder is on PATH already.', 409);
      await changeUser(lists, [...parts(lists.user), text].join(';'), `Added ${text}`);
    },
    /** Takes a folder off the user's own list. The folder itself is not touched. */
    async remove(text) {
      const lists = await read();
      const list = parts(lists.user);
      const at = list.lastIndexOf(text); // the later one of two is the one without effect
      if (at < 0) throw new UserError('That folder is not on your own PATH.', 404);
      list.splice(at, 1);
      await changeUser(lists, list.join(';'), `Removed ${text}`);
    },
    async undo() {
      const change = undoable();
      if (!change) throw new UserError('There is nothing to undo.', 409);
      const lists = await read();
      if (hash(lists[change.scope]) !== change.after) throw new UserError('PATH was changed by something else since, so this cannot be undone here.', 409);
      if (change.scope === 'user') await writeUser(lists.user, change.before);
      else await moveMachine(lists.machine, change.from, change.to);
      rmSync(undoFile, { force: true });
      apply({ ...lists, [change.scope]: change.scope === 'user' ? change.before : moved(lists.machine, change.from, change.to) });
    },
    combine,
    /** Installers change PATH too. Takes over what is saved now. */
    refresh: async () => apply(await read()),
  };
}
