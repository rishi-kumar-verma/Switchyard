import { api } from './api.js';
import { $, el, showMessage } from './dom.js';
import { duration, formatBytes } from './format.js';
import { createMemory } from './memory.js';
import { whileShown } from './pages.js';
import { createPathCard } from './path-card.js';
import { createToolsTable } from './tools-table.js';

/** A figure with a bar. The bar turns to a warning when little is left. */
function tile(title, value, note, share, tight) {
  const bar = el('i');
  bar.style.width = `${Math.min(100, Math.max(0, share))}%`;
  const meter = el('span', { className: 'meter-track' }, bar);
  const root = el('div', { className: 'stat' }, el('h3', { textContent: title }), el('b', { textContent: value }), meter, el('span', { className: 'muted', textContent: note }));
  root.classList.toggle('tight', tight);
  return root;
}

/** Everything on the page as text, for a bug report or a colleague. */
export function asText(now, versions) {
  return [now.windows, `${now.model}, ${now.cores} threads`, `Memory: ${formatBytes(now.memory.total)}, ${formatBytes(now.memory.free)} free`,
    ...now.disks.map((d) => `Disk ${d.name} ${formatBytes(d.total)}, ${formatBytes(d.free)} free`), '', ...versions.filter((v) => v.version).map((v) => `${v.name} ${v.version}`)].join('\n');
}

export function createSystemPage() {
  let now = null;
  const path = createPathCard({ onChange: () => tools.check(true, false) });
  const tools = createToolsTable({ onPathChange: path.load });
  const memory = createMemory({ onChange: () => loop.now() });

  const loop = whileShown(async () => {
    try {
      now = await api('GET', '/api/system');
    } catch {
      return; // the message about the lost connection is shown already
    }
    const { total, free } = now.memory;
    const used = (total - free) / total * 100;
    $('stats').replaceChildren(
      tile('Processor', `${now.cpu}%`, `${now.model}, ${now.cores} threads`, now.cpu, now.cpu >= 90),
      tile('Memory', `${formatBytes(free)} free`, `of ${formatBytes(total)}`, used, used >= 90),
      ...now.disks.map((d) => tile(`Disk ${d.name}`, `${formatBytes(d.free)} free`, `of ${formatBytes(d.total)}`, (d.total - d.free) / d.total * 100, d.free / d.total < 0.1)));
    $('system-note').textContent = `${now.windows}. On for ${duration(now.uptime)}.`;
    memory.draw(now.heaviest);
  }, 3000);

  $('system-copy').onclick = async () => {
    const versions = tools.versions();
    if (!now || !versions) return showMessage('Still checking. Try again in a moment.');
    await navigator.clipboard.writeText(asText(now, versions));
    showMessage('Copied. Paste it into a bug report or a message.');
  };
  return { show() { loop.show(); tools.show(); path.load(); }, hide: loop.hide };
}
