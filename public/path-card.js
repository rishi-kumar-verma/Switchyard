import { api } from './api.js';
import { confirmFirst } from './dialog.js';
import { $, el, hideMessage, showMessage } from './dom.js';
import { plural } from './format.js';

/** The folders where Windows looks for programs. Only the user's own list is changed here. */
export function createPathCard({ onChange }) {
  async function change(action, body, done) {
    hideMessage();
    try {
      await api('POST', `/api/path/${action}`, body);
      showMessage(`${done} Open a new terminal to notice it.`);
      await load();
      onChange();
      return true;
    } catch (error) {
      showMessage(error.message, true);
      return false;
    }
  }

  const remove = async (entry) => {
    if (await confirmFirst({ title: 'Take this folder off PATH?', text: `${entry.folder}\n\nTerminals no longer find the programs in it by name. The folder and its files stay.`, action: 'Take off PATH' })) change('remove', { folder: entry.text }, 'The folder is off your PATH.');
  };

  async function load() {
    try {
      const { entries, undo } = await api('GET', '/api/path');
      const odd = [[entries.filter((e) => e.missing).length, 'missing'], [entries.filter((e) => e.repeated && !e.missing).length, 'listed twice']].filter(([n]) => n).map(([n, word]) => `${n} ${word}`);
      $('path-summary').textContent = `Show ${plural(entries.length, 'folder')}${odd.length ? `: ${odd.join(', ')}` : ''}`;
      $('path-rows').replaceChildren(...entries.map((e, i) => el('tr', {},
        el('td', { className: 'number muted', textContent: i + 1 }), el('td', {}, el('div', { className: 'full-path', textContent: e.folder })),
        el('td', {}, e.missing ? el('span', { className: 'attention', textContent: 'Missing' }) : e.repeated ? el('span', { className: 'muted', textContent: 'Listed twice' }) : ''),
        el('td', { className: 'optional muted', textContent: e.scope === 'user' ? 'Yours' : 'System' }),
        el('td', { className: 'row-actions' }, e.scope === 'user' ? el('button', { className: 'small', textContent: 'Remove', ariaLabel: `Take ${e.folder} off PATH`, onclick: () => remove(e) }) : ''))));
      $('path-undo').hidden = !undo;
      $('path-undo').title = undo ?? '';
      $('path-undo').onclick = async () => { if (await confirmFirst({ title: 'Undo the last change?', text: undo, action: 'Undo', calm: true })) change('undo', {}, 'Undone.'); };
    } catch (error) {
      $('path-summary').textContent = `PATH could not be read: ${error.message}`;
    }
  }

  $('path-form').onsubmit = async (event) => {
    event.preventDefault();
    if (await change('add', { folder: $('path-folder').value }, 'The folder is on your PATH.')) $('path-folder').value = '';
  };
  return { load };
}
