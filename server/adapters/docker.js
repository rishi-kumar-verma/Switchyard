import { spawn as nodeSpawn } from 'node:child_process';
import { UserError } from '../errors.js';
import { readLines } from '../logs/lines.js';

const CONTAINER_STATES = {
  running: 'running', paused: 'running', restarting: 'starting', removing: 'stopping',
  created: 'stopped', exited: 'stopped', dead: 'failed',
};

function toContainer(line) {
  const c = JSON.parse(line);
  const port = /:(\d+)->/.exec(c.Ports ?? '');
  return {
    item: {
      id: `container:${c.Names}`, kind: 'container', name: c.Names, group: 'Containers',
      containerId: c.ID, image: c.Image, port: port ? Number(port[1]) : null,
    },
    status: { state: CONTAINER_STATES[c.State] ?? 'stopped', detail: c.Status },
  };
}

/** Controls Docker Desktop and its containers through docker.exe. */
export function createDockerAdapter({ run, spawn = nodeSpawn }) {
  let found = [];
  let last = { state: 'stopped' };

  async function docker(args, timeoutMs) {
    const result = await run('docker.exe', args, { timeoutMs });
    if (result.code === 0) return;
    if (result.timedOut) throw new UserError(`Docker did not finish within ${timeoutMs / 1000} seconds.`, 504);
    const reason = result.stderr.split(/\r?\n/).find((l) => l.trim())?.replace(/^Error response from daemon:\s*/, '');
    throw new UserError(`Docker: ${reason ?? `failed with exit code ${result.code}`}`, 502);
  }

  return {
    async status(items) {
      // All tools are refreshed together, so a slow Docker may not hold up the others.
      const { code, stdout, missing, timedOut } = await run('docker.exe', ['ps', '--all', '--format', 'json'], { timeoutMs: 2500 });
      if (timedOut) return new Map(items.map((item) => [item.id, { ...last, detail: 'Docker is not answering at the moment' }]));
      found = code === 0 ? stdout.split(/\r?\n/).filter(Boolean).map(toContainer) : [];
      last = missing ? { state: 'unavailable', detail: 'Not installed' } : { state: code === 0 ? 'running' : 'stopped' };
      return new Map(items.map((item) => [item.id, last]));
    },
    /** Containers seen by the last status call. */
    containers: () => found,
    start: (item) => (item.kind === 'container'
      ? docker(['start', item.containerId], 60000) : docker(['desktop', 'start'], 180000)),
    stop: (item) => (item.kind === 'container'
      ? docker(['stop', item.containerId], 60000) : docker(['desktop', 'stop'], 120000)),
    /** Streams a container's log. With `since`, continues from that time. */
    follow(item, { onLine, onEnd, since }) {
      const from = since ? ['--since', since] : ['--tail', '500'];
      const child = spawn('docker.exe', ['logs', '--follow', ...from, item.containerId], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      readLines(child.stdout, (line) => onLine(line, 'out'));
      readLines(child.stderr, (line) => onLine(line, 'err'));
      child.once('error', () => onEnd());
      child.once('close', () => onEnd());
      return { stop: () => child.kill() };
    },
  };
}
