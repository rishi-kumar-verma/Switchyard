import { $ } from './dom.js';

/** Asks a question. Each answer settles its own question at once, so none is left waiting. */
export function confirmFirst({ title, text, action, calm = false }) {
  const dialog = $('confirm-dialog');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = action;
  $('confirm-yes').className = calm ? 'primary' : 'danger'; // red is for what cannot be undone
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
