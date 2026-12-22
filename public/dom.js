export const $ = (id) => document.getElementById(id);

/** Creates an element. Text is always set as text, never as HTML. */
export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** An icon from the set at the top of index.html. */
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

export function showMessage(text, bad = false) {
  $('message').hidden = false;
  $('message').classList.toggle('bad', bad);
  $('message-text').textContent = text;
}
export const hideMessage = () => { $('message').hidden = true; };

/** A small button that copies text and says so. */
export function copyButton(text, what) {
  const button = el('button', { type: 'button', className: 'icon quiet copy', title: `Copy the ${what}`, ariaLabel: `Copy the ${what}`, onclick: async () => {
    await navigator.clipboard.writeText(text);
    button.replaceChildren(icon('check'));
    setTimeout(() => button.replaceChildren(icon('copy')), 1500);
  } }, icon('copy'));
  return button;
}
