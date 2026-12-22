import { readdirSync } from 'node:fs';
import { request } from 'node:http';
import { PassThrough } from 'node:stream';
import { readContainerDetails } from '../details.js';
import { UserError } from '../errors.js';
import { readLines } from '../logs/lines.js';

/** Both engines answer the same HTTP API on a named pipe. Only turning the engine itself on and off differs. */
export const ENGINES = {
  docker: { key: 'docker', name: 'Docker Desktop', group: 'Docker', exe: 'docker.exe', pipes: /^dockerDesktop(Linux|Windows)Engine$/, control: ['desktop'], help: 'Open Docker Desktop to see why.' },
  podman: { key: 'podman', name: 'Podman', group: 'Podman', exe: 'podman.exe', pipes: /^podman-/, control: ['machine'], help: 'Run "podman machine start" in a terminal to see why.' },
};
const LABEL = 'com.docker.compose.';
const STATES = {
  running: 'running', paused: 'running', restarting: 'starting', removing: 'stopping', stopping: 'stopping',
  created: 'stopped', configured: 'stopped', exited: 'stopped', stopped: 'stopped', dead: 'failed',
};
// Codes a program ends with when it is told to stop: Ctrl+C, killed, asked to end.
const TOLD_TO_STOP = [130, 137, 143];

function readStatus(c) {
  const state = STATES[c.State] ?? 'stopped';
  const text = c.Status ?? '';
  const exited = c.State === 'exited' || c.State === 'stopped' ? /^Exited \((\d+)\)\s*(.*)$/.exec(text) : null;
  if (exited) {
    const [code, when] = [Number(exited[1]), exited[2]];
    if (code === 0) return { state, detail: `Finished ${when}`.trim(), exitCode: 0 };
    if (TOLD_TO_STOP.includes(code)) return { state, detail: `Stopped ${when}`.trim(), exitCode: code };
    return { state: 'failed', detail: `Ended with error code ${code}${when && `, ${when}`}`, exitCode: code };
  }
  const health = c.Health?.Status || /\((?:health: )?(healthy|unhealthy|starting)\)/.exec(text)?.[1];
  return { state, detail: text, health: health && health !== 'none' ? health : null };
}

