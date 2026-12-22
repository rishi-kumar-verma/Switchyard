import { addressOf } from './details.js';
import { UserError } from './errors.js';
import { createUsage } from './usage.js';
import { buildGroups, startGroup, stopGroup } from './groups.js';
import { LogBuffer } from './logs/buffer.js';
import { Tail, newestMatching } from './logs/tail.js';

const ENGINES = ['docker', 'podman'];
const START_ORDER = ['service', ...ENGINES, 'group', 'project', 'app'];
const DOING = { start: 'starting', stop: 'stopping' };
const STILL_OPEN = 'Still open. It may be asking you to save your work.';
const IN_BACKGROUND = 'Its window closed, but it is still running in the background. Force stop ends it.';
const RECENT_LINES = 500;
const GROUP_TAIL = 40; // lines of history per container in a group's log

/** Holds the state of every tool, runs actions in a safe order, and hands out logs. */
export function createManager({ config, adapters, tailIntervalMs = 500, gatherMs = 600 }) {
  const polled = new Map(); // id -> status reported by the adapter
  const operations = new Map(); // id -> { action, promise } while an action runs
  const errors = new Map(); // id -> { action, message } of the last failed action
  const closing = new Map(); // apps asked to close that are still open -> why
  const logs = new Map(); // id -> { buffer, viewers, follower }
  const listeners = new Set();
  let polling = null;
  let nextPoll = null;
  let lastSent = '';

  // ---- Tools and their state

  // An engine that was hidden from the page takes its containers with it.
  const containers = () => ENGINES.filter((kind) => config.items().some((i) => i.kind === kind)).flatMap((kind) => adapters[kind]?.containers?.() ?? []);
  const groups = () => buildGroups(containers()).map(({ item, status }) => ({ item: { ...item, include: config.ticked(item.id) }, status }));
  const allItems = () => [...config.items(), ...groups().map((g) => g.item), ...containers().map((c) => c.item)];
  const adapterFor = (item) => (item.kind === 'group' ? groupControl : adapters[item.kind === 'container' ? item.engine : item.kind]);
  const stateOf = (id) => polled.get(id)?.state;

  function find(id) {
    const item = allItems().find((i) => i.id === id);
    if (!item) throw new UserError('Tool not found.', 404);
    return item;
  }

  function view(item) {
    const { id, kind, name, group, port = null, include, folder, command, image, engine, members, ports, project, added, editor } = item;
    const status = polled.get(id) ?? { state: 'stopped' };
    let { state, detail } = status;
    const { health, running, complete, openPort } = status;
    const error = errors.get(id);
    if (operations.has(id)) {
      state = DOING[operations.get(id).action];
      detail = undefined;
    } else if (closing.has(id) && state === 'running') {
      detail = closing.get(id);
    } else if (error?.action === 'start' && state === 'stopped') {
      state = 'failed';
      detail = error.message;
    } else if (error && (kind === 'group' || (error.action === 'stop' && state === 'running'))) {
      detail = error.message;
    }
    const canForceStop = kind === 'app' && closing.has(id) && state === 'running';
    return {
      id, kind, name, group, port, include, folder, command, image, engine, members, ports, project,
      added, editor, openPort,
      state, detail, health, running, complete, canForceStop, problem: Boolean(error) || closing.has(id) || undefined,
    };
  }

  const list = () => allItems().map(view);

  function notify(always = false) {
    const now = JSON.stringify(list());
    if (now === lastSent && !always) return;
    lastSent = now;
    for (const fn of listeners) fn();
  }

  // ---- Polling

  function noteOutsideChange(item, before, after) {
    if (!before || before === after || operations.has(item.id)) return;
    if (after === 'running') log(item.id, 'Started outside the panel');
    if (after === 'failed') log(item.id, polled.get(item.id).detail ?? 'Failed');
    if (item.kind === 'group') return; // its containers each say what happened
    if (after === 'stopped' && before === 'running') {
      if (item.kind === 'project') log(item.id, 'Finished');
      else log(item.id, closing.has(item.id) ? 'Closed' : 'Stopped outside the panel');
    }
  }

  async function pollOnce() {
    const items = config.items();
    const kinds = [...new Set(items.map((i) => i.kind))];
    const answers = await Promise.all(kinds.map(async (kind) => {
      const group = items.filter((i) => i.kind === kind);
      try {
        return await adapters[kind].status(group);
      } catch (error) {
        return new Map(group.map((i) => [i.id, { state: 'unavailable', detail: `Could not read the state: ${error.message}` }]));
      }
    }));
    const before = new Map([...polled].map(([id, status]) => [id, status.state]));
    polled.clear();
    for (const answer of answers) for (const [id, status] of answer) polled.set(id, status);
    for (const { item, status } of [...groups(), ...containers()]) polled.set(item.id, status);

    for (const item of allItems()) {
      const state = stateOf(item.id);
      noteOutsideChange(item, before.get(item.id), state);
      if (state !== 'running') closing.delete(item.id);
      const started = polled.get(item.id)?.complete ?? state === 'running'; // a group may have started only in part
      if (started && errors.get(item.id)?.action === 'start') errors.delete(item.id);
      if (state === 'stopped' && errors.get(item.id)?.action === 'stop') errors.delete(item.id);
      resumeLogs(item);
    }
    notify();
  }

  /** Refreshes every state. A call made during a refresh waits for a new one, so it never returns old news. */
  function poll() {
    if (polling) {
      nextPoll ??= polling.catch(() => {}).then(() => {
        nextPoll = null;
        return poll();
      });
      return nextPoll;
    }
    polling = pollOnce().finally(() => { polling = null; });
    return polling;
  }

  // ---- Actions

  /** Runs one action per tool at a time. The same request twice shares one run. */
  function perform(item, action, work) {
    const current = operations.get(item.id);
    if (current?.action === action) return current.promise;
    if (current) {
      return Promise.reject(new UserError(`${item.name} is still ${DOING[current.action]}. Try again in a moment.`, 409));
    }
    errors.delete(item.id);
    closing.delete(item.id);
    const promise = (async () => {
      log(item.id, action === 'start' ? 'Starting' : 'Stopping');
      try {
        const result = await work();
        if (result?.stillOpen) {
          closing.set(item.id, result.background ? IN_BACKGROUND : STILL_OPEN);
          log(item.id, result.background ? 'Closed its window, but still running in the background' : 'Asked to close, but still open');
        } else {
          log(item.id, action === 'start' ? 'Started' : 'Stopped');
        }
        return result;
      } catch (error) {
        errors.set(item.id, { action, message: error.message });
        log(item.id, error.message);
        throw error;
      } finally {
        await poll().catch(() => {});
        operations.delete(item.id);
        notify();
      }
    })();
    operations.set(item.id, { action, promise });
    notify();
    return promise;
  }

  const dependents = (id) => config.items().filter((i) => i.requires?.includes(id));

  // ---- Groups of containers

  const membersOf = (item) => containers().filter((c) => item.members.includes(c.item.id));
  const groupContext = { current: containers, refresh: () => poll(), start: (item) => startItem(item), stop: (item) => stopItem(item) };
  const groupControl = {
    async start(item, only = () => true) {
      await poll();
      await startGroup(membersOf(item).filter((c) => c.status.state !== 'running' && only(c)), groupContext);
    },
    async stop(item) {
      await poll();
      await stopGroup(membersOf(item).filter((c) => ['running', 'starting'].includes(c.status.state)), groupContext);
    },
  };

  /** Restarts what was running. Setup containers that already did their work stay as they are. */
  async function restartGroup(item) {
    await poll();
    const before = new Set(membersOf(item).filter((c) => c.status.state === 'running').map((c) => c.item.id));
    await stopItem(item);
    await perform(item, 'start', () => groupControl.start(item, (c) => before.has(c.item.id)));
  }

  function startItem(item) {
    return perform(item, 'start', async () => {
      if (item.requires?.length) {
        await poll();
        for (const id of item.requires) if (stateOf(id) !== 'running') await startItem(find(id));
      }
      await adapterFor(item).start(item);
    });
  }

  function stopItem(item) {
    return perform(item, 'stop', async () => {
      if (dependents(item.id).length) {
        await poll();
        for (const other of dependents(item.id)) if (stateOf(other.id) === 'running') await stopItem(other);
      }
      return adapterFor(item).stop(item);
    });
  }

  async function restart(id) {
    const item = find(id);
    if (item.kind === 'group') return restartGroup(item);
    await poll();
    const bringBack = dependents(id).filter((other) => stateOf(other.id) === 'running');
    const result = await stopItem(item);
    if (result?.stillOpen) throw new UserError(`${item.name} is still open, so it was not restarted.`, 409);
    await startItem(item);
    for (const other of bringBack) await startItem(other);
  }

  async function runAll(kinds, goal, action) {
    await poll();
    const done = [];
    const failed = [];
    const reached = (id) => (goal === 'running' && polled.get(id)?.complete !== undefined ? polled.get(id).complete : stateOf(id) === goal);
    for (const kind of kinds) {
      const items = allItems().filter((i) => i.kind === kind && i.include && !reached(i.id));
      await Promise.all(items.map(async (item) => {
        try {
          const result = await action(item);
          if (result?.stillOpen) throw new UserError(result.background ? IN_BACKGROUND : STILL_OPEN);
          done.push(item.name);
        } catch (error) {
          failed.push({ id: item.id, name: item.name, error: error.message });
        }
      }));
    }
    if (goal === 'running') {
      for (const id of config.tickedGroups()) {
        const [, engine, ...name] = id.split(':');
        const tool = config.items().find((i) => i.kind === engine);
        if (tool && stateOf(tool.id) !== 'running') failed.push({ id, name: name.join(':'), error: `${tool.name} is not running, so its containers were not started.` });
      }
    }
    return { done, failed };
  }

  // ---- Logs

  function logsOf(item) {
    if (!logs.has(item.id)) {
      const buffer = new LogBuffer();
      if (item.kind === 'project') for (const line of adapters.project.history(item.id)) buffer.push(line);
      logs.set(item.id, { buffer, viewers: 0, follower: null });
    }
    return logs.get(item.id);
  }

  function log(id, text, stream = 'panel') {
    const item = allItems().find((i) => i.id === id);
    if (item) logsOf(item).buffer.push(text, stream);
  }

  function followFile(item, buffer) {
    const { file, folder, pattern } = item.log;
    const resolvePath = file ? () => file : () => newestMatching(folder, new RegExp(pattern));
    return new Tail({ resolvePath, intervalMs: tailIntervalMs, onLines: (lines) => buffer.push(lines.join('\n')) });
  }

  function followContainer(item, entry, since) {
    const follower = { ended: null, stop: () => handle.stop() };
    const handle = adapters[item.engine].follow(item, {
      since,
      onLine: (text, stream) => entry.buffer.push(text, stream),
      onEnd: () => { follower.ended = new Date().toISOString(); },
    });
    entry.follower = follower;
  }

  /**
   * One log for all containers of a group, each line marked with its container.
   * Lines from the past arrive per container, so the first moments are sorted by time.
   */
  function followGroup(id, entry) {
    const feeds = new Map(); // container id -> { handle, ended }
    let waiting = [];
    const flush = () => {
      waiting.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
      const lines = waiting;
      waiting = null;
      for (const line of lines) entry.buffer.push(line.text, line.stream);
    };
    const timer = setTimeout(flush, gatherMs);
    const follower = {
      /** Follows containers that are new to the group or running again. */
      refresh() {
        const group = allItems().find((i) => i.id === id);
        for (const { item, status } of group ? membersOf(group) : []) {
          const known = feeds.get(item.id);
          if (known && !(known.ended && status.state === 'running')) continue;
          const feed = { ended: null };
          feeds.set(item.id, feed);
          const label = item.service ?? item.name;
          feed.handle = adapters[item.engine].follow(item, {
            since: known?.ended, times: true, tail: GROUP_TAIL,
            onLine: (text, stream, time) => {
              if (waiting) waiting.push({ time, stream, text: `${label} | ${text}` });
              else entry.buffer.push(`${label} | ${text}`, stream);
            },
            onEnd: () => { feed.ended = new Date().toISOString(); },
          });
        }
      },
      stop() {
        clearTimeout(timer);
        for (const { handle } of feeds.values()) handle.stop();
      },
    };
    entry.follower = follower;
    follower.refresh();
  }

  /** A container's log ends when it stops. Picks up again once it is running. */
  function resumeLogs(item) {
    const entry = logs.get(item.id);
    if (!entry?.viewers) return;
    if (item.kind === 'group') entry.follower?.refresh();
    if (item.kind === 'container' && entry.follower?.ended && stateOf(item.id) === 'running') followContainer(item, entry, entry.follower.ended);
  }

  async function beginFollowing(item, entry) {
    if (item.kind === 'container') {
      entry.buffer.clear();
      followContainer(item, entry);
    } else if (item.kind === 'group') {
      entry.buffer.clear();
      followGroup(item.id, entry);
    } else if (item.log) {
      entry.follower ??= followFile(item, entry.buffer);
      await entry.follower.start();
    }
  }

  /** Recent lines plus a live feed. The log is only read while someone is watching. */
  async function watchLogs(id, onLines) {
    const item = find(id);
    const entry = logsOf(item);
    if (++entry.viewers === 1) await beginFollowing(item, entry);
    const unsubscribe = entry.buffer.subscribe(onLines);
    let watching = true;
    return {
      lines: entry.buffer.recent(RECENT_LINES),
      stop() {
        if (!watching) return;
        watching = false;
        unsubscribe();
        if (--entry.viewers === 0) entry.follower?.stop();
      },
    };
  }

  const usage = createUsage({
    read: async () => new Map((await Promise.all(ENGINES.map((kind) => adapters[kind]?.usage?.() ?? new Map()))).flatMap((m) => [...m])),
  });

  return {
    list,
    usage,
    poll,
    log,
    watchLogs,
    stateOf,
    /** More about one tool than the list needs. */
    async details(id) {
      const item = find(id);
      if (item.kind === 'container') return adapters[item.engine].details(item);
      if (item.kind === 'service') return { addresses: item.port ? [addressOf(item.usualPort ?? item.port, item.port)] : [], service: item.service, logFile: item.log?.file ?? item.log?.folder ?? null };
      if (item.kind === 'app') return { addresses: [], program: item.exe };
      return { addresses: [] };
    },
    has: (id) => allItems().some((i) => i.id === id),
    start: async (id) => { await startItem(find(id)); },
    stop: async (id) => { await stopItem(find(id)); },
    restart,
    async forceStop(id) {
      const item = find(id);
      const { forceStop } = adapterFor(item);
      if (item.kind !== 'app' || !forceStop) throw new UserError('Force stop is not available for this tool.');
      await perform(item, 'stop', () => forceStop(item));
    },
    startAll: () => runAll(START_ORDER, 'running', startItem),
    stopAll: () => runAll([...START_ORDER].reverse(), 'stopped', stopItem),
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Drops everything remembered about a removed project. */
    forget(id) {
      logs.get(id)?.follower?.stop();
      logs.delete(id);
      errors.delete(id);
      polled.delete(id);
      adapters.project.forget(id);
      notify();
    },
    notify,
    async shutdown() {
      for (const { follower } of logs.values()) follower?.stop();
      await adapters.project?.shutdown();
    },
  };
}
