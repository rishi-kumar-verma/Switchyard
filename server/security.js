import { timingSafeEqual } from 'node:crypto';

const NAMES = ['localhost', '127.0.0.1'];

function sameToken(given, expected) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Stops other sites reaching the panel through a name that resolves to this PC. */
export function hostAllowed(headers, port) {
  return NAMES.some((name) => headers.host === `${name}:${port}`);
}

/** Decides whether an API request may run. Returns null, or the refusal to send. */
export function checkRequest({ method, headers, token, port }) {
  if (!hostAllowed(headers, port)) return { status: 403, error: 'Refused: unexpected host.' };
  if (!sameToken(headers['x-panel-token'], token)) {
    return { status: 401, error: 'This page is out of date. Reload it to reconnect.' };
  }
  const changes = method !== 'GET' && method !== 'HEAD';
  if (changes && !NAMES.some((name) => headers.origin === `http://${name}:${port}`)) {
    return { status: 403, error: 'Refused: the request came from another site.' };
  }
  return null;
}
