import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { UserError } from './errors.js';
import { wait } from './processes.js';
import { suggestCommands } from './project-scripts.js';
import { checkRequest, hostAllowed } from './security.js';

const MAX_BODY = 16 * 1024;
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', svg: 'image/svg+xml' };
const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

function sendJson(res, status, value) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new UserError('The request is too large.', 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new UserError('The request is not valid JSON.');
  }
}

/** Starts a response of one JSON message per line. Returns the function that sends one. */
function openStream(res) {
  res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/x-ndjson; charset=utf-8' });
  return (message) => res.write(`${JSON.stringify(message)}\n`);
}

/** The web server: the page, the JSON API and the live streams. */
export function createPanelServer({ manager, config, token, publicDir, onShutdown, pollMs = 2000, usageMs = 3000, detector, permissions, ports, system, projects, updates, path, programs }) {
  // Only the files that are in the folder now can be asked for, by their exact name.
  const files = Object.fromEntries(readdirSync(publicDir).filter((name) => TYPES[name.split('.').at(-1)]).map((name) => [name === 'index.html' ? '/' : `/${name}`, [name, TYPES[name.split('.').at(-1)]]]));
  let watchers = 0;
  let timer = null;
  let usageTimer = null;
  const usageSenders = new Set();

  const snapshot = () => ({
    items: manager.list(), configError: config.error, looking: detector?.looking() ?? false,
    problems: detector?.problems() ?? [], notAllowed: permissions?.missing() ?? [],
  });

  async function pollLoop() {
    await manager.poll().catch(() => {});
    if (watchers > 0) timer = setTimeout(pollLoop, pollMs);
    else timer = null;
  }

  /** Usage is only read while a page is open. */
  async function usageLoop() {
    const sample = await manager.usage.sample().catch(() => null);
    if (sample) for (const send of usageSenders) send({ usage: [sample] });
    usageTimer = usageSenders.size ? setTimeout(usageLoop, usageMs) : null;
  }

  async function streamState(res) {
    let closed = false;
    res.once('close', () => { closed = true; });
    // Nothing is polled while no page is open, so what is known may be old. Check first.
    await manager.poll();
    if (closed) return;
    const send = openStream(res);
    const off = manager.onChange(() => send(snapshot()));
    send(snapshot());
    send({ usage: manager.usage.history() });
    usageSenders.add(send);
    usageTimer ??= setTimeout(usageLoop, 0);
    watchers++;
    timer ??= setTimeout(pollLoop, pollMs);
    res.once('close', () => {
      off();
      usageSenders.delete(send);
      watchers--;
    });
  }

  async function streamLog(res, id) {
    let send = null;
    const waiting = [];
    let closed = false;
    res.once('close', () => { closed = true; });
    const watch = await manager.watchLogs(id, (lines) => (send ? send({ lines }) : waiting.push(...lines)));
    if (closed) return watch.stop();
    res.once('close', watch.stop);
    send = openStream(res);
    send({ lines: watch.lines });
    if (waiting.length) send({ lines: waiting });
  }

  const actions = {
    start: (id) => manager.start(id),
    stop: (id) => manager.stop(id),
    restart: (id) => manager.restart(id),
    'force-stop': (id) => manager.forceStop(id),
  };

  /** The installed tools. Just after starting, the apps are still being looked for. */
  async function tools(again) {
    for (const until = Date.now() + 20000; detector.looking() && Date.now() < until;) await wait(200);
    return system.versions(detector.programs(), again);
  }

  /** [method, path pattern, handler(res, captured part, request)] */
  const routes = [
    ['GET', /^\/api\/state$/, async (res) => {
      await manager.poll();
      sendJson(res, 200, snapshot());
    }],
    ['GET', /^\/api\/events$/, streamState],
    ['GET', /^\/api\/items\/([^/]+)\/logs$/, streamLog],
    ['POST', /^\/api\/items\/([^/]+)\/(start|stop|restart|force-stop)$/, async (res, id, _req, action) => {
      await actions[action](id);
      sendJson(res, 200, { ok: true });
    }],
    ['PUT', /^\/api\/items\/([^/]+)\/include$/, async (res, id, req) => {
      config.setInclude(id, (await readBody(req))?.include === true, id.startsWith('group:') && manager.has(id));
      manager.notify();
      sendJson(res, 200, { ok: true });
    }],
    ['POST', /^\/api\/start-all$/, async (res) => sendJson(res, 200, await manager.startAll())],
    ['POST', /^\/api\/stop-all$/, async (res) => sendJson(res, 200, await manager.stopAll())],
    ['POST', /^\/api\/project-scripts$/, async (res, _id, req) => {
      sendJson(res, 200, { commands: suggestCommands((await readBody(req))?.folder) });
    }],
    ['POST', /^\/api\/projects$/, async (res, _id, req) => {
      const project = config.addProject(await readBody(req));
      manager.notify();
      sendJson(res, 201, project);
    }],
    ['PUT', /^\/api\/projects\/([^/]+)$/, async (res, id, req) => {
      config.updateProject(id, await readBody(req));
      manager.notify();
      sendJson(res, 200, { ok: true });
    }],
    ['DELETE', /^\/api\/projects\/([^/]+)$/, async (res, id) => {
      await manager.poll();
      if (manager.stateOf(id) === 'running') throw new UserError('Stop the project before removing it.', 409);
      config.removeProject(id);
      manager.forget(id);
      sendJson(res, 200, { ok: true });
    }],
    ['GET', /^\/api\/items\/([^/]+)\/details$/, async (res, id) => sendJson(res, 200, await manager.details(id))],

    ['GET', /^\/api\/tools$/, async (res) => sendJson(res, 200, { ...detector.available(), hidden: config.hidden() })],
    ['POST', /^\/api\/tools$/, async (res, _id, req) => {
      const { id } = config.addTool(await readBody(req));
      await manager.poll();
      await permissions.check();
      sendJson(res, 201, { id });
    }],
    ['POST', /^\/api\/tools\/find$/, async (res) => {
      await (await detector.refresh()).rest;
      await manager.poll();
      sendJson(res, 200, { count: detector.items().length });
    }],
    ['POST', /^\/api\/tools\/([^/]+)\/(hide|show)$/, async (res, id, _req, action) => {
      config[action](id);
      await manager.poll();
      sendJson(res, 200, { ok: true });
    }],
    ['POST', /^\/api\/permissions$/, async (res) => {
      await permissions.setUp();
      sendJson(res, 200, { ok: true });
    }],

    ['GET', /^\/api\/ports$/, async (res) => sendJson(res, 200, { ports: await ports.list(manager.list()) })],
    ['POST', /^\/api\/ports\/(\d+)\/stop$/, async (res, port, req) => {
      const { pid, started } = await readBody(req) ?? {};
      await ports.stop({ port: Number(port), pid, started }, manager.list());
      sendJson(res, 200, { ok: true });
    }],

    ['GET', /^\/api\/system$/, async (res) => sendJson(res, 200, await system.now())],
    ['GET', /^\/api\/versions$/, async (res) => sendJson(res, 200, { versions: await path.choices(await tools()) })],
    ['POST', /^\/api\/versions$/, async (res) => {
      await path.refresh();
      sendJson(res, 200, { versions: await path.choices(await tools(true)) });
    }],

    ['GET', /^\/api\/updates$/, async (res) => sendJson(res, 200, await updates.check(await tools()))],
    ['POST', /^\/api\/updates$/, async (res) => sendJson(res, 200, await updates.check(await tools(), true))],
    ['GET', /^\/api\/updates\/jobs$/, async (res) => sendJson(res, 200, { jobs: updates.jobs() })],
    ['POST', /^\/api\/updates\/start$/, async (res, _id, req) => {
      updates.start((await readBody(req))?.names); // takes minutes, so the page asks how it goes
      sendJson(res, 202, { jobs: updates.jobs() });
    }],

    ['GET', /^\/api\/path$/, async (res) => sendJson(res, 200, await path.list())],
    ['POST', /^\/api\/path\/(use|add|remove|undo)$/, async (res, action, req) => {
      const { name, file, folder } = await readBody(req) ?? {};
      if (action === 'use') await path.use((await tools()).find((t) => t.name === name), file);
      else await path[action](folder);
      sendJson(res, 200, { ok: true });
    }],

    ['POST', /^\/api\/programs\/(look|close|end)$/, async (res, action, req) => {
      const body = await readBody(req) ?? {};
      sendJson(res, 200, await programs[action](action === 'end' ? body : body.name) ?? { ok: true });
    }],
    ['POST', /^\/api\/wsl\/stop$/, async (res) => {
      // Podman and Docker run inside WSL. Stopping them first lets their containers finish properly.
      await manager.poll();
      for (const { id } of manager.list().filter((i) => ['docker', 'podman'].includes(i.kind) && i.state === 'running')) await manager.stop(id);
      await programs.stopWsl();
      await manager.poll();
      sendJson(res, 200, { ok: true });
    }],

    ['GET', /^\/api\/found-projects$/, async (res) => sendJson(res, 200, { ...await projects.found(), editors: projects.editors() })],
    ['PUT', /^\/api\/projects-folder$/, async (res, _id, req) => {
      projects.setFolder((await readBody(req))?.folder);
      sendJson(res, 200, { ok: true });
    }],
    ['GET', /^\/api\/projects\/([^/]+)\/git$/, async (res, id) => {
      const item = config.items().find((i) => i.id === id && i.kind === 'project');
      if (!item) throw new UserError('Project not found.', 404);
      sendJson(res, 200, { git: await projects.git(item.folder), editors: projects.editors() });
    }],
    ['POST', /^\/api\/open-folder$/, async (res, _id, req) => {
      const { folder, target } = await readBody(req) ?? {};
      await projects.open(folder, target);
      sendJson(res, 200, { ok: true });
    }],

    ['POST', /^\/api\/shutdown$/, async (res) => {
      res.once('finish', onShutdown);
      sendJson(res, 200, { ok: true });
    }],
  ];

  function sendFile(res, path) {
    const [name, type] = files[path];
    let content = readFileSync(join(publicDir, name));
    if (path === '/') content = content.toString('utf8').replace('__PANEL_TOKEN__', token);
    res.writeHead(200, { ...HEADERS, 'Content-Type': type });
    res.end(content);
  }

  async function handle(req, res) {
    const { port } = server.address();
    if (!hostAllowed(req.headers, port)) throw new UserError('Refused: unexpected host.', 403);

    const path = req.url.split('?')[0];
    if (req.method === 'GET' && path === '/api/ping') return sendJson(res, 200, { app: 'switchyard' });
    if (req.method === 'GET' && Object.hasOwn(files, path)) return sendFile(res, path);

    const refusal = checkRequest({ method: req.method, headers: req.headers, token, port });
    if (refusal) throw new UserError(refusal.error, refusal.status);

    for (const [method, pattern, handler] of routes) {
      const match = method === req.method && pattern.exec(path);
      if (match) return handler(res, match[1] && decodeURIComponent(match[1]), req, match[2]);
    }
    throw new UserError('Not found.', 404);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent) return res.destroy();
      const known = error instanceof UserError;
      if (!known) console.error(error);
      sendJson(res, known ? error.status : 500, { error: known ? error.message : 'Something went wrong inside the panel. See its window for details.' });
    });
  });
  server.on('close', () => {
    clearTimeout(timer);
    clearTimeout(usageTimer);
  });
  return server;
}
