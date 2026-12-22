const NAMES = { e: 'error', f: 'error', c: 'error', w: 'warn', i: '', d: '', t: '', n: '' };
const fromName = (name) => (/^(err|fatal|crit|panic|alert|emerg)/i.test(name) ? 'error' : /^warn/i.test(name) ? 'warn' : '');
const fromNumber = (number) => (number >= 50 ? 'error' : number >= 40 ? 'warn' : '');

/** How serious a log line is: 'error', 'warn' or ''. */
export function levelOf(text) {
  // Structured logs say so themselves, and their other words may mislead ("errors":0).
  const field = /"(?:level|severity|lvl)"\s*:\s*(?:"([a-z]+)"|(\d+))|\b(?:level|lvl)=(?:"?)([a-z]+)/i.exec(text);
  if (field) return field[2] ? fromNumber(Number(field[2])) : fromName(field[1] ?? field[3]);
  const mongo = /"s"\s*:\s*"([FEWID])\d?"/.exec(text);
  if (mongo) return NAMES[mongo[1].toLowerCase()];
  if (/\b(?:no|0|without) errors?\b/i.test(text)) return '';
  if (/\b(?:error|fatal|panic|critical|exception|traceback)\b|(?:Error|Exception):|\bERR!?(?=\s|$|\])|✗/i.test(text)) return 'error';
  if (/\bwarn(?:ing)?\b/i.test(text)) return 'warn';
  return '';
}

/** Lines that belong to the error above them, such as a stack trace. */
export const continues = (text) => /^(?:[\w.-]+ \| )?\s+(?:at |File "|\.\.\. \d+ more|Caused by)/.test(text);
