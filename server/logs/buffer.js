// OSC sequences (window titles, links), then CSI sequences (colours, cursor), then lone escapes.
const CONTROL = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[@-Z\\-_]/g;

/** The most recent log lines of one tool, with live subscribers. */
export class LogBuffer {
  #lines = [];
  #next = 1;
  #subscribers = new Set();

  constructor(limit = 2000) {
    this.limit = limit;
  }

  push(text, stream = 'out') {
    const t = Date.now();
    const added = String(text).split(/\r?\n/).map((line) => ({
      n: this.#next++, t, stream, text: line.replace(CONTROL, ''),
    }));
    this.#lines.push(...added);
    if (this.#lines.length > this.limit) this.#lines.splice(0, this.#lines.length - this.limit);
    for (const fn of this.#subscribers) fn(added);
  }

  recent(count = this.limit) {
    return this.#lines.slice(-count);
  }

  clear() {
    this.#lines = [];
  }

  subscribe(fn) {
    this.#subscribers.add(fn);
    return () => this.#subscribers.delete(fn);
  }
}
