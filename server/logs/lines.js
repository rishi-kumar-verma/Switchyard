import { StringDecoder } from 'node:string_decoder';

/** Turns a stream of byte chunks into whole lines, including a last line with no line break. */
export function readLines(stream, onLine) {
  const decoder = new StringDecoder('utf8');
  let partial = '';
  stream.on('data', (chunk) => {
    const lines = (partial + decoder.write(chunk)).split(/\r?\n/);
    partial = lines.pop();
    lines.forEach((line) => onLine(line));
  });
  stream.on('end', () => {
    partial += decoder.end();
    if (partial) onLine(partial);
    partial = '';
  });
}
