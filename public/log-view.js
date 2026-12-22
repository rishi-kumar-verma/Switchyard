import { ApiError, itemPath, readStream } from './api.js';
import { $, el, icon, showMessage } from './dom.js';
import { continues, levelOf } from './log-level.js';

const MAX_LINES = 2000;
const log = $('log');
let logRequest = null;
let paused = false;
let held = [];
let query = '';
let level = 'all';
let lastLevel = '';
let shownItem = null;

const nearEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 40;
const toEnd = () => { log.scrollTop = log.scrollHeight; };
const textOf = (node) => node.lastElementChild.textContent;
const filtered = () => Boolean(query) || level !== 'all';

function matches(node) {
  const own = node.dataset.level;
  if (level === 'error' && own !== 'error') return false;
  if (level === 'warn' && !own) return false;
  return !query || textOf(node).toLowerCase().includes(query);
}

function lineNode(line) {
  const node = el('div', { className: `log-line ${line.stream}` });
  if (line.stream === 'panel') {
    node.append(el('time', { textContent: new Date(line.t).toLocaleTimeString() }));
  } else {
    lastLevel = continues(line.text) ? lastLevel : levelOf(line.text);
    if (lastLevel) node.dataset.level = lastLevel;
  }
  node.append(el('span', { textContent: line.text }));
  node.hidden = !matches(node);
  return node;
}

function addLines(lines) {
  const follow = nearEnd();
  const fragment = document.createDocumentFragment();
  for (const line of lines.slice(-MAX_LINES)) fragment.append(lineNode(line));
  log.append(fragment);
  while (log.childElementCount > MAX_LINES) log.firstElementChild.remove();
  if (follow) toEnd();
  updateStatus();
}

const shownNodes = () => [...log.children].filter((n) => !n.hidden);

function updateStatus() {
  const shown = filtered() ? shownNodes().length : log.childElementCount;
  $('search-count').textContent = filtered() ? `${shown} matching line${shown === 1 ? '' : 's'}` : '';
  $('log-empty').hidden = shown > 0;
  if (!shown) $('log-empty').textContent = filtered() && log.childElementCount ? 'No lines match.' : emptyText();
  $('copy').disabled = $('download').disabled = shown === 0;
  $('jump').hidden = nearEnd();
}

function emptyText() {
  if (shownItem?.kind === 'project') return 'No output yet. Start the project to see its output here.';
  if (['docker', 'podman'].includes(shownItem?.kind)) return 'Starts and stops of the engine appear here. Choose a container in the list above to see its log.';
  if (shownItem?.kind === 'app' || shownItem?.id === 'pgagent') return 'This tool has no log to show. Starts and stops appear here.';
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
  toEnd();
}

/** Shows the log of a tool and follows it until another one is shown. */
export async function watchLog(item) {
  logRequest?.abort();
  const mine = new AbortController();
  logRequest = mine;
  shownItem = item;
  held = [];
  lastLevel = '';
  setPaused(false);
  log.replaceChildren();
  updateStatus();
  try {
    await readStream(itemPath(item.id, 'logs'), ({ lines }) => {
      if (logRequest !== mine) return;
      if (!paused) return addLines(lines);
      held = [...held, ...lines].slice(-MAX_LINES);
      $('pause').textContent = `Resume (${held.length} new)`;
    }, mine.signal);
  } catch (error) {
    if (error instanceof ApiError) showMessage(error.message, true);
  }
}

function applyFilter() {
  for (const node of log.children) node.hidden = !matches(node);
  toEnd();
  updateStatus();
}

const shownText = () => shownNodes().map(textOf).join('\n');

$('pause').onclick = () => setPaused(!paused);
$('clear').onclick = () => {
  log.replaceChildren();
  held = [];
  if (paused) $('pause').textContent = 'Resume';
  updateStatus();
};
$('jump').onclick = toEnd;
log.onscroll = () => { $('jump').hidden = nearEnd(); };
$('search').oninput = (event) => {
  query = event.target.value.trim().toLowerCase();
  applyFilter();
};
$('level').onchange = (event) => {
  level = event.target.value;
  applyFilter();
};

function setWrap(on) {
  log.classList.toggle('no-wrap', !on);
  $('wrap').setAttribute('aria-pressed', String(on));
  localStorage.setItem('wrap', on ? 'on' : 'off');
}
setWrap(localStorage.getItem('wrap') !== 'off');
$('wrap').onclick = () => {
  const follow = nearEnd();
  setWrap(log.classList.contains('no-wrap'));
  if (follow) toEnd();
};

$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(shownText());
    $('copy').replaceChildren(icon('check'));
    $('search-count').textContent = 'Copied';
    setTimeout(() => {
      $('copy').replaceChildren(icon('copy'));
      updateStatus();
    }, 1500);
  } catch {
    showMessage('The browser did not allow copying. Use Download instead.', true);
  }
};
$('download').onclick = () => {
  const url = URL.createObjectURL(new Blob([`${shownText()}\n`], { type: 'text/plain' }));
  const day = new Date().toISOString().slice(0, 10);
  el('a', { href: url, download: `${shownItem.name.replace(/[^\w.-]+/g, '-')}-${day}.log` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
