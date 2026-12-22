import { api } from './api.js';
import { confirmFirst } from './dialog.js';
import { $, el, hideMessage, showMessage } from './dom.js';
import { plural } from './format.js';
import { easyUpdates, updateText } from './update-text.js';

const folderOf = (file) => file.replace(/\\[^\\]+$/, '');

/** The installed tools: versions, updates, and which copy Windows uses. */
export function createToolsTable({ onPathChange }) {
  let versions = null;
  let updates = new Map(); // tool name -> what can be installed
  let jobs = new Map(); // tool name -> how its update goes
  let looking = false;
  let watching = false;
  const opened = new Set(); // tools whose other copies are shown

  const active = (job) => ['waiting', 'running'].includes(job?.state);
  const busy = () => [...jobs.values()].some(active);
  const keep = (list) => { jobs = new Map(list.map((j) => [j.name, j])); };

  async function attempt(work) {
    hideMessage();
    try {
      await work();
      return true;
    } catch (error) {
      showMessage(error.message, true);
      return false;
    }
  }

  async function install(list) {
    if (!await confirmFirst({ ...updateText(list, versions), calm: true })) return;
    const names = list.map((u) => u.name);
    if (await attempt(async () => keep((await api('POST', '/api/updates/start', { names })).jobs))) watch();
    draw();
  }

  /** Follows the installers until all are done, then reads the versions again. */
  async function watch() {
    if (watching) return;
    watching = true;
    const followed = new Set(); // not updates that were reported before
    let last = '';
    while (busy()) {
      for (const job of jobs.values()) if (active(job)) followed.add(job.name);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const answer = await api('GET', '/api/updates/jobs').catch(() => null);
      if (!answer) continue; // the panel is away for a moment
      keep(answer.jobs);
      if (JSON.stringify(answer.jobs) !== last) draw();
      last = JSON.stringify(answer.jobs);
    }
    watching = false;
    const results = [...jobs.values()].filter((j) => followed.has(j.name));
    showMessage(results.map((j) => (j.state === 'done' ? `${j.name}: ${j.text}` : `${j.name} was not updated. ${j.text}`)).join('\n'), results.some((j) => j.state === 'failed'));
    await check(true);
  }

  async function use(tool, other) {
    if (!await confirmFirst({
      title: `Use ${tool.name} ${other.version}?`, action: 'Use this copy', calm: true,
      text: `Windows will look in ${folderOf(other.path)} before ${folderOf(tool.path)}. This counts for every program in those folders, not only ${tool.name}.\n\n${other.admin ? 'Both folders are on the system PATH, so Windows asks for permission. ' : ''}Terminals and editors that are open now notice it after a restart. You can undo it under "Folders on PATH".`,
    })) return;
    if (await attempt(() => api('POST', '/api/path/use', { name: tool.name, file: other.path }))) {
      showMessage(`${tool.name} ${other.version} now comes first. Open a new terminal to use it.`);
      onPathChange();
      check(true, false);
    }
  }

  function copies(tool) {
    if (!tool.others.length) return '';
    const details = el('details', { open: opened.has(tool.name), ontoggle: () => (details.open ? opened.add(tool.name) : opened.delete(tool.name)) },
      el('summary', { textContent: `${plural(tool.others.length, 'more copy').replace(/copys$/, 'copies')} on PATH, not used` }),
      ...tool.others.map((o) => el('div', { className: 'copy-row' }, el('div', { className: 'muted path', textContent: o.path, title: o.path }),
        el('div', { className: 'muted' }, o.version ? `Version ${o.version}. ` : '', o.reason ?? el('button', { className: 'small', textContent: 'Use this one', ariaLabel: `Use ${tool.name} ${o.version} from ${folderOf(o.path)}`, onclick: () => use(tool, o) })))));
    return details;
  }

  function action(tool) {
    const job = jobs.get(tool.name);
    if (job?.state === 'running') return el('span', { className: 'attention', textContent: 'Updating' });
    if (job?.state === 'waiting') return el('span', { className: 'muted', textContent: 'Waiting' });
    const update = updates.get(tool.name);
    return update?.ready ? el('button', { className: 'small', textContent: 'Update', ariaLabel: `Update ${tool.name} to ${update.latest}`, onclick: () => install([update]) }) : '';
  }

  function draw() {
    if (!versions) return;
    $('version-rows').replaceChildren(...versions.filter((v) => v.version).map((tool) => {
      const update = updates.get(tool.name);
      return el('tr', {}, el('td', { className: 'strong', textContent: tool.name }),
        el('td', {}, el('div', { className: 'mono', textContent: tool.version }), update?.latest ? el('div', { className: 'newer', textContent: `${update.latest} available` }) : ''),
        el('td', { className: 'optional' }, el('div', { className: 'muted path', textContent: tool.path, title: tool.path }), update?.note ? el('div', { className: 'note', textContent: update.note }) : '', copies(tool)),
        el('td', { className: 'row-actions' }, action(tool)));
    }));
    const easy = easyUpdates([...updates.values()]).filter((u) => !active(jobs.get(u.name)));
    $('update-all').hidden = easy.length < 2;
    $('update-all').textContent = `Update ${easy.length} tools`;
    $('update-all').onclick = () => install(easy);
  }

  async function check(again = false, withUpdates = true) {
    if (looking) return;
    looking = true;
    $('versions-again').disabled = true;
    $('versions-note').textContent = 'Checking what is installed. This takes a few seconds.';
    try {
      ({ versions } = await api(again ? 'POST' : 'GET', '/api/versions'));
      draw();
      let problems = [];
      if (withUpdates) {
        $('versions-note').textContent = 'Looking for updates.';
        const answer = await api(again ? 'POST' : 'GET', '/api/updates');
        updates = new Map(answer.updates.map((u) => [u.name, u]));
        keep(answer.jobs);
        problems = answer.problems;
        draw();
      }
      const missing = versions.filter((v) => !v.version).map((v) => v.name);
      const ready = [...updates.values()].filter((u) => u.latest).length;
      $('versions-note').textContent = [...problems, withUpdates && !problems.length && (ready ? `${plural(ready, 'update')} found.` : 'No updates found.'), missing.length && `Not found on PATH: ${missing.join(', ')}.`].filter(Boolean).join(' ');
    } catch (error) {
      $('versions-note').textContent = `The tools could not be checked: ${error.message}`;
    }
    looking = false;
    $('versions-again').disabled = false;
    if (busy()) watch();
  }

  $('versions-again').onclick = () => check(true);
  return { show() { if (!versions) check(); }, check, versions: () => versions };
}
