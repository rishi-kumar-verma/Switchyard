import { $, copyButton, el } from './dom.js';
import { ago, formatBytes } from './format.js';

const part = (title, ...content) => el('section', {}, el('h3', { textContent: title }), ...content);
const facts = (pairs) => el('dl', { className: 'pairs' }, ...pairs.filter(([, value]) => value !== null && value !== undefined).flatMap(([label, value]) => [el('dt', { textContent: label }), el('dd', {}, value)]));

/** Draws everything about one container that its log does not say. */
export function drawContainerDetails(d) {
  const time = (value) => value && ago(Date.parse(value));
  $('details').replaceChildren(
    ...(d.outOfMemory ? [el('p', { className: 'problem', textContent: 'It was ended because it ran out of memory. Give it a higher memory limit, or find out what uses so much.' })] : []),
    ...(d.addresses.length ? [part('Connect from this PC', ...d.addresses.map((a) => el('div', { className: 'copy-line' }, el('code', { textContent: a }), copyButton(a, 'address'))))] : []),
    part('Running', facts([
      ['Restarted', d.restarts ? `${d.restarts} times by its engine` : 'Never by its engine'], ['Restarts by itself', d.restartPolicy],
      ['Started', time(d.started)], ['Ended', time(d.finished)], ['Exit code', d.exitCode === null || !d.finished ? null : String(d.exitCode)], ['Created', time(d.created)],
      ['Memory limit', d.memoryLimit ? formatBytes(d.memoryLimit) : 'None'],
    ])),
    part('Settings', d.settings.length ? facts(d.settings.map((s) => [s.name, s.value || '(empty)'])) : el('p', { className: 'muted', textContent: 'None' })),
    part('Storage', d.storage.length ? facts(d.storage.map((s) => [s.to, `${s.from || s.kind}${s.readOnly ? ' (read only)' : ''}`])) : el('p', { className: 'muted', textContent: 'Nothing is kept when this container is removed.' })),
    part('Networks', d.networks.length ? facts(d.networks.map((n) => [n.name, n.address ?? 'Not connected now'])) : el('p', { className: 'muted', textContent: 'None' })));
}
