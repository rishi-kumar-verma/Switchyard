import { ApiError, api, itemPath, readStream } from './api.js';
import { $, el, hideMessage, icon, showMessage } from './dom.js';
import { TABS, countStates, countTabs, opensInBrowser, shortName, visibleIds } from './filter.js';
import { watchLog } from './log-view.js';
import { drawCharts, drawTable } from './overview.js';
import { addUsage } from './usage.js';

const SECTIONS = ['Projects', 'Databases', 'WAMP', 'Podman', 'Docker', 'Apps'];
const SECTION_TAB = { Projects: 'projects', Podman: 'containers', Docker: 'containers' };
const WORDS = {
  running: 'Running', stopped: 'Stopped', starting: 'Starting', stopping: 'Stopping',
  failed: 'Failed', unavailable: 'Not available',
};
const ICONS = { project: 'project', service: 'service', docker: 'engine', podman: 'engine', group: 'group', container: 'container', app: 'app' };

let items = [];
let selectedId = null;
let shutDown = false;
const filter = { tab: sessionStorage.getItem('tab') ?? 'all', text: '', state: null };

const byId = (id) => items.find((i) => i.id === id);
const iconOf = (item) => icon(item.id === 'apache' ? 'server' : ICONS[item.kind]);
const canStop = (item) => item.state === 'running';
const busy = (item) => ['starting', 'stopping', 'unavailable'].includes(item.state);
const holdsContainers = (item) => isEngine(item) || item.kind === 'group';
const isEngine = (item) => item.kind === 'docker' || item.kind === 'podman';

// ---- Dialogs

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

// ---- Light and dark

