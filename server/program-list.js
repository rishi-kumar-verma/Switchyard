import { spawn } from 'node:child_process';

// Answers each input line with the names of all running programs, on one line.
const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
while ($null -ne [Console]::In.ReadLine()) {
  $names = [Diagnostics.Process]::GetProcesses() | ForEach-Object { $_.ProcessName } | Sort-Object -Unique
  [Console]::Out.WriteLine($names -join '|')
}`;

/**
 * Lists running programs through one helper that stays open. Asking it takes about
 * 20 ms, against more than a second for tasklist.exe. It ends by itself when the
 * panel does, because its input closes.
 */
export function createProgramList({ script = SCRIPT, timeoutMs = 5000 } = {}) {
  let helper = null;
  let queue = Promise.resolve();

  function open() {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    });
    const opened = { child, text: '', answer: null };
    const end = () => {
      if (helper === opened) helper = null;
      opened.answer?.(null);
    };
    child.once('error', end);
    child.once('exit', end);
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      opened.text += chunk;
      const newline = opened.text.indexOf('\n');
      if (newline < 0) return;
      const line = opened.text.slice(0, newline).trim();
      opened.text = opened.text.slice(newline + 1);
      opened.answer?.(new Set(line.toLowerCase().split('|')));
    });
    return opened;
  }

  async function ask() {
    helper ??= open();
    const asked = helper;
    let timer;
    const names = await new Promise((resolve) => {
      asked.answer = resolve;
      timer = setTimeout(() => {
        asked.child.kill();
        resolve(null);
      }, timeoutMs);
      asked.child.stdin.write('\n');
    });
    clearTimeout(timer);
    asked.answer = null;
    return names;
  }

  return {
    /** Lower-case names without ".exe", or null if Windows did not answer. */
    names() {
      const result = queue.then(ask);
      queue = result.catch(() => {});
      return result;
    },
    pid: () => helper?.child.pid,
    close() {
      helper?.child.kill();
      helper = null;
    },
  };
}
