import { execFile } from 'node:child_process';

/**
 * Runs a program without a shell and always resolves.
 * @returns {Promise<{ code: number, stdout: string, stderr: string, missing?: boolean, timedOut?: boolean }>}
 */
export function run(file, args, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    const options = { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 };
    execFile(file, args, options, (error, stdout, stderr) => {
      if (!error) return resolve({ code: 0, stdout, stderr });
      const result = { code: typeof error.code === 'number' ? error.code : -1, stdout, stderr };
      if (error.code === 'ENOENT') result.missing = true;
      if (error.killed) result.timedOut = true;
      resolve(result);
    });
  });
}
