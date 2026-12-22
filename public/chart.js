import { el } from './dom.js';
import { axisTop } from './usage.js';

const [SHORTEST, LONGEST] = [60 * 1000, 5 * 60 * 1000];
const W = 1000;
const H = 100;
const svg = (tag, attributes) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
};
const clock = (t) => new Date(t).toLocaleTimeString();

/**
 * A line graph that starts at one minute wide and grows to five as data comes in. Pointing at it, or using the arrow keys, reads any moment.
 * `names` has one entry per line. One line needs no legend, because the title says what it is.
 */
export function createChart({ title, names = [title], format, axis }) {
  const values = names.map(() => el('b'));
  const when = el('span', { className: 'chart-when' });
  const legend = el('div', { className: 'chart-now' }, ...names.map((name, i) => (
    names.length > 1 ? el('span', { className: 'chart-key' }, el('i', { className: `series-${i + 1}` }), `${name} `, values[i]) : values[i])));
  const top = el('span');
  const since = el('span');
  const plot = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'chart-plot', 'aria-hidden': 'true' });
  const grid = [0.5, H / 2, H - 0.5].map((y) => svg('line', { x1: 0, x2: W, y1: y, y2: y, class: 'chart-grid' }));
  const area = names.length === 1 ? svg('path', { class: 'chart-area' }) : null;
  const lines = names.map((_, i) => svg('path', { class: `chart-line series-${i + 1}` }));
  const cross = svg('line', { y1: 0, y2: H, class: 'chart-cross', visibility: 'hidden' });
  plot.append(...grid, ...(area ? [area] : []), ...lines, cross);
  const waiting = el('span', { className: 'chart-wait muted' });
  const frame = el('div', { className: 'chart-frame', tabIndex: 0 }, plot, waiting);
  frame.setAttribute('role', 'img');
  const root = el('figure', { className: 'chart' },
    el('figcaption', {}, el('span', { className: 'chart-title' }, title, when), legend),
    el('div', { className: 'chart-body' }, el('div', { className: 'chart-axis' }, top, el('span', { textContent: '0' })), frame),
    el('div', { className: 'chart-time' }, since, el('span', { textContent: 'now' })));

  let data = names.map(() => []);
  let end = 0;
  let width = SHORTEST;
  let pointed = null; // the time being read, or null for now
  const xOf = (t) => W - ((end - t) / width) * W;

  function read() {
    const all = data[0];
    const measured = all.filter((_, i) => data.some((d) => d[i][1] !== null));
    const at = pointed === null ? all.at(-1) : measured.reduce((best, p) => (!best || Math.abs(p[0] - pointed) < Math.abs(best[0] - pointed) ? p : best), null);
    const index = at ? all.indexOf(at) : -1;
    values.forEach((node, i) => {
      const value = index < 0 ? null : data[i][index][1];
      node.textContent = value === null ? '–' : format(value);
    });
    const reading = pointed !== null && at;
    when.textContent = reading ? ` at ${clock(at[0])}` : '';
    cross.setAttribute('visibility', reading ? 'visible' : 'hidden');
    if (reading) { cross.setAttribute('x1', xOf(at[0])); cross.setAttribute('x2', xOf(at[0])); }
  }

  frame.onpointermove = (event) => {
    const box = frame.getBoundingClientRect();
    pointed = end - (1 - (event.clientX - box.left) / box.width) * width;
    read();
  };
  frame.onpointerleave = frame.onblur = () => { pointed = null; read(); };
  frame.onkeydown = (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step || !data[0].length) return;
    event.preventDefault();
    const times = data[0].map((p) => p[0]);
    const current = pointed === null ? times.length - 1 : times.reduce((best, t, i) => (Math.abs(t - pointed) < Math.abs(times[best] - pointed) ? i : best), 0);
    pointed = times[Math.min(times.length - 1, Math.max(0, current + step))];
    read();
  };

  return {
    root,
    /** `series` has one list of [time, value] per line. A null value leaves a gap. */
    update(series) {
      data = series;
      end = series[0].at(-1)?.[0] ?? 0;
      const first = series.flat().find((p) => p[1] !== null)?.[0] ?? end;
      width = [1, 2, 3, 4].map((minutes) => minutes * SHORTEST).find((ms) => ms >= end - first) ?? LONGEST;
      since.textContent = `${width / SHORTEST} min ago`;
      const known = series.flat().map((p) => p[1]).filter((v) => v !== null);
      const highest = axisTop(Math.max(0, ...known), axis);
      top.textContent = format(highest).replace('.0', '');
      waiting.textContent = known.length ? '' : 'Measuring';
      series.forEach((points, i) => {
        let line = '';
        let fill = '';
        let run = [];
        const finish = () => {
          if (run.length) {
            // A single moment would be invisible, so it gets a short stroke.
            const drawn = run.length > 1 ? run : [run[0], [run[0][0] + 2, run[0][1]]];
            const path = drawn.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L');
            line += `M${path}`;
            fill += `M${drawn[0][0].toFixed(1)} ${H}L${path}L${drawn.at(-1)[0].toFixed(1)} ${H}Z`;
          }
          run = [];
        };
        for (const [t, value] of points) {
          if (value === null) finish();
          else run.push([xOf(t), H - (value / highest) * (H - 3)]);
        }
        finish();
        lines[i].setAttribute('d', line);
        area?.setAttribute('d', fill);
      });
      read();
      frame.setAttribute('aria-label', known.length
        ? `${title}, last ${width / SHORTEST} min. ${names.map((name, i) => `${names.length > 1 ? `${name} ` : ''}now ${values[i].textContent}`).join(', ')}. Highest ${format(Math.max(...known))}.`
        : `${title}: measuring`);
    },
  };
}
