import { $ } from './dom.js';

/** Switches between the pages in the top bar. The address remembers the page, so Back works. */
export function createPages(pages) {
  const links = [...document.querySelectorAll('.nav a')];
  let shown = null;

  function show() {
    const wanted = location.hash.slice(1);
    const name = Object.hasOwn(pages, wanted) ? wanted : 'tools';
    if (name === shown) return;
    pages[shown]?.hide?.();
    shown = name;
    for (const key of Object.keys(pages)) $(`page-${key}`).hidden = key !== name;
    for (const link of links) {
      if (link.hash === `#${name}`) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    document.body.dataset.page = name;
    pages[name].show?.();
  }
  window.addEventListener('hashchange', show);
  show();
  return { go(name) { location.hash = name; show(); } };
}

/** Repeats work while a page is shown, never twice at once. */
export function whileShown(work, everyMs) {
  let timer = null;
  let on = false;
  let running = false;
  async function step() {
    if (running) return;
    clearTimeout(timer);
    running = true;
    await work();
    running = false;
    if (on) timer = setTimeout(step, everyMs);
  }
  return { show() { on = true; step(); }, hide() { on = false; clearTimeout(timer); }, now: step };
}
