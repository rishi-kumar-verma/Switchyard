const token = document.querySelector('meta[name="panel-token"]').content;
const $ = (id) => document.getElementById(id);

const GROUPS = ['Projects', 'Databases', 'WAMP', 'Docker', 'Containers', 'Apps'];
const WORDS = {
  running: 'Running', stopped: 'Stopped', starting: 'Starting', stopping: 'Stopping',
  failed: 'Failed', unavailable: 'Not available',
};
const MAX_LINES = 2000;

let items = [];
let selectedId = null;
let shutDown = false;

/** Creates an element. Text is always set as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// ---- Talking to the panel

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(method, path, { body, signal } = {}) {
  const response = await fetch(path, {
    method, signal,
    headers: { 'X-Panel-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
  });
  if (response.ok) return response;
  // The panel was restarted, so this page holds an old token. Reloading gets the new one.
  if (response.status === 401) location.reload();
  const { error } = await response.json().catch(() => ({}));
  throw new ApiError(response.status, error ?? 'The panel did not accept the request.');
}

const api = async (method, path, body) => (await request(method, path, { body })).json();
const itemPath = (id, rest) => `/api/items/${encodeURIComponent(id)}/${rest}`;

/** Reads a stream of one JSON message per line until it ends. */
async function readStream(path, onMessage, signal) {
  const response = await request('GET', path, { signal });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let partial = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const lines = (partial + value).split('\n');
    partial = lines.pop();
    for (const line of lines) if (line) onMessage(JSON.parse(line));
  }
}

// ---- Messages and dialogs

function showMessage(text, bad = false) {
  $('message').hidden = false;
  $('message').classList.toggle('bad', bad);
  $('message-text').textContent = text;
}
const hideMessage = () => { $('message').hidden = true; };
$('message-close').onclick = hideMessage;

/** Asks a question. Each answer settles its own question at once, so none is left waiting. */
function confirmFirst({ title, text, action }) {
  const dialog = $('confirm-dialog');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = action;
  dialog.showModal();
  return new Promise((resolve) => {
    const answer = (yes) => {
      dialog.close();
      resolve(yes);
    };
    $('confirm-yes').onclick = () => answer(true);
    $('confirm-no').onclick = () => answer(false);
    dialog.oncancel = () => resolve(false); // Escape key
  });
}
$('project-cancel').onclick = () => $('project-dialog').close();

// ---- Actions

const runningIn = (group) => items.filter((i) => i.group === group && i.state === 'running');

async function control(item, action) {
  if (item.kind === 'docker' && action !== 'start') {
    const word = action === 'stop' ? 'Stop' : 'Restart';
    const count = runningIn('Containers').length;
    if (count && !await confirmFirst({
      title: `${word} Docker Desktop?`,
      text: `This also stops ${count} running container${count === 1 ? '' : 's'}.`,
      action: `${word} Docker`,
    })) return;
  }
  if (action === 'force-stop' && !await confirmFirst({
    title: `Force stop ${item.name}?`,
    text: 'It closes at once, without asking to save. Unsaved work in it will be lost.',
    action: 'Force stop',
  })) return;

  hideMessage();
  try {
    await api('POST', itemPath(item.id, action));
  } catch (error) {
    // The reason appears with the tool, next to its log.
    if (error instanceof ApiError) select(item.id);
    if (!(error instanceof ApiError) || error.status === 409) showMessage(error.message, true);
  }
}

async function controlAll(button, path, doneWord, noneText) {
  button.disabled = true;
  hideMessage();
  try {
    const { done, failed } = await api('POST', path);
    const lines = [done.length ? `${doneWord} ${done.join(', ')}.` : failed.length ? '' : noneText];
    for (const f of failed) lines.push(`${f.name}: ${f.error}`);
    showMessage(lines.filter(Boolean).join('\n'), failed.length > 0);
  } catch (error) {
    showMessage(error.message, true);
  } finally {
    button.disabled = false;
  }
}
$('start-all').onclick = (e) => controlAll(e.currentTarget, '/api/start-all', 'Started', 'Every ticked tool is already running.');
$('stop-all').onclick = (e) => controlAll(e.currentTarget, '/api/stop-all', 'Stopped', 'Every ticked tool is already stopped.');

