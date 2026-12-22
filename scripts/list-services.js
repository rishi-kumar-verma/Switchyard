// Prints the services the panel controls on this PC, one per line. Used by the permission setup.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConfig } from '../server/config.js';
import { createDetector } from '../server/detect.js';
import { run } from '../server/run.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const found = await createDetector({ run }).services();
const config = createConfig({ tools: () => found, userPath: join(process.env.SWITCHYARD_DATA ?? join(root, 'data'), 'config.json') });
for (const service of new Set(config.items().filter((i) => i.kind === 'service').map((i) => i.service))) console.log(service);
