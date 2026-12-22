export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Works through a list a few at a time, so the computer stays usable. Keeps the order of the results. */
export async function inTurns(list, atOnce, work) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, list.length) }, async () => {
    while (next < list.length) {
      const index = next++;
      results[index] = await work(list[index]);
    }
  }));
  return results;
}

/** Replaces %NAME% with the environment value. Windows names ignore case. */
export function expandPath(path, env = process.env) {
  return path.replace(/%([^%]+)%/g, (whole, name) => {
    const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
    return key === undefined ? whole : env[key];
  });
}

/** The environment for launched programs. */
export function childEnv(env = process.env) {
  // Set when the panel is launched from an Electron app such as VS Code. It would
  // make VS Code, Postman and Compass start as plain Node instead of opening.
  const { ELECTRON_RUN_AS_NODE, ...rest } = env;
  return rest;
}

const csvRows = (stdout) => stdout.split(/\r?\n/).flatMap((line) => {
  const match = /^"([^"]+)","(\d+)"/.exec(line);
  return match ? [{ name: match[1], pid: Number(match[2]) }] : [];
});

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * When each process started, as text to compare. Windows reuses process ids, so an
 * id alone does not prove it is still the same program. Too slow for polling.
 */
export async function startTimes(run, pids) {
  const ids = pids.filter(Number.isInteger);
  if (!ids.length) return new Map();
  const script = `Get-Process -Id ${ids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $($_.StartTime.ToUniversalTime().Ticks)" }`;
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
  return new Map([...stdout.matchAll(/^(\d+) (\d+)\s*$/gm)].map((m) => [Number(m[1]), m[2]]));
}

/** The program listening on a TCP port, or null. */
export async function portOwner(run, port) {
  const { stdout } = await run('netstat.exe', ['-ano']);
  for (const line of stdout.split(/\r?\n/)) {
    // Listening sockets have port 0 as the far end. The state word is translated by Windows.
    const match = /^\s*TCP\s+\S+:(\d+)\s+\S+:0\s+\S+\s+(\d+)\s*$/.exec(line);
    if (!match || Number(match[1]) !== port) continue;
    const pid = Number(match[2]);
    const list = await run('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
    return { pid, name: csvRows(list.stdout)[0]?.name ?? 'an unknown program' };
  }
  return null;
}