$('shut-down').onclick = async () => {
  const projects = runningIn('Projects').length;
  if (!await confirmFirst({
    title: 'Shut down the panel?',
    text: `${projects ? `This stops ${projects} running project${projects === 1 ? '' : 's'}. ` : ''}Databases, Docker and apps keep running.`,
    action: 'Shut down panel',
  })) return;
  shutDown = true;
  try {
    await api('POST', '/api/shutdown');
    showMessage('The panel is shut down. Open it again with the Dev panel shortcut, then reload this page.');
    document.querySelector('main').inert = true;
    document.querySelector('.top-actions').inert = true;
  } catch (error) {
    shutDown = false;
    showMessage(error.message, true);
  }
};

async function setIncluded(item, box) {
  try {
    await api('PUT', itemPath(item.id, 'include'), { include: box.checked });
  } catch (error) {
    box.checked = !box.checked;
    showMessage(error.message, true);
  }
}

// ---- Tool list. Rows are updated in place so keyboard focus is never lost.

const rows = new Map();
const groups = new Map();

function groupFor(name) {
  if (groups.has(name)) return groups.get(name);
  const head = el('div', { className: 'group-head' }, el('h3', { textContent: name }));
  const list = el('div');
  const section = el('section', {}, head, list);
  section.setAttribute('aria-label', name);
  if (name === 'Projects') {
    head.append(el('button', { textContent: 'Add project', onclick: () => openProjectForm() }));
    section.append(el('p', { className: 'group-empty muted', textContent: 'No projects yet. Add one to start its dev server from here.' }));
  }
  groups.set(name, { section, list });
  return groups.get(name);
}

function createRow(id) {
  const now = () => items.find((i) => i.id === id);
  const name = el('span', { className: 'tool-name' });
  const word = el('span', { className: 'state-word' });
  const extra = el('span');
  const openButton = el('button', { className: 'tool-open', onclick: () => select(id) },
    el('span', { className: 'lamp' }), name, el('span', { className: 'tool-state' }, word, extra));
  const main = el('button', { onclick: () => control(now(), main.dataset.action) });
  const restart = el('button', { className: 'icon', title: 'Restart', onclick: () => control(now(), 'restart') });
  restart.innerHTML = '<svg aria-hidden="true"><use href="#i-restart"/></svg>';
  const box = el('input', { type: 'checkbox', onchange: () => setIncluded(now(), box) });
  const root = el('div', { className: 'tool' }, openButton, el('div', { className: 'tool-buttons' }, restart, main), box);
  return { root, openButton, name, word, extra, main, restart, box };
}

const canStop = (item) => item.state === 'running';
const busy = (item) => ['starting', 'stopping', 'unavailable'].includes(item.state);

function updateRow(row, item) {
  const { root, openButton, name, word, extra, main, restart, box } = row;
  root.dataset.state = item.state;
  root.classList.toggle('selected', item.id === selectedId);
  if (item.id === selectedId) openButton.setAttribute('aria-current', 'true');
  else openButton.removeAttribute('aria-current');
  name.textContent = item.name;
  word.textContent = WORDS[item.state];
  extra.textContent = item.detail ? `: ${item.detail}` : item.port && canStop(item) ? ` on port ${item.port}` : '';
  openButton.title = item.detail ?? '';
  main.dataset.action = canStop(item) ? 'stop' : 'start';
  main.textContent = canStop(item) ? 'Stop' : 'Start';
  main.setAttribute('aria-label', `${main.textContent} ${item.name}`);
  main.disabled = busy(item);
  restart.hidden = !canStop(item);
  restart.setAttribute('aria-label', `Restart ${item.name}`);
  box.hidden = item.include === undefined;
  box.checked = Boolean(item.include);
  box.setAttribute('aria-label', `Include ${item.name} in Start all and Stop all`);
  box.title = 'Include in Start all and Stop all';
}

function renderList() {
  const present = new Set(items.map((i) => i.id));
  for (const [id, row] of rows) {
    if (present.has(id)) continue;
    row.root.remove();
    rows.delete(id);
  }
  for (const name of GROUPS) {
    const members = items.filter((i) => i.group === name);
    const { section, list } = groupFor(name);
    if (!section.isConnected) $('groups').append(section);
    section.hidden = members.length === 0 && name !== 'Projects';
    const empty = section.querySelector('.group-empty');
    if (empty) empty.hidden = members.length > 0;
    members.forEach((item, index) => {
      if (!rows.has(item.id)) rows.set(item.id, createRow(item.id));
      const row = rows.get(item.id);
      if (list.children[index] !== row.root) list.insertBefore(row.root, list.children[index] ?? null);
      updateRow(row, item);
    });
  }
  const running = items.filter((i) => i.state === 'running').length;
  $('summary').textContent = `${running} of ${items.length} running`;
}

