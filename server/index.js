import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { get } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppAdapter } from './adapters/app.js';
import { createEngineAdapter, ENGINES } from './adapters/engine.js';
import { createProjectAdapter } from './adapters/project.js';
import { createServiceAdapter } from './adapters/service.js';
import { createConfig } from './config.js';
import { createDetector } from './detect.js';
import { createPanelServer } from './http.js';
import { createManager } from './manager.js';
import { createPath } from './path.js';
import { createPermissions } from './permissions.js';
import { createPorts } from './ports.js';
import { createProgramList } from './program-list.js';
import { createPrograms } from './programs.js';
import { createProjects } from './projects.js';
import { run } from './run.js';
import { createSystemInfo } from './system.js';
import { createUpdates } from './updates.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.env.SWITCHYARD_PORT ?? 4600);
const dataDir = process.env.SWITCHYARD_DATA ?? join(root, 'data');
const url = `http://localhost:${port}`;

function openBrowser() {
  if (!process.argv.includes('--open')) return;
  spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref();
}

/** Asks whatever holds the port whether it is this panel. */
function panelAlreadyRunning() {
  return new Promise((resolve) => {
    const request = get({ host: '127.0.0.1', port, path: '/api/ping', headers: { host: `localhost:${port}` }, timeout: 2000 }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('close', () => resolve(text === '{"app":"switchyard"}'));
      setTimeout(() => res.destroy(), 2000).unref();
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

const detector = createDetector({ run });
const config = createConfig({ tools: detector.items, userPath: join(dataDir, 'config.json') });
const project = createProjectAdapter({
  run, dataDir,
  onLog: (id, text, stream) => manager.log(id, text, stream),
  onExit: () => manager.poll().catch(() => {}),
});
const programList = createProgramList();
const manager = createManager({
  config,
  adapters: {
    service: createServiceAdapter({ run }), project,
    docker: createEngineAdapter({ run, engine: ENGINES.docker }), podman: createEngineAdapter({ run, engine: ENGINES.podman }),
    app: createAppAdapter({ run, programs: programList.names, hasWindow: programList.hasWindow }),
  },
});

const permissions = createPermissions({
  run, root, account: detector.account, onChange: () => manager.notify(true),
  services: () => config.items().filter((i) => i.kind === 'service'),
});

let closing = false;
async function shutDown() {
  if (closing) return;
  closing = true;
  console.log('Stopping your projects and closing the panel...');
  await manager.shutdown();
  programList.close();
  process.exit(0);
}

const system = createSystemInfo({ run, programs: programList });
const server = createPanelServer({
  manager, config, token: randomBytes(32).toString('base64url'), publicDir: join(root, 'public'), onShutdown: shutDown, detector, permissions,
  ports: createPorts({ run, details: programList.details }), system,
  updates: createUpdates({ run, logFile: join(dataDir, 'logs', 'update.log') }), programs: createPrograms({ run, helper: programList }),
  path: createPath({ run, undoFile: join(dataDir, 'path-undo.json'), onChange: (path) => { process.env.PATH = path; }, versionAt: system.versionAt }),
  projects: createProjects({ run, config, editors: () => detector.items().filter((i) => i.editor) }),
});

server.once('error', async (error) => {
  if (error.code === 'EADDRINUSE' && await panelAlreadyRunning()) {
    console.log(`The panel is already running at ${url}`);
    openBrowser();
    process.exit(0);
  }
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${port} is used by another program, so the panel cannot start.`
    : `The panel could not start: ${error.message}`);
  process.exit(1);
});

server.listen(port, '127.0.0.1', async () => {
  await project.recover();
  console.log(`Switchyard is running at ${url}`);
  console.log('Keep this window open. Closing it also stops the projects started from the panel.');
  if (config.error) console.error(config.error);
  const { rest } = await detector.refresh();
  manager.poll().catch(() => {});
  openBrowser();
  permissions.check().catch(() => {});
  await rest; // unusual folders, found through the Start menu
  await manager.poll().catch(() => {});
  manager.notify(true);
});

// SIGHUP is what Windows sends when this console window is closed.
for (const signal of ['SIGINT', 'SIGBREAK', 'SIGHUP', 'SIGTERM']) process.on(signal, shutDown);
