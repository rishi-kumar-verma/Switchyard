import { UserError } from './errors.js';
import { isAlive, wait } from './processes.js';

const LOOPBACK = /^(127\.|\[::1\])/;
// These listen for a container or for Linux. Ending them would break the engine, not free one port.
const RELAYS = /^(wslrelay|wslhost|wslservice|gvproxy|win-sshproxy|vpnkit|vmmem|podman|docker|com\.docker\b)/i;

/** Listening TCP ports from `netstat -ano`. One entry per port and program. */
export function parseListening(stdout) {
  const found = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    // Listening sockets have port 0 as the far end. The state word is translated by Windows.
    const match = /^\s*TCP\s+(\S+):(\d+)\s+\S+:0\s+\S+\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    const [port, pid] = [Number(match[2]), Number(match[3])];
    const key = `${port} ${pid}`;
    const entry = found.get(key) ?? { port, pid, open: false };
    if (!LOOPBACK.test(match[1])) entry.open = true; // other computers may reach it
    found.set(key, entry);
  }
  return [...found.values()].sort((a, b) => a.port - b.port);
}

/** Lists which program holds each port, and ends one on request. */
export function createPorts({ run, details, env = process.env, self = process.pid }) {
  const windows = (env.SystemRoot ?? 'C:\\Windows').toLowerCase();

  async function list(tools = []) {
    const { stdout } = await run('netstat.exe', ['-ano']);
    const listening = parseListening(stdout);
    const programs = await details([...new Set(listening.map((l) => l.pid))]) ?? new Map();
    return listening.map((l) => {
      const program = programs.get(l.pid);
      const path = program?.path ?? null;
      const system = l.pid <= 4 || !program || path?.toLowerCase().startsWith(`${windows}\\`) || (!path && program.session === 0);
      const tool = tools.find((t) => t.state === 'running' && (t.port === l.port || t.openPort === l.port || t.ports?.some((p) => p.host === l.port)));
      let keep = null; // why it cannot be stopped here
      if (l.pid === self) keep = 'This panel';
      else if (tool) keep = `Stop ${tool.name} instead`;
      else if (system) keep = 'Part of Windows';
      else if (RELAYS.test(program.name)) keep = 'Belongs to containers or WSL';
      else if (program.session === 0) keep = 'A Windows service';
      else if (!program.started) keep = 'Runs as administrator';
      return { ...l, program: l.pid === self ? 'Switchyard' : program?.name ?? 'Windows', path, started: program?.started ?? null, system: system && !tool, tool: tool ? { id: tool.id, name: tool.name } : null, keep };
    });
  }

  return {
    list,
    /** Ends the program on a port. `pid` and `started` say which one the user saw, because Windows reuses ids. */
    async stop({ port, pid, started }, tools) {
      const entry = (await list(tools)).find((l) => l.port === port && l.pid === pid);
      if (!entry) throw new UserError(`Port ${port} is no longer held by that program.`, 409);
      if (entry.keep) throw new UserError(`${entry.program} cannot be stopped from here. ${entry.keep}.`, 409);
      if (entry.started !== started) throw new UserError('Another program has taken that port since. Look again first.', 409);
      await run('taskkill.exe', ['/PID', String(pid), '/T', '/F']);
      for (let tries = 0; isAlive(pid); tries++) {
        if (tries === 30) throw new UserError(`${entry.program} could not be stopped.`, 502);
        await wait(100);
      }
    },
  };
}
