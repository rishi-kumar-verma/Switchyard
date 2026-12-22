import { api } from './api.js';
import { $, el } from './dom.js';
import { ago, gitText, plural } from './format.js';
import { favouriteEditor, openButtons } from './open-folder.js';

export function createProjectsPage({ onAdd, onOpenTool }) {
  let answer = null;
  let loading = false;

  function row(p) {
    const add = p.added ? el('button', { className: 'small', textContent: 'Show', ariaLabel: `Show ${p.name} in Tools`, onclick: () => onOpenTool(p.added) })
      : el('button', { className: 'small', textContent: 'Add', title: 'Start and stop it from the panel', ariaLabel: `Add ${p.name}`, onclick: () => onAdd({ name: p.name, folder: p.folder, command: p.commands[0] ?? '' }) });
    return el('tr', {},
      el('td', {}, el('div', { className: 'strong', textContent: p.name }), el('div', { className: 'muted path', textContent: p.folder, title: p.folder })),
      el('td', { className: 'optional', textContent: p.kind }),
      el('td', {}, ...(p.git ? [el('div', { className: 'mono', textContent: p.git.branch }), el('div', { className: p.git.changes || p.git.ahead || p.git.behind ? 'attention' : 'muted', textContent: gitText(p.git) })] : [el('span', { className: 'muted', textContent: 'No Git' })])),
      el('td', { className: 'optional' }, ...(p.git?.commit ? [el('div', { className: 'path', textContent: p.git.commit.subject, title: p.git.commit.subject }), el('div', { className: 'muted', textContent: ago(p.git.commit.time) })] : [])),
      el('td', { className: 'row-actions' }, add, ...openButtons(p.folder, answer.editors)));
  }

  function draw() {
    const query = $('project-find').value.trim().toLowerCase();
    const shown = answer.projects.filter((p) => [p.name, p.kind, p.git?.branch].some((v) => v?.toLowerCase().includes(query)));
    $('found-rows').replaceChildren(...shown.map(row));
    $('found-table').hidden = !shown.length;
    $('found-tools').hidden = !answer.projects.length;
    $('found-note').textContent = answer.problem ?? (!answer.folder ? 'Enter the folder where you keep your projects. The panel looks up to three levels deep and changes nothing in it.'
      : !answer.projects.length ? 'No projects were found in this folder.' : !shown.length ? 'No projects match.'
        : `${plural(answer.projects.length, 'project')} found${answer.cut ? '. There may be more: choose a smaller folder to see all of them' : ''}.`);
  }

  async function load() {
    if (loading) return;
    loading = true;
    $('found-note').textContent = 'Looking for projects.';
    $('folder-save').disabled = true;
    try {
      answer = await api('GET', '/api/found-projects');
      if (document.activeElement !== $('projects-folder')) $('projects-folder').value = answer.folder ?? '';
      $('editor').replaceChildren(...answer.editors.map((e) => el('option', { value: e.id, textContent: e.name })));
      $('editor').value = favouriteEditor(answer.editors)?.id ?? '';
      $('editor-label').hidden = answer.editors.length < 2;
      draw();
    } catch (error) {
      $('found-note').textContent = error.message;
    }
    $('folder-save').disabled = false;
    loading = false;
  }

  $('folder-form').onsubmit = async (event) => {
    event.preventDefault();
    try {
      await api('PUT', '/api/projects-folder', { folder: $('projects-folder').value });
      $('projects-folder').blur();
      await load();
    } catch (error) {
      $('found-note').textContent = error.message;
    }
  };
  $('project-find').oninput = () => answer && draw();
  $('editor').onchange = (event) => { localStorage.setItem('editor', event.target.value); draw(); };
  return { show: load, load };
}
