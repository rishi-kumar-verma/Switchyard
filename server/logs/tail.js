import { open } from 'node:fs/promises';
import { readdirSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { join } from 'node:path';

const MAX_CATCH_UP = 1024 * 1024;

/** Follows a log file, coping with truncation and with a newer file taking over. */
export class Tail {
  #path = null;
  #position = 0;
  #partial = '';
  #decoder = new StringDecoder('utf8');
  #timer = null;
  #running = false;

  /**
   * @param {{ resolvePath: () => string|null, onLines: (lines: string[]) => void,
   *           intervalMs?: number, initialBytes?: number }} options
   */
  constructor({ resolvePath, onLines, intervalMs = 500, initialBytes = 64 * 1024 }) {
    this.resolvePath = resolvePath;
    this.onLines = onLines;
    this.intervalMs = intervalMs;
    this.initialBytes = initialBytes;
  }

  async start() {
    if (this.#running) return;
    this.#running = true;
    await this.#tick();
  }

  stop() {
    this.#running = false;
    clearTimeout(this.#timer);
  }

  async #tick() {
    try {
      await this.#poll();
    } catch {
      // The file may be missing or briefly locked. The next tick tries again.
    }
    if (this.#running) this.#timer = setTimeout(() => this.#tick(), this.intervalMs);
  }

  async #poll() {
    const path = this.resolvePath();
    if (!path) return;
    if (path !== this.#path) {
      const first = this.#path === null;
      if (!first) await this.#read(this.#path).catch(() => {});
      this.#reset(0);
      this.#path = path;
      await this.#read(path, first);
      return;
    }
    await this.#read(path);
  }

  #reset(position) {
    this.#position = position;
    this.#partial = '';
    this.#decoder = new StringDecoder('utf8');
  }

  async #read(path, first = false) {
    const file = await open(path, 'r');
    try {
      const { size } = await file.stat();
      if (size < this.#position) this.#reset(0);

      let skipToNewline = false;
      if (size - this.#position > (first ? this.initialBytes : MAX_CATCH_UP)) {
        this.#reset(size - this.initialBytes);
        skipToNewline = true;
      }
      if (size === this.#position) return;

      const bytes = Buffer.alloc(size - this.#position);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, this.#position);
      this.#position += bytesRead;

      let chunk = bytes.subarray(0, bytesRead);
      if (skipToNewline) chunk = chunk.subarray(chunk.indexOf(10) + 1);

      const lines = (this.#partial + this.#decoder.write(chunk)).split(/\r?\n/);
      this.#partial = lines.pop();
      if (lines.length) this.onLines(lines);
    } finally {
      await file.close();
    }
  }
}

/** The most recently changed file in a folder whose name matches, or null. */
export function newestMatching(folder, pattern) {
  let names;
  try {
    names = readdirSync(folder).filter((name) => pattern.test(name));
  } catch {
    return null;
  }
  let newest = null;
  for (const name of names) {
    const path = join(folder, name);
    const modified = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    if (modified !== undefined && (!newest || modified > newest.modified)) newest = { path, modified };
  }
  return newest?.path ?? null;
}
