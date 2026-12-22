import { $, el } from './dom.js';
import { ago } from './format.js';
import { newProblems } from './problems.js';

const KEPT = 30;

/** The bell: recent problems, and Windows notifications if the user wants them. */
export function createAlerts({ onOpen }) {
  let recent = JSON.parse(localStorage.getItem('alerts') ?? '[]');
  let unseen = 0;
  let before = null;
  const wanted = () => localStorage.getItem('notify') === 'yes' && Notification.permission === 'granted';

  function draw() {
    $('alert-count').hidden = !unseen;
    $('alert-count').textContent = unseen;
    $('alerts').setAttribute('aria-label', unseen ? `Problems, ${unseen} new` : 'Problems');
    $('alerts-none').hidden = recent.length > 0;
    $('alerts-clear').hidden = !recent.length;
    $('alerts-list').replaceChildren(...recent.map((a) => el('li', {},
      el('button', { className: 'link', textContent: a.name, onclick: () => { $('alerts-dialog').close(); onOpen(a.id); } }),
      el('span', { textContent: a.text }), el('span', { className: 'muted', textContent: ago(a.time) }))));
    $('notify').checked = wanted();
    $('notify').disabled = Notification.permission === 'denied';
    $('notify-help').textContent = Notification.permission === 'denied'
      ? 'This browser blocks notifications for the panel. Allow them in its site settings first.' : 'Only while this page is open in a tab.';
  }
  function keep() {
    localStorage.setItem('alerts', JSON.stringify(recent));
    draw();
  }

  $('alerts').onclick = () => {
    unseen = 0;
    draw();
    $('alerts-dialog').showModal();
  };
  $('alerts-close').onclick = () => $('alerts-dialog').close();
  $('alerts-clear').onclick = () => { recent = []; keep(); };
  $('notify').onchange = async (event) => {
    const on = event.target.checked && await Notification.requestPermission() === 'granted';
    localStorage.setItem('notify', on ? 'yes' : 'no');
    draw();
  };
  draw();

  return {
    /** Compares with the last list. After a break in the connection the first list only counts as a start. */
    update(items) {
      const found = before ? newProblems(before, items) : [];
      before = items;
      if (!found.length) return;
      recent = [...found.map((f) => ({ ...f, time: Date.now() })), ...recent].slice(0, KEPT);
      unseen += found.length;
      keep();
      if (!wanted()) return;
      for (const f of found) {
        // The tag makes two open tabs show it once.
        const note = new Notification(f.name, { body: f.text, tag: `switchyard ${f.id}`, icon: '/icon.svg' });
        note.onclick = () => { window.focus(); onOpen(f.id); note.close(); };
      }
    },
    reset() { before = null; },
  };
}
