import { api } from './api.js';
import { $, el } from './dom.js';

const MOST = 40;

/** The dialog that adds a service or app the panel did not find by itself, and brings hidden ones back. */
export function createAddTool({ onAdded }) {
  let answer = { services: [], apps: [], hidden: [] };

  function fail(error) {
    $('add-error').hidden = false;
    $('add-error').textContent = error.message;
  }
  async function attempt(work, id) {
    $('add-error').hidden = true;
    try {
      const result = await work();
      $('add-dialog').close();
      onAdded(id ?? result.id);
    } catch (error) {
      fail(error);
    }
  }

  function draw() {
    const query = $('add-find').value.trim().toLowerCase();
    const all = [...answer.apps.map((a) => ({ ...a, kind: 'app', note: a.exe })), ...answer.services.map((s) => ({ ...s, kind: 'service', note: `Windows service ${s.service}` }))]
      .filter((t) => `${t.name} ${t.note}`.toLowerCase().includes(query));
    $('add-list').replaceChildren(...all.slice(0, MOST).map(({ note, ...tool }) => el('li', {}, el('div', {}, el('div', { textContent: tool.name }), el('div', { className: 'muted path', textContent: note, title: note })),
      el('button', { type: 'button', className: 'small', textContent: 'Add', ariaLabel: `Add ${tool.name}`, onclick: () => attempt(() => api('POST', '/api/tools', { ...tool, name: tool.name.slice(0, 60) })) }))));
    $('add-more').textContent = all.length > MOST ? `${all.length - MOST} more. Type to narrow the list.` : all.length ? '' : 'Nothing matches. Enter the path of the program below.';
    $('hidden-tools').hidden = !answer.hidden.length;
    $('hidden-list').replaceChildren(...answer.hidden.map((t) => el('button', { type: 'button', className: 'small', textContent: `Show ${t.name}`, onclick: () => attempt(() => api('POST', `/api/tools/${encodeURIComponent(t.id)}/show`), t.id) })));
  }
  async function load() {
    try {
      answer = await api('GET', '/api/tools');
      draw();
    } catch (error) {
      fail(error);
    }
  }

  $('add-tool').onclick = () => {
    $('add-find').value = $('add-path').value = '';
    $('add-error').hidden = true;
    $('add-dialog').showModal();
    load();
  };
  $('add-find').oninput = draw;
  $('add-close').onclick = () => $('add-dialog').close();
  $('add-by-path').onclick = () => {
    const exe = $('add-path').value.trim().replace(/^"(.*)"$/, '$1');
    attempt(() => api('POST', '/api/tools', { kind: 'app', exe, name: exe.split(/[\\/]/).at(-1).replace(/\.exe$/i, '').slice(0, 60) || 'App' }));
  };
  $('look-again').onclick = async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Looking';
    await api('POST', '/api/tools/find').catch(fail);
    await load();
    button.disabled = false;
    button.textContent = 'Look for new tools';
  };
}