const isDark = () => (document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
function labelTheme() {
  const label = `Use ${isDark() ? 'light' : 'dark'} colours`;
  $('theme').setAttribute('aria-label', label);
  $('theme').title = label;
}
$('theme').onclick = () => {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
  labelTheme();
};
labelTheme();

// ---- Actions

async function control(item, action) {
  const from = selectedId;
  if (isEngine(item) && action !== 'start') {
    const word = action === 'stop' ? 'Stop' : 'Restart';
    const count = items.filter((i) => i.kind === 'container' && i.engine === item.kind && i.state === 'running').length;
    if (count && !await confirmFirst({
      title: `${word} ${item.name}?`,
      text: `This also stops ${count} running container${count === 1 ? '' : 's'}.${action === 'restart' ? ' They may not start again by themselves.' : ''}`,
      action: `${word} ${item.name}`,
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
    // A container started from its group's table shows it there.
    if (error instanceof ApiError && !(item.kind === 'container' && byId(from) && holdsContainers(byId(from)))) open(item.id);
    else if (error instanceof ApiError) showMessage(`${item.name}: ${error.message}`, true);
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
  const projects = items.filter((i) => i.kind === 'project' && i.state === 'running').length;
  if (!await confirmFirst({
    title: 'Shut down the panel?',
    text: `${projects ? `This stops ${projects} running project${projects === 1 ? '' : 's'}. ` : ''}Databases, containers and apps keep running.`,
    action: 'Shut down panel',
  })) return;
  shutDown = true;
  try {
    await api('POST', '/api/shutdown');
    showMessage('The panel is shut down. Open it again with the Dev panel shortcut, then reload this page.');
    document.querySelector('main').inert = true;
    document.querySelector('.top-actions').inert = true;
    $('overview').inert = true;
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

// ---- What is folded, remembered between visits

const folded = new Set(JSON.parse(localStorage.getItem('folded') ?? '[]'));
const unfolded = new Set(JSON.parse(localStorage.getItem('unfolded') ?? '[]')); // container groups start folded
function toggleIn(set, key, name) {
  if (!set.delete(key)) set.add(key);
  localStorage.setItem(name, JSON.stringify([...set]));
  renderList();
}

// ---- Filters

const filtering = () => Boolean(filter.text.trim() || filter.state);
const tabButtons = new Map(TABS.map(([tab, label]) => {
  const count = el('span', { className: 'tab-count' });
  const button = el('button', { className: 'tab', onclick: () => setFilter({ tab }) }, `${label} `, count);
  $('tabs').append(button);
  return [tab, { button, count }];
}));
const countButtons = [...document.querySelectorAll('[data-count]')];
for (const button of countButtons) button.onclick = () => setFilter({ state: filter.state === button.dataset.count ? null : button.dataset.count });
$('find').oninput = (event) => setFilter({ text: event.target.value });
$('show-all').onclick = () => {
  $('find').value = '';
  setFilter({ tab: 'all', text: '', state: null });
  $('find').focus();
};

function setFilter(change) {
  Object.assign(filter, change);
  sessionStorage.setItem('tab', filter.tab);
  renderList();
}

function renderFilters() {
  const tabs = countTabs(items);
  for (const [tab, { button, count }] of tabButtons) {
    count.textContent = tabs[tab];
    button.setAttribute('aria-pressed', String(filter.tab === tab));
  }
  const states = countStates(items);
  for (const button of countButtons) {
    const state = button.dataset.count;
    button.querySelector('b').textContent = states[state];
    button.dataset.state = state === 'failed' && !states.failed ? 'stopped' : state;
    button.setAttribute('aria-pressed', String(filter.state === state));
  }
}

// ---- Tool list. Rows are updated in place so keyboard focus is never lost.

const rows = new Map();
const sections = new Map();

function sectionFor(name) {
  if (sections.has(name)) return sections.get(name);
  const fold = el('button', { className: 'fold', onclick: () => toggleIn(folded, name, 'folded') }, icon('chevron'), el('span', { textContent: name }));
  const head = el('div', { className: 'section-head' }, el('h3', {}, fold));
  const list = el('div');
  const root = el('section', {}, head, list);
  root.setAttribute('aria-label', name);
  if (name === 'Projects') {
    head.append(el('button', { className: 'small', textContent: 'Add project', onclick: () => openProjectForm() }));
    root.append(el('p', { className: 'section-empty muted', textContent: 'No projects yet. Add one to start its dev server from here.' }));
  }
  $('groups').append(root);
  sections.set(name, { root, list, fold, empty: root.querySelector('.section-empty') });
  return sections.get(name);
}

function createRow(id) {
  const now = () => byId(id);
  const item = now();
  const name = el('span', { className: 'tool-name' });
  const word = el('span', { className: 'state-word' });
  const extra = el('span');
  const openButton = el('button', { className: 'tool-open', onclick: () => open(id) },
    el('span', { className: 'tile' }, iconOf(item), el('span', { className: 'lamp' })), name, el('span', { className: 'tool-state' }, word, extra));
  const main = el('button', { className: 'small', onclick: () => control(now(), main.dataset.action) });
  const box = el('input', { type: 'checkbox', title: 'Include in Start all and Stop all', onchange: () => setIncluded(now(), box) });
  const line = el('div', { className: 'tool' }, openButton, main, box);
  const row = { root: line, line, openButton, name, word, extra, main, box };
  if (item.kind === 'group') {
    row.unfold = el('button', { className: 'icon quiet unfold', onclick: () => toggleIn(unfolded, id, 'unfolded') }, icon('chevron'));
    row.children = el('div', { className: 'members' });
    line.classList.add('has-members');
    line.prepend(row.unfold);
    row.root = el('div', {}, line, row.children);
  }
  return row;
}

function stateText(item) {
  if (item.kind === 'container') return item.state === 'running' ? (item.health && item.health !== 'healthy' ? `, ${item.health === 'starting' ? 'getting ready' : item.health}` : '') : '';
  if (item.kind === 'group') return item.problem ? `: ${item.detail}` : `, ${item.running} of ${item.members.length}`;
  if (item.detail) return `: ${item.detail}`;
  return item.port && canStop(item) ? ` on port ${item.port}` : '';
}

/** Finished containers say so, instead of only "Stopped". */
const wordOf = (item) => (item.kind === 'container' && item.state !== 'running' && item.state !== 'starting' && item.state !== 'stopping' && item.detail ? item.detail : WORDS[item.state]);

function updateRow(row, item, nested) {
  const { line, openButton, name, word, extra, main, box } = row;
  line.dataset.state = item.state;
  line.dataset.health = item.health ?? '';
  line.classList.toggle('selected', item.id === selectedId);
  if (item.id === selectedId) openButton.setAttribute('aria-current', 'true');
  else openButton.removeAttribute('aria-current');
  name.textContent = nested ? shortName(item) : item.name;
  word.textContent = wordOf(item);
  extra.textContent = stateText(item);
  openButton.title = [item.name, item.detail].filter(Boolean).join('\n');
  main.dataset.action = canStop(item) ? 'stop' : 'start';
  main.textContent = canStop(item) ? 'Stop' : 'Start';
  main.setAttribute('aria-label', `${main.textContent} ${item.name}`);
  main.disabled = busy(item);
  box.hidden = item.include === undefined;
  box.checked = Boolean(item.include);
  box.setAttribute('aria-label', `Include ${item.name} in Start all and Stop all`);
}

/** Puts the rows of these items into a list, in order, moving only what is out of place. */
function fill(list, members, shown, nested = false) {
  members.forEach((item, index) => {
    if (!rows.has(item.id)) rows.set(item.id, createRow(item.id));
    const row = rows.get(item.id);
    if (list.children[index] !== row.root) list.insertBefore(row.root, list.children[index] ?? null);
    row.root.hidden = !shown.has(item.id);
    updateRow(row, item, nested);
    if (item.kind !== 'group') return;
    const isOpen = unfolded.has(item.id) || filtering();
    row.unfold.setAttribute('aria-expanded', String(isOpen));
    row.unfold.setAttribute('aria-label', `Containers of ${item.name}`);
    row.children.hidden = !isOpen;
    fill(row.children, item.members.map(byId).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name)), shown, true);
  });
}

function renderList() {
  const present = new Set(items.map((i) => i.id));
  for (const [id, row] of rows) {
    if (present.has(id)) continue;
    row.root.remove();
    rows.delete(id);
  }
  const shown = visibleIds(items, filter);
  const inGroups = new Set(items.filter((i) => i.kind === 'group').flatMap((i) => i.members));
  let any = false;
  for (const name of SECTIONS) {
    const members = items.filter((i) => i.group === name && !inGroups.has(i.id));
    const { root, list, fold, empty } = sectionFor(name);
    const offerFirst = name === 'Projects' && !members.length && !filtering() && ['all', SECTION_TAB[name]].includes(filter.tab);
    const isOpen = !folded.has(name) || filtering();
    root.hidden = !offerFirst && !members.some((i) => shown.has(i.id));
    any ||= !root.hidden;
    fold.setAttribute('aria-expanded', String(isOpen));
    list.hidden = !isOpen;
    if (empty) empty.hidden = !offerFirst || !isOpen;
    fill(list, members, shown);
  }
  $('none').hidden = any;
  renderFilters();
}

// ---- Selected tool

let shownHead = '';
const link = (port, text = `localhost:${port}`) => el('a', { href: `http://localhost:${port}`, target: '_blank', rel: 'noreferrer', textContent: text });

function portFacts(item, fact) {
  if (item.port) fact('Port', item.kind === 'project' && canStop(item) ? link(item.port) : String(item.port));
  if (item.ports?.length) {
    fact(item.ports.length > 1 ? 'Ports' : 'Port', ...item.ports.flatMap((p) => [canStop(item) && opensInBrowser(p) ? link(p.host) : String(p.host), ' ']));
  }
  if (item.kind === 'group') {
    const links = item.members.map(byId).filter((m) => m && canStop(m))
      .flatMap((m) => m.ports.filter(opensInBrowser).map((p) => link(p.host, `${shortName(m)} :${p.host}`)));
    if (links.length) fact('Open', ...links.flatMap((a) => [a, ' ']));
  }
}

function renderDetail() {
  const item = byId(selectedId);
  if (!item) return;
  const key = JSON.stringify([item, item.members?.map(byId)]);
  if (key === shownHead) return;
  shownHead = key;

  $('detail-name').textContent = item.name;
  $('detail-icon').replaceChildren(iconOf(item));
  const isProblem = Boolean(item.detail) && (item.problem || (item.state === 'failed' && item.kind !== 'group'));
  $('detail-state').dataset.state = item.state;
  $('detail-state').dataset.health = item.health ?? '';
  $('detail-state').replaceChildren(el('span', { className: 'lamp' }),
    el('span', { className: 'state-word', textContent: WORDS[item.state] }),
    el('span', { className: 'muted', textContent: item.kind === 'group' ? `${item.running} of ${item.members.length} containers` : !isProblem && item.detail ? item.detail : '' }));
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
    if (item.kind === 'group' && !item.complete) add('Start the rest', () => control(item, 'start'), 'primary');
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
  const fact = (label, ...value) => facts.push(el('div', {}, el('dt', { textContent: label }), el('dd', {}, ...value)));
  portFacts(item, fact);
  if (item.command) fact('Command', el('span', { className: 'mono', textContent: item.command }));
  if (item.folder) fact('Folder', item.folder);
  if (item.image) fact('Image', el('span', { className: 'mono', textContent: item.image }));
  if (item.health) fact('Health', item.health === 'starting' ? 'getting ready' : item.health);
  $('detail-facts').replaceChildren(...facts);
}

// ---- Containers of a group or engine: overview, graphs, and whose log to show

let view = sessionStorage.getItem('view') ?? 'containers';
let source = null; // the tool or container whose log is shown
const viewButtons = [...document.querySelectorAll('[data-view]')];
for (const button of viewButtons) {
  button.onclick = () => {
    view = button.dataset.view;
    sessionStorage.setItem('view', view);
    renderViews();
  };
}

const containersOf = (item) => (item.kind === 'group' ? item.members.map(byId).filter(Boolean) : items.filter((i) => i.kind === 'container' && i.engine === item.kind))
  .sort((a, b) => (b.state === 'running') - (a.state === 'running') || a.name.localeCompare(b.name));

function renderViews() {
  const item = byId(selectedId);
  if (!item) return;
  const several = holdsContainers(item);
  const showLogs = !several || view === 'logs';
  const members = several ? containersOf(item) : [];
  $('views').hidden = !several;
  for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  $('containers').hidden = showLogs;
  $('log-tools').hidden = $('log-frame').hidden = !showLogs;

  const running = (item.kind === 'container' ? [item] : several && !showLogs ? members : []).filter(canStop).map((i) => i.id);
  $('charts').hidden = running.length === 0;
  if (running.length) drawCharts(running);

  if (several && !showLogs) {
    const label = item.kind === 'group' ? shortName : (i) => i.name;
    drawTable(members.map((i) => ({ item: i, label: label(i), word: canStop(i) ? WORDS.running + stateText(i) : wordOf(i) })),
      { onOpen: open, onControl: (id, action) => control(byId(id), action) });
    $('containers-empty').hidden = members.length > 0;
    $('containers-empty').textContent = canStop(item) ? `${item.name} has no containers yet.` : `${item.name} is not running. Start it to see its containers.`;
  }
  renderSources(item, members);
}

/** The list that chooses whose log to show, for tools with several containers. */
function renderSources(item, members) {
  const select = $('source');
  $('source-label').hidden = !members.length;
  const options = [[item.id, item.kind === 'group' ? 'All containers' : `${item.name} itself`], ...members.map((m) => [m.id, item.kind === 'group' ? shortName(m) : m.name])];
  if (source && !options.some(([id]) => id === source)) showLogOf(item.id);
  const key = JSON.stringify(options);
  if (select.dataset.key !== key) {
    select.dataset.key = key;
    select.replaceChildren(...options.map(([value, textContent]) => el('option', { value, textContent })));
  }
  select.value = source;
}

function showLogOf(id) {
  if (source === id) return;
  source = id;
  watchLog(byId(id));
}
$('source').onchange = (event) => showLogOf(event.target.value);

function select(id) {
  if (id === selectedId) return;
  selectedId = id;
  shownHead = '';
  sessionStorage.setItem('selected', id);
  renderList();
  renderDetail();
  showLogOf(id);
  renderViews();
}

/** Selects a tool on request. Narrow screens show the list and the tool one at a time. */
function open(id) {
  select(id);
  document.body.classList.add('show-detail');
  if ($('back').checkVisibility()) $('detail-name').focus();
}
$('back').onclick = () => {
  document.body.classList.remove('show-detail');
  rows.get(selectedId)?.openButton.focus();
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
    if (created) open(created.id);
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
  if (!byId(selectedId)) {
    const remembered = sessionStorage.getItem('selected');
    select((byId(remembered) ?? items.find((i) => i.state === 'running') ?? items[0]).id);
  }
  renderList();
  renderDetail();
  renderViews();
}

async function connect() {
  let lost = false;
  while (!shutDown) {
    try {
      await readStream('/api/events', (state) => {
        if (lost) hideMessage();
        lost = false;
        if (state.items) return applyState(state);
        addUsage(state.usage);
        renderViews();
      });
    } catch (error) {
      if (!lost) console.warn('Live updates ended:', error); // the message is shown below
    }
    if (shutDown) return;
    if (!lost) showMessage('The panel is not running, so this page is out of date. Open it with the Dev panel shortcut. This page reconnects by itself.', true);
    lost = true;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}
connect();
