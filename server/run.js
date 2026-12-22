import { execFile } from 'node:child_process';

/**
 * Runs a program without a shell and always resolves.
 * @returns {Promise<{ code: number, stdout: string, stderr: string, missing?: boolean, timedOut?: boolean }>}
 */
export function run(file, args, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    let timedOut = false;
    const child = execFile(file, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      clearTimeout(timer);
      if (!error) return resolve({ code: 0, stdout, stderr });
      const result = { code: typeof error.code === 'number' ? error.code : -1, stdout, stderr };
      if (error.code === 'ENOENT') result.missing = true;
      if (timedOut) result.timedOut = true;
      resolve(result);
    });
    // Ending only the program itself would leave what it launched running, such as "docker desktop start".
    const timer = setTimeout(() => {
      timedOut = true;
      execFile('taskkill.exe', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, () => child.kill());
    }, timeoutMs);
  });
}