// ---- Selected tool

let shownHead = '';

function renderDetail() {
  const item = items.find((i) => i.id === selectedId);
  if (!item) return;
  const key = JSON.stringify(item);
  if (key === shownHead) return;
  shownHead = key;

  $('detail-name').textContent = item.name;
  $('detail-state').dataset.state = item.state;
  $('detail-state').replaceChildren(el('span', { className: 'lamp' }), el('span', { className: 'state-word', textContent: WORDS[item.state] }));

  const isProblem = Boolean(item.detail) && ['failed', 'running'].includes(item.state) && item.kind !== 'container';
  $('detail-problem').hidden = !isProblem;
  $('detail-problem').textContent = isProblem ? item.detail : '';

  const buttons = [];
  const add = (label, onclick, className = '') => buttons.push(el('button', { textContent: label, onclick, className, disabled: busy(item) }));
  if (item.canForceStop) add('Force stop', () => control(item, 'force-stop'), 'danger');
  if (item.kind === 'project') {
    if (!canStop(item)) add('Remove', () => removeProject(item), 'quiet');
    add('Edit', () => openProjectForm(item));
  }
  if (canStop(item)) {
    add('Restart', () => control(item, 'restart'));
    add('Stop', () => control(item, 'stop'));
  } else {
    add('Start', () => control(item, 'start'), 'primary');
  }
  // Keep keyboard focus in place when the buttons are rebuilt.
  const actions = $('detail-actions');
  const focused = [...actions.children].indexOf(document.activeElement);
  actions.replaceChildren(...buttons);
  if (focused >= 0) buttons[Math.min(focused, buttons.length - 1)].focus();

  const facts = [];
  const fact = (label, value) => facts.push(el('div', {}, el('dt', { textContent: label }), el('dd', {}, value)));
  if (item.port) {
    const linked = item.kind === 'project' && item.state === 'running';
    fact('Port', linked ? el('a', { href: `http://localhost:${item.port}`, target: '_blank', rel: 'noreferrer', textContent: `localhost:${item.port}` }) : String(item.port));
  }
  if (item.command) fact('Command', el('span', { className: 'mono', textContent: item.command }));
  if (item.folder) fact('Folder', item.folder);
  if (item.image) fact('Image', el('span', { className: 'mono', textContent: item.image }));
  if (item.detail && !isProblem) fact('Status', item.detail);
  $('detail-facts').replaceChildren(...facts);
}

function select(id) {
  if (id === selectedId) return;
  selectedId = id;
  shownHead = '';
  sessionStorage.setItem('selected', id);
  renderList();
  renderDetail();
  watchLog(id);
}

// ---- Log view

const log = $('log');
let logRequest = null;
let paused = false;
let held = [];
let query = '';

const nearEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 40;
const matches = (text) => !query || text.toLowerCase().includes(query);

function lineNode(line) {
  const node = el('div', { className: `log-line ${line.stream}` });
  if (line.stream === 'panel') node.append(el('time', { textContent: new Date(line.t).toLocaleTimeString() }));
  node.append(el('span', { textContent: line.text }));
  node.hidden = !matches(line.text);
  return node;
}

function addLines(lines) {
  const follow = nearEnd();
  const fragment = document.createDocumentFragment();
  for (const line of lines.slice(-MAX_LINES)) fragment.append(lineNode(line));
  log.append(fragment);
  while (log.childElementCount > MAX_LINES) log.firstElementChild.remove();
  if (follow) log.scrollTop = log.scrollHeight;
  updateLogStatus();
}

function updateLogStatus() {
  const shown = query ? [...log.children].filter((n) => !n.hidden).length : log.childElementCount;
  $('search-count').textContent = query ? `${shown} matching line${shown === 1 ? '' : 's'}` : '';
  $('log-empty').hidden = shown > 0;
  if (!shown) $('log-empty').textContent = query ? 'No lines match this search.' : emptyText();
  $('jump').hidden = nearEnd();
}

function emptyText() {
  const item = items.find((i) => i.id === selectedId);
  if (item?.kind === 'project') return 'No output yet. Start the project to see its output here.';
  if (item?.kind === 'app' || item?.id === 'docker' || item?.id === 'pgagent') return 'This tool has no log to show. Starts and stops appear here.';
  return 'No log lines yet.';
}

