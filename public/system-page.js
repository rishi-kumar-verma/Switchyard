import { api } from './api.js';
import { $, el, showMessage } from './dom.js';
import { duration, formatBytes, plural } from './format.js';
import { whileShown } from './pages.js';

const PROGRAM_NAMES = { svchost: 'Windows services', msedgewebview2: 'Web views of apps', vmmem: 'WSL and containers', vmmemWSL: 'WSL and containers', MsMpEng: 'Windows Defender' };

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
  let versions = null;

  const loop = whileShown(async () => {
    try {
      now = await api('GET', '/api/system');
    } catch {
      return; // the message about the lost connection is shown already
    }
    const { memory } = now;
    const used = (memory.total - memory.free) / memory.total * 100;
    $('stats').replaceChildren(
      tile('Processor', `${now.cpu}%`, `${now.model}, ${now.cores} threads`, now.cpu, now.cpu >= 90),
      tile('Memory', `${formatBytes(memory.free)} free`, `of ${formatBytes(memory.total)}`, used, used >= 90),
      ...now.disks.map((d) => tile(`Disk ${d.name}`, `${formatBytes(d.free)} free`, `of ${formatBytes(d.total)}`, (d.total - d.free) / d.total * 100, d.free / d.total < 0.1)));
    $('system-note').textContent = `${now.windows}. On for ${duration(now.uptime)}.`;
    const most = now.heaviest[0]?.bytes ?? 1;
    $('heavy-rows').replaceChildren(...now.heaviest.map((p) => {
      const bar = el('i');
      bar.style.width = `${p.bytes / most * 100}%`;
      return el('tr', {}, el('td', {}, PROGRAM_NAMES[p.name] ?? p.name, p.count > 1 ? el('span', { className: 'muted', textContent: ` ${plural(p.count, 'process').replace(/processs$/, 'processes')}` }) : ''),
        el('td', { className: 'meter' }, el('span', { className: 'meter-value', textContent: formatBytes(p.bytes) }), el('span', { className: 'meter-track' }, bar)));
    }));
  }, 3000);

  async function check(method = 'GET') {
    $('versions-again').disabled = true;
    $('versions-note').textContent = 'Checking what is installed. This takes a few seconds.';
    try {
      ({ versions } = await api(method, '/api/versions'));
      const missing = versions.filter((v) => !v.version).map((v) => v.name);
      $('version-rows').replaceChildren(...versions.filter((v) => v.version).map((v) => el('tr', {}, el('td', { className: 'strong', textContent: v.name }), el('td', { className: 'mono', textContent: v.version }),
        el('td', { className: 'optional' }, el('div', { className: 'muted path', textContent: v.path, title: v.path }),
          v.others.length ? el('details', {}, el('summary', { textContent: `${plural(v.others.length, 'more copy').replace(/copys$/, 'copies')} on PATH, not used` }), ...v.others.map((o) => el('div', { className: 'muted path', textContent: o, title: o }))) : ''))));
      $('versions-note').textContent = missing.length ? `Not found on PATH: ${missing.join(', ')}.` : '';
    } catch (error) {
      $('versions-note').textContent = `The versions could not be read: ${error.message}`;
    }
    $('versions-again').disabled = false;
  }
  $('versions-again').onclick = () => check('POST');
  $('system-copy').onclick = async () => {
    if (!now || !versions) return showMessage('Still checking. Try again in a moment.');
    await navigator.clipboard.writeText(asText(now, versions));
    showMessage('Copied. Paste it into a bug report or a message.');
  };
  return { show() { loop.show(); if (!versions) check(); }, hide: loop.hide };
}
