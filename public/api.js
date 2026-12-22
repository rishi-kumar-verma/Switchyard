const token = document.querySelector('meta[name="panel-token"]').content;

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(method, path, { body, signal } = {}) {
  const response = await fetch(path, {
    method, signal,
    headers: { 'X-Panel-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
  });
  if (response.ok) return response;
  // The panel was restarted, so this page holds an old token. Reloading gets the new one.
  if (response.status === 401) location.reload();
  const { error } = await response.json().catch(() => ({}));
  throw new ApiError(response.status, error ?? 'The panel did not accept the request.');
}

export const api = async (method, path, body) => (await request(method, path, { body })).json();
export const itemPath = (id, rest) => `/api/items/${encodeURIComponent(id)}/${rest}`;

/** Reads a stream of one JSON message per line until it ends. */
export async function readStream(path, onMessage, signal) {
  const response = await request('GET', path, { signal });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let partial = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      const lines = (partial + value).split('\n');
      partial = lines.pop();
      for (const line of lines) if (line) onMessage(JSON.parse(line));
    }
  } finally {
    // An open connection left behind counts towards the browser's limit of six.
    await reader.cancel().catch(() => {});
  }
}
