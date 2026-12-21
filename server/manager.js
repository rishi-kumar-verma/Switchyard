import { UserError } from './errors.js';
import { LogBuffer } from './logs/buffer.js';
import { Tail, newestMatching } from './logs/tail.js';

const START_ORDER = ['service', 'docker', 'project', 'app'];
const DOING = { start: 'starting', stop: 'stopping' };
const RECENT_LINES = 500;

/** Holds the state of every tool, runs actions in a safe order, and hands out logs. */
export function createManager({ config, adapters, tailIntervalMs = 500 }) {
  const polled = new Map(); // id -> status reported by the adapter
  const operations = new Map(); // id -> { action, promise } while an action runs
  const errors = new Map(); // id -> { action, message } of the last failed action
  const closing = new Set(); // apps asked to close that are still open
  const logs = new Map(); // id -> { buffer, viewers, follower }
  const listeners = new Set();
  let polling = null;
  let nextPoll = null;
  let lastSent = '';

  // ---- Tools and their state

  const containers = () => adapters.docker?.containers?.() ?? [];
  const allItems = () => [...config.items(), ...containers().map((c) => c.item)];
  const adapterFor = (item) => adapters[item.kind === 'container' ? 'docker' : item.kind];
  const stateOf = (id) => polled.get(id)?.state;

  function find(id) {
    const item = allItems().find((i) => i.id === id);
    if (!item) throw new UserError('Tool not found.', 404);
    return item;
  }

  function view(item) {
    const { id, kind, name, group, port = null, include, folder, command, image } = item;
    const status = polled.get(id) ?? { state: 'stopped' };
    let { state, detail } = status;
    const error = errors.get(id);
    if (operations.has(id)) {
      state = DOING[operations.get(id).action];
      detail = undefined;
    } else if (closing.has(id) && state === 'running') {
      detail = 'Waiting for the app to close. It may be asking you to save your work.';
    } else if (error?.action === 'start' && state === 'stopped') {
      state = 'failed';
      detail = error.message;
    } else if (error?.action === 'stop' && state === 'running') {
      detail = error.message;
    }
    const canForceStop = kind === 'app' && closing.has(id) && state === 'running';
    return { id, kind, name, group, port, include, folder, command, image, state, detail, canForceStop };
  }

  const list = () => allItems().map(view);

  function notify() {
    const now = JSON.stringify(list());
    if (now === lastSent) return;
    lastSent = now;
    for (const fn of listeners) fn();
  }

  // ---- Polling

  function noteOutsideChange(item, before, after) {
    if (!before || before === after || operations.has(item.id)) return;
    if (after === 'running') log(item.id, 'Started outside the panel');
    if (after === 'failed') log(item.id, polled.get(item.id).detail ?? 'Failed');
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
    for (const { item, status } of containers()) polled.set(item.id, status);

    for (const item of allItems()) {
      const state = stateOf(item.id);
      noteOutsideChange(item, before.get(item.id), state);
      if (state !== 'running') closing.delete(item.id);
      if (state === 'running' && errors.get(item.id)?.action === 'start') errors.delete(item.id);
      if (state === 'stopped' && errors.get(item.id)?.action === 'stop') errors.delete(item.id);
      resumeContainerLog(item);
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
          closing.add(item.id);
          log(item.id, 'Asked to close, but still open');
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
    for (const kind of kinds) {
      const items = config.items().filter((i) => i.kind === kind && i.include && stateOf(i.id) !== goal);
      await Promise.all(items.map(async (item) => {
        try {
          const result = await action(item);
          if (result?.stillOpen) throw new UserError('Still open. It may be asking you to save your work.');
          done.push(item.name);
        } catch (error) {
          failed.push({ id: item.id, name: item.name, error: error.message });
        }
      }));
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
    const handle = adapters.docker.follow(item, {
      since,
      onLine: (text, stream) => entry.buffer.push(text, stream),
      onEnd: () => { follower.ended = new Date().toISOString(); },
    });
    entry.follower = follower;
  }

  /** `docker logs` ends when its container stops. Picks up again once it is running. */
  function resumeContainerLog(item) {
    const entry = logs.get(item.id);
    if (item.kind !== 'container' || !entry?.viewers || !entry.follower?.ended) return;
    if (stateOf(item.id) === 'running') followContainer(item, entry, entry.follower.ended);
  }

  async function beginFollowing(item, entry) {
    if (item.kind === 'container') {
      entry.buffer.clear();
      followContainer(item, entry);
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

  return {
    list,
    poll,
    log,
    watchLogs,
    stateOf,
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
