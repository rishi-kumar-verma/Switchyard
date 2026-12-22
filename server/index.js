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
import { createPanelServer } from './http.js';
import { createManager } from './manager.js';
import { createProgramList } from './program-list.js';
import { run } from './run.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.env.DEVPANEL_PORT ?? 4600);
const dataDir = process.env.DEVPANEL_DATA ?? join(root, 'data');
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
      res.on('close', () => resolve(text === '{"app":"devpanel"}'));
      setTimeout(() => res.destroy(), 2000).unref();
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

const config = createConfig({ defaultsPath: join(root, 'config.default.json'), userPath: join(dataDir, 'config.json') });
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
    app: createAppAdapter({ run, programs: programList.names }),
  },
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

const server = createPanelServer({
  manager, config, token: randomBytes(32).toString('base64url'), publicDir: join(root, 'public'), onShutdown: shutDown,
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
  console.log(`Dev panel is running at ${url}`);
  console.log('Keep this window open. Closing it also stops the projects started from the panel.');
  if (config.error) console.error(config.error);
  openBrowser();
});

// SIGHUP is what Windows sends when this console window is closed.
for (const signal of ['SIGINT', 'SIGBREAK', 'SIGHUP', 'SIGTERM']) process.on(signal, shutDown);
