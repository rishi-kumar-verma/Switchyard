import { formatBytes } from './usage.js';

const UNITS = [['year', 31536e6], ['month', 2592e6], ['day', 864e5], ['hour', 36e5], ['minute', 6e4]];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function ago(time, now = Date.now()) {
  const unit = UNITS.find(([, ms]) => now - time >= ms);
  return unit ? `${plural(Math.floor((now - time) / unit[1]), unit[0])} ago` : 'just now';
}
export function duration(seconds) {
  const [days, hours, minutes] = [Math.floor(seconds / 86400), Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60];
  if (days) return `${plural(days, 'day')} ${plural(hours, 'hour')}`;
  return hours ? `${plural(hours, 'hour')} ${plural(minutes, 'minute')}` : plural(minutes, 'minute');
}
/** One line about a repository: what is not committed, and what is not pushed or pulled. */
export function gitText({ changes, ahead, behind }) {
  return [changes ? plural(changes, 'uncommitted change') : 'No changes', ahead && `${ahead} to push`, behind && `${behind} to pull`].filter(Boolean).join(', ');
}
export { formatBytes, plural };