function setPaused(on) {
  paused = on;
  $('pause').setAttribute('aria-pressed', String(on));
  $('pause').textContent = on ? 'Resume' : 'Pause';
  if (on || !held.length) return;
  const lines = held;
  held = [];
  addLines(lines);
  log.scrollTop = log.scrollHeight;
}

async function watchLog(id) {
  logRequest?.abort();
  const mine = new AbortController();
  logRequest = mine;
  held = [];
  setPaused(false);
  log.replaceChildren();
  updateLogStatus();
  try {
    await readStream(itemPath(id, 'logs'), ({ lines }) => {
      if (logRequest !== mine) return;
      if (!paused) return addLines(lines);
      held = [...held, ...lines].slice(-MAX_LINES);
      $('pause').textContent = `Resume (${held.length} new)`;
    }, mine.signal);
  } catch (error) {
    if (error instanceof ApiError) showMessage(error.message, true);
  }
}

$('pause').onclick = () => setPaused(!paused);
$('clear').onclick = () => {
  log.replaceChildren();
  held = [];
  if (paused) $('pause').textContent = 'Resume';
  updateLogStatus();
};
$('jump').onclick = () => { log.scrollTop = log.scrollHeight; };
log.onscroll = () => { $('jump').hidden = nearEnd(); };
$('search').oninput = (event) => {
  query = event.target.value.trim().toLowerCase();
  for (const node of log.children) node.hidden = !matches(node.lastElementChild.textContent);
  log.scrollTop = log.scrollHeight;
  updateLogStatus();
};

// ---- Projects

const form = $('project-form');
let editing = null;

function openProjectForm(item = null) {
  editing = item;
  form.reset();
  $('project-title').textContent = item ? `Edit ${item.name}` : 'Add project';
  $('project-error').hidden = true;
  $('suggestions').hidden = true;
  if (item) for (const key of ['name', 'folder', 'command', 'port']) form.elements[key].value = item[key] ?? '';
  $('project-dialog').showModal();
  if (item) suggest();
}

async function suggest() {
  const { folder, name, command } = form.elements;
  // "Copy as path" in File Explorer adds quotes.
  folder.value = folder.value.trim().replace(/^"(.*)"$/, '$1');
  if (!folder.value) return;
  if (!name.value) name.value = folder.value.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  const { commands } = await api('POST', '/api/project-scripts', { folder: folder.value }).catch(() => ({ commands: [] }));
  $('suggestions').hidden = commands.length === 0;
  $('suggestions').replaceChildren($('suggestions').firstElementChild, ...commands.slice(0, 6).map((text) => (
    el('button', { type: 'button', textContent: text, onclick: () => { command.value = text; command.focus(); } }))));
}
form.elements.folder.onchange = suggest;

form.onsubmit = async (event) => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(form));
  try {
    const created = editing ? null : await api('POST', '/api/projects', body);
    if (editing) await api('PUT', `/api/projects/${encodeURIComponent(editing.id)}`, body);
    $('project-dialog').close();
    if (created) select(created.id);
    else if (editing.state === 'running') showMessage('Saved. Restart the project to use the new settings.');
  } catch (error) {
    $('project-error').hidden = false;
    $('project-error').textContent = error.message;
  }
};

async function removeProject(item) {
  if (!await confirmFirst({
    title: `Remove ${item.name}?`,
    text: 'This removes it from the panel and deletes the output the panel saved. Your project folder is not touched.',
    action: 'Remove project',
  })) return;
  try {
    await api('DELETE', `/api/projects/${encodeURIComponent(item.id)}`);
  } catch (error) {
    showMessage(error.message, true);
  }
}

// ---- Live state

function applyState(state) {
  items = state.items;
  if (state.configError) showMessage(state.configError, true);
  if (!items.some((i) => i.id === selectedId)) {
    const remembered = sessionStorage.getItem('selected');
    select((items.find((i) => i.id === remembered) ?? items.find((i) => i.state === 'running') ?? items[0]).id);
  }
  renderList();
  renderDetail();
}

async function connect() {
  let lost = false;
  while (!shutDown) {
    try {
      await readStream('/api/events', (state) => {
        if (lost) hideMessage();
        lost = false;
        applyState(state);
      });
    } catch { /* handled below: the panel is not answering */ }
    if (shutDown) return;
    if (!lost) showMessage('The panel is not running, so this page is out of date. Open it with the Dev panel shortcut. This page reconnects by itself.', true);
    lost = true;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}
connect();
