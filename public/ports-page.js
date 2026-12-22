import { api } from './api.js';
import { confirmFirst } from './dialog.js';
import { $, el, hideMessage, showMessage } from './dom.js';
import { opensInBrowser, portsToShow } from './filter.js';
import { whileShown } from './pages.js';

const COMMON = [3000, 3001, 4200, 5000, 5173, 8000, 8080, 8888];

export function createPortsPage({ onOpenTool }) {
  let ports = [];
  let drawn = '';

  async function stop(entry) {
    if (!await confirmFirst({
      title: `Stop ${entry.program} on port ${entry.port}?`,
      text: `It closes at once, with everything it started. Unsaved work in it will be lost.\n${entry.path ?? ''}`.trim(), action: `Stop ${entry.program}`,
    })) return;
    hideMessage();
    try {
      await api('POST', `/api/ports/${entry.port}/stop`, { pid: entry.pid, started: entry.started });
      showMessage(`Port ${entry.port} is free.`);
    } catch (error) {
      showMessage(error.message, true);
    }
    loop.now();
  }

  function row(p) {
    const web = opensInBrowser({ inside: p.port }) && !p.system;
    return el('tr', {},
      el('td', { className: 'number' }, web ? el('a', { href: `http://localhost:${p.port}`, target: '_blank', rel: 'noreferrer', textContent: p.port }) : String(p.port)),
      el('td', {}, el('div', { className: 'strong', textContent: p.tool ? `${p.tool.name} (${p.program})` : p.program }), el('div', { className: 'muted path', textContent: p.path ?? '', title: p.path ?? '' })),
      el('td', { className: 'optional' }, p.open ? 'Other computers too' : 'This PC only'),
      el('td', { className: 'number optional' }, String(p.pid)),
      el('td', { className: 'row-actions' }, p.tool ? el('button', { className: 'small', textContent: 'Open', ariaLabel: `Open ${p.tool.name}`, onclick: () => onOpenTool(p.tool.id) })
        : p.keep ? el('span', { className: 'muted', textContent: p.keep }) : el('button', { className: 'small', textContent: 'Stop', ariaLabel: `Stop ${p.program} on port ${p.port}`, onclick: () => stop(p) })));
  }

  function draw() {
    const text = $('port-find').value;
    const shown = portsToShow(ports, { text, windows: $('port-windows').checked });
    const used = new Set(ports.map((p) => p.port));
    const asked = Number(text.trim());
    const free = Number.isInteger(asked) && asked >= 1 && asked <= 65535 && !used.has(asked);
    $('port-answer').textContent = free ? `Port ${asked} is free.` : used.has(asked) ? `Port ${asked} is in use.` : `Free right now: ${COMMON.filter((p) => !used.has(p)).join(', ') || 'none of the usual ones'}`;
    const key = JSON.stringify(shown);
    if (key === drawn) return; // leaves keyboard focus alone
    drawn = key;
    $('port-rows').replaceChildren(...shown.map(row));
    $('port-table').hidden = !shown.length;
    $('port-none').hidden = shown.length > 0;
  }

  const loop = whileShown(async () => {
    try {
      ({ ports } = await api('GET', '/api/ports'));
      draw();
    } catch (error) {
      $('port-answer').textContent = `The ports could not be read: ${error.message}`;
    }
  }, 4000);
  $('port-find').oninput = draw;
  $('port-windows').onchange = draw;
  return loop;
}