function readContainer(c, engine) {
  const name = (c.Names?.[0] ?? c.Id.slice(0, 12)).replace(/^\//, '');
  const labels = c.Labels ?? {};
  const ports = new Map((c.Ports ?? []).filter((p) => p.PublicPort && p.Type === 'tcp').map((p) => [p.PublicPort, p.PrivatePort]));
  const dependsOn = (labels[`${LABEL}depends_on`] ?? '').split(',').filter(Boolean).map((entry) => {
    const [service, condition] = entry.split(':');
    return { service, condition };
  });
  return {
    item: {
      id: `container:${engine.key}:${name}`, kind: 'container', name, group: engine.group, engine: engine.key,
      containerId: c.Id, image: c.Image, ports: [...ports].map(([host, inside]) => ({ host, inside })),
      project: labels[`${LABEL}project`] ?? null, service: labels[`${LABEL}service`] ?? null, dependsOn,
    },
    status: readStatus(c),
  };
}

/** The counters of one container. Docker counts cached files as memory, so those are taken off. */
function readUsage(s) {
  const networks = Object.values(s.networks ?? {});
  const sum = (key) => networks.reduce((total, n) => total + (n[key] ?? 0), 0);
  const memory = s.memory_stats ?? {};
  return {
    cpuNs: s.cpu_stats?.cpu_usage?.total_usage ?? 0,
    memory: Math.max(0, (memory.usage ?? 0) - (memory.stats?.inactive_file ?? 0)),
    rx: sum('rx_bytes'), tx: sum('tx_bytes'),
  };
}

/** Splits an engine log into output and errors. Containers with a terminal send plain text instead of frames. */
function splitLog(source, out, err) {
  let rest = Buffer.alloc(0);
  let plain = null;
  source.on('data', (chunk) => {
    rest = Buffer.concat([rest, chunk]);
    if (plain === null) {
      if (rest.length < 4 && rest[0] <= 2) return;
      plain = !(rest[0] <= 2 && rest[1] === 0 && rest[2] === 0 && rest[3] === 0);
    }
    if (plain) {
      out.write(rest);
      rest = Buffer.alloc(0);
      return;
    }
    while (rest.length >= 8) {
      const end = 8 + rest.readUInt32BE(4);
      if (rest.length < end) return;
      (rest[0] === 2 ? err : out).write(rest.subarray(8, end));
      rest = rest.subarray(end);
    }
  });
}

/** Controls one container engine and its containers. It never deletes anything. */
export function createEngineAdapter({ run, engine, answerMs = 2500 }) {
  let socketPath = null;
  let program = engine.exe;
  let found = [];
  let last = { state: 'stopped' };
  let installed = null;

  // Listing pipes does not open one. Running docker.exe instead would open Docker's settings
  // file, and Docker Desktop fails to start if that file is open at the wrong moment.
  function isOn() {
    const pipes = readdirSync('\\\\.\\pipe\\').filter((name) => engine.pipes.test(name)).sort();
    // Podman names the pipe after its machine, which people may call anything.
    const pipe = pipes.find((name) => name.endsWith('-default')) ?? pipes[0];
    socketPath = pipe ? `\\\\.\\pipe\\${pipe}` : null;
    return Boolean(pipe);
  }

  function call(method, path, timeoutMs) {
    return new Promise((resolve, reject) => {
      const req = request({ socketPath, method, path, headers: { Host: 'engine' }, agent: false }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          clearTimeout(timer);
          resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') });
        });
      });
      const timer = setTimeout(() => req.destroy(Object.assign(new Error('timed out'), { timedOut: true })), timeoutMs);
      req.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      req.end();
    });
  }

  async function check() {
    if (!isOn()) {
      found = [];
      installed ||= program !== engine.exe || (await run('where.exe', [engine.exe], { timeoutMs: answerMs })).code === 0;
      return installed ? { state: 'stopped' } : { state: 'unavailable', detail: 'Not installed' };
    }
    try {
      const { status, text } = await call('GET', '/containers/json?all=1', answerMs);
      if (status !== 200) throw new Error(`status ${status}`);
      found = JSON.parse(text).map((c) => readContainer(c, engine));
      return { state: 'running' };
    } catch (error) {
      if (error.timedOut) return { ...last, detail: `${engine.name} is not answering at the moment` };
      found = [];
      return { state: 'stopped', detail: 'Its engine is not ready' };
    }
  }

  async function controlContainer(item, action) {
    let answer;
    try {
      answer = await call('POST', `/containers/${item.containerId}/${action}`, 60000);
    } catch (error) {
      throw new UserError(error.timedOut ? `${item.name} did not ${action} within 60 seconds.` : `${engine.name} is not answering.`, 502);
    }
    if (answer.status < 400) return; // 304 means it already was
    let reason = `error ${answer.status}`;
    try { reason = JSON.parse(answer.text).message ?? reason; } catch { /* not JSON: keep the number */ }
    throw new UserError(`${engine.name}: ${reason}`, 502);
  }

  async function controlEngine(action, seconds) {
    const result = await run(program, [...engine.control, action], { timeoutMs: seconds * 1000 });
    if (result.code === 0) return;
    if (result.timedOut) throw new UserError(`${engine.name} did not ${action} within ${seconds} seconds. ${engine.help}`, 504);
    const reason = (result.stderr || result.stdout).split(/\r?\n/).find((l) => l.trim())?.replace(/^Error:\s*/, '');
    throw new UserError(`${engine.name}: ${reason ?? `failed with exit code ${result.code}`}`, 502);
  }

  return {
    async status(items) {
      program = items[0]?.exe ?? program;
      const now = await check();
      last = { state: now.state };
      return new Map(items.map((item) => [item.id, now]));
    },
    /** Containers seen by the last status call. */
    containers: () => found,
    /** The usage counters of every running container, by id. One that does not answer is left out. */
    async usage() {
      const result = new Map();
      await Promise.all(found.filter((c) => c.status.state === 'running').map(async ({ item }) => {
        try {
          const { status, text } = await call('GET', `/containers/${item.containerId}/stats?stream=false&one-shot=true`, answerMs);
          if (status === 200) result.set(item.id, readUsage(JSON.parse(text)));
        } catch { /* it just stopped, or is slow: the graph shows a gap */ }
      }));
      return result;
    },
    /** Connection, settings, storage and restarts of one container. */
    async details(item) {
      const answer = await call('GET', `/containers/${item.containerId}/json`, answerMs * 2).catch(() => null);
      if (answer?.status !== 200) throw new UserError(`${engine.name} did not answer about ${item.name}.`, 502);
      return readContainerDetails(JSON.parse(answer.text));
    },
    start: (item) => (item.kind === 'container' ? controlContainer(item, 'start') : controlEngine('start', 180)),
    stop: (item) => (item.kind === 'container' ? controlContainer(item, 'stop') : controlEngine('stop', 120)),
    /** Streams a container's log. With `since`, continues from that time. With `times`, passes on when each line was written. */
    follow(item, { onLine, onEnd, since, times = false, tail = 500 }) {
      const from = since ? `since=${(Date.parse(since) / 1000).toFixed(3)}` : `tail=${tail}`;
      const path = `/containers/${item.containerId}/logs?follow=1&stdout=1&stderr=1&${from}${times ? '&timestamps=1' : ''}`;
      let ended = false;
      const end = () => {
        if (!ended) onEnd();
        ended = true;
      };
      const pass = (stream) => (line) => {
        const space = times ? line.indexOf(' ') : -1;
        if (times) onLine(space < 0 ? '' : line.slice(space + 1), stream, space < 0 ? line : line.slice(0, space));
        else onLine(line, stream);
      };
      const req = request({ socketPath, path, headers: { Host: 'engine' }, agent: false }, (res) => {
        const [out, err] = [new PassThrough(), new PassThrough()];
        readLines(out, pass('out'));
        readLines(err, pass('err'));
        res.on('error', () => {});
        res.once('close', () => {
          let open = 2;
          for (const stream of [out, err]) stream.once('end', () => { if (--open === 0) end(); }).end();
        });
        if (res.statusCode === 200) splitLog(res, out, err);
        else res.resume();
      });
      req.once('error', end);
      req.end();
      return { stop: () => req.destroy() };
    },
  };
}
