import { api } from './api.js';
import { confirmFirst } from './dialog.js';
import { $, el, hideMessage, showMessage } from './dom.js';
import { ago, formatBytes, plural } from './format.js';

const NAMES = { svchost: 'Windows services', msedgewebview2: 'Web views of apps', vmmem: 'WSL and containers', vmmemWSL: 'WSL and containers', MsMpEng: 'Windows Defender', Code: 'VS Code', chrome: 'Chrome', msedge: 'Edge', node: 'Node.js' };
const BROWSERS = ['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi'];
const isWsl = (name) => /^vmmem/i.test(name);
const titleOf = (name) => NAMES[name] ?? name;
const count = (n) => plural(n, 'process').replace(/processs$/, 'processes');

/** The programs that use the most memory, and a window to close them. */
export function createMemory({ onChange }) {
  const rows = new Map(); // name -> the parts of its row, kept so that focus stays where it is
  let shown = null; // the program in the dialog

  async function attempt(work) {
    hideMessage();
    try { await work(); } catch (error) { showMessage(error.message, true); }
    onChange();
  }

  function draw(list) {
    const most = list[0]?.bytes ?? 1;
    const wanted = list.map((p) => {
      const row = rows.get(p.name) ?? make(p);
      rows.set(p.name, row);
      row.count.textContent = p.count > 1 ? ` ${count(p.count)}` : '';
      row.value.textContent = formatBytes(p.bytes);
      row.bar.style.width = `${p.bytes / most * 100}%`;
      return row.root;
    });
    const body = $('heavy-rows');
    if (wanted.length !== body.children.length || wanted.some((row, i) => row !== body.children[i])) {
      const focused = document.activeElement;
      body.replaceChildren(...wanted);
      if (body.contains(focused)) focused.focus();
    }
  }

  function make(p) {
    const [amount, value, bar] = [el('span', { className: 'muted' }), el('span', { className: 'meter-value' }), el('i')];
    const button = isWsl(p.name) ? el('button', { className: 'small', textContent: 'Shut down', ariaLabel: 'Shut down WSL', onclick: stopWsl })
      : p.system ? '' : el('button', { className: 'small', textContent: 'Manage', ariaLabel: `Manage ${titleOf(p.name)}`, onclick: () => open(p.name) });
    return { count: amount, value, bar, root: el('tr', {}, el('td', {}, titleOf(p.name), amount), el('td', { className: 'meter' }, value, el('span', { className: 'meter-track' }, bar)), el('td', { className: 'row-actions' }, button)) };
  }

  async function stopWsl() {
    if (!await confirmFirst({ title: 'Shut down WSL?', text: 'Podman, Docker, their containers and every Linux terminal stop. Their data stays. WSL starts again when something needs it.', action: 'Shut down WSL' })) return;
    showMessage('Shutting down WSL. This can take a minute.');
    await attempt(async () => { await api('POST', '/api/wsl/stop'); showMessage('WSL is shut down.'); });
  }

  async function open(name) {
    shown = name;
    $('program-title').textContent = titleOf(name);
    $('program-note').textContent = 'Looking at its processes.';
    $('program-list').replaceChildren();
    $('program-end').hidden = true;
    if (!$('program-dialog').open) $('program-dialog').showModal();
    try {
      const program = await api('POST', '/api/programs/look', { name });
      if (shown === name) fill(program);
    } catch (error) {
      $('program-note').textContent = error.message;
    }
  }

  function fill({ name, processes, canClose }) {
    const total = processes.reduce((sum, p) => sum + p.bytes, 0);
    $('program-note').textContent = !processes.length ? 'It is not running any more.'
      : `${count(processes.length)}, about ${formatBytes(total)}. ${canClose ? 'Close asks the whole program to close, so it can still ask about unsaved work.' : 'It has no window to close, but you can end single processes.'}${canClose && BROWSERS.includes(name.toLowerCase()) ? ' This page closes too if it is open in it.' : ''}`;
    $('program-end').hidden = !canClose;
    $('program-end').textContent = `Close ${titleOf(name)}`;
    $('program-end').onclick = () => close(name);
    $('program-list').replaceChildren(...processes.map((p) => el('li', {},
      el('div', { className: 'process' }, el('div', { className: 'command', textContent: p.what, title: p.what }), el('div', { className: 'muted', textContent: `${formatBytes(p.bytes)}, started ${ago(p.created)}${p.by ? ` by ${titleOf(p.by)}` : ''}` })),
      p.keep ? el('span', { className: 'muted', textContent: p.keep }) : el('button', { className: 'small', textContent: 'End', ariaLabel: `End process ${p.pid}`, onclick: () => end(name, p) }))));
  }

  async function close(name) {
    $('program-dialog').close();
    showMessage(`Asked ${titleOf(name)} to close.`);
    await attempt(async () => {
      const { closed, background } = await api('POST', '/api/programs/close', { name });
      showMessage(closed ? `${titleOf(name)} is closed.` : background ? `${titleOf(name)} closed its window, but still runs in the background. Choose Manage to end it.` : `${titleOf(name)} is still open. It may be asking you to save your work.`);
    });
  }

  async function end(name, p) {
    $('program-dialog').close();
    if (await confirmFirst({ title: `End this process of ${titleOf(name)}?`, text: `${p.what.slice(0, 300)}\n\nIt ends at once, with everything it started. Unsaved work in it is lost.`, action: 'End process' })) {
      await attempt(async () => { await api('POST', '/api/programs/end', { name, pid: p.pid, started: p.started }); showMessage(`The process ended. It used ${formatBytes(p.bytes)}.`); });
    }
    open(name);
  }

  $('program-cancel').onclick = () => $('program-dialog').close();
  $('program-dialog').onclose = () => { shown = null; };
  return { draw };
}
