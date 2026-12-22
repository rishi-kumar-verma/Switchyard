import { api } from './api.js';
import { el, showMessage } from './dom.js';

export const favouriteEditor = (editors) => editors.find((e) => e.id === localStorage.getItem('editor')) ?? editors[0];

/** Buttons that open a folder in the chosen editor, a terminal and File Explorer. */
export function openButtons(folder, editors, className = 'small') {
  const editor = favouriteEditor(editors);
  const button = (textContent, target, title) => el('button', { className, textContent, title, onclick: async () => {
    try { await api('POST', '/api/open-folder', { folder, target }); } catch (error) { showMessage(error.message, true); }
  } });
  return [...(editor ? [button(editor.name, editor.id, `Open the folder in ${editor.name}`)] : []), button('Terminal', 'terminal', 'Open a terminal in the folder'), button('Folder', 'explorer', 'Show the folder in File Explorer')];
}
