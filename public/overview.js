import { createChart } from './chart.js';
import { $, el } from './dom.js';
import { opensInBrowser } from './filter.js';
import { CPU, MEMORY, RECEIVED, SENT, formatBytes, formatPercent, formatRate, latest, seriesOf } from './usage.js';

const charts = {
  cpu: createChart({ title: 'Processor', format: formatPercent, axis: { least: 1 } }),
  memory: createChart({ title: 'Memory', format: formatBytes, axis: { bytes: true, least: 1024 * 1024 } }),
  network: createChart({ title: 'Network', names: ['In', 'Out'], format: formatRate, axis: { bytes: true, least: 1024 } }),
};
$('charts').append(charts.cpu.root, charts.memory.root, charts.network.root);
charts.cpu.root.title = '100% is one processor core';

/** Draws the graphs for one container, or for several added together. */
export function drawCharts(ids) {
  charts.cpu.update([seriesOf(ids, CPU)]);
  charts.memory.update([seriesOf(ids, MEMORY)]);
  charts.network.update([seriesOf(ids, RECEIVED), seriesOf(ids, SENT)]);
}

// ---- One row per container. Rows are updated in place so keyboard focus is never lost.

const rows = new Map();

function createRow(id, { onOpen, onControl }) {
  const name = el('button', { className: 'link', onclick: () => onOpen(id) });
  const state = el('span', { className: 'state-word' });
  const meter = () => {
    const value = el('span', { className: 'meter-value' });
    const bar = el('i');
    return { value, bar, cell: el('td', { className: 'meter' }, value, el('span', { className: 'meter-track' }, bar)) };
  };
  const [cpu, memory] = [meter(), meter()];
  const ports = el('td', { className: 'ports' });
  const logs = el('button', { className: 'small', textContent: 'Logs', onclick: () => onOpen(id) });
  const main = el('button', { className: 'small', onclick: () => onControl(id, main.dataset.action) });
  const root = el('tr', {}, el('td', {}, el('div', { className: 'who' }, el('span', { className: 'lamp' }), el('div', {}, name, state))),
    cpu.cell, memory.cell, ports, el('td', { className: 'row-actions' }, logs, main));
  return { root, name, state, cpu, memory, ports, logs, main };
}

/**
 * The table of containers. `entries` are { item, label, word } in the order to show.
 * Bars compare the containers in the table: the longest one uses the most.
 */
export function drawTable(entries, actions) {
  const body = $('container-rows');
  const present = new Set(entries.map((e) => e.item.id));
  for (const [id, row] of rows) {
    if (present.has(id)) continue;
    row.root.remove();
    rows.delete(id);
  }
  const use = new Map(entries.map(({ item }) => [item.id, { cpu: latest([item.id], CPU), memory: latest([item.id], MEMORY) }]));
  const most = (key) => Math.max(0, ...[...use.values()].map((u) => u[key] ?? 0));
  const [mostCpu, mostMemory] = [most('cpu'), most('memory')];
  const show = ({ value, bar }, amount, highest, format) => {
    value.textContent = amount === null ? '–' : format(amount);
    bar.style.width = amount && highest ? `${Math.max(1, (amount / highest) * 100)}%` : '0';
  };
  entries.forEach(({ item, label, word }, index) => {
    if (!rows.has(item.id)) rows.set(item.id, createRow(item.id, actions));
    const row = rows.get(item.id);
    if (body.children[index] !== row.root) body.insertBefore(row.root, body.children[index] ?? null);
    row.root.dataset.state = item.state;
    row.root.dataset.health = item.health ?? '';
    row.name.textContent = label;
    row.name.title = `Open ${item.name}`;
    row.state.textContent = word;
    const { cpu, memory } = use.get(item.id);
    const running = item.state === 'running';
    show(row.cpu, running ? cpu : null, mostCpu, formatPercent);
    show(row.memory, running ? memory : null, mostMemory, formatBytes);
    const key = JSON.stringify([running, item.ports]);
    if (row.ports.dataset.key !== key) {
      row.ports.dataset.key = key;
      row.ports.replaceChildren(...item.ports.map((p) => (running && opensInBrowser(p)
        ? el('a', { href: `http://localhost:${p.host}`, target: '_blank', rel: 'noreferrer', textContent: p.host }) : el('span', { textContent: p.host }))));
    }
    row.logs.setAttribute('aria-label', `Logs of ${item.name}`);
    row.main.dataset.action = running ? 'stop' : 'start';
    row.main.textContent = running ? 'Stop' : 'Start';
    row.main.setAttribute('aria-label', `${row.main.textContent} ${item.name}`);
    row.main.disabled = item.state === 'starting' || item.state === 'stopping';
  });
  $('container-table').hidden = entries.length === 0;
}
