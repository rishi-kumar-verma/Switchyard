import { $ } from './dom.js';

/** Asks a question. Each answer settles its own question at once, so none is left waiting. */
export function confirmFirst({ title, text, action }) {
  const dialog = $('confirm-dialog');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = action;
  dialog.showModal();
  return new Promise((resolve) => {
    const answer = (yes) => {
      dialog.close();
      resolve(yes);
    };
    $('confirm-yes').onclick = () => answer(true);
    $('confirm-no').onclick = () => answer(false);
    dialog.oncancel = () => resolve(false); // Escape key
  });
}
