// Behaves like `npm run dev`: launches a child process, listens on a port, keeps running.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
createServer((_, res) => res.end('ok')).listen(Number(process.argv[2] ?? 0), '127.0.0.1', function () {
  console.log(`child ${child.pid}`);
  console.error('a warning');
  console.log(`\u001b[32mlistening\u001b[0m ${this.address().port}`);
});
