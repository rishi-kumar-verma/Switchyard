import { UserError } from './errors.js';

/** Gathers containers of one compose project into a group with its own state. */
export function buildGroups(containers) {
  const groups = new Map();
  for (const container of containers) {
    const { project, engine, group } = container.item;
    if (!project) continue;
    const id = `group:${engine}:${project}`;
    if (!groups.has(id)) groups.set(id, { item: { id, kind: 'group', name: project, group, engine, members: [] }, containers: [] });
    groups.get(id).item.members.push(container.item.id);
    groups.get(id).containers.push(container);
  }
  return [...groups.values()].map(({ item, containers: members }) => ({ item, status: groupStatus(members) }));
}

function groupStatus(members) {
  const count = (state) => members.filter((m) => m.status.state === state).length;
  const running = count('running');
  let state = 'stopped';
  if (running) state = 'running';
  else if (count('starting')) state = 'starting';
  else if (count('failed')) state = 'failed';
  return {
    state, running,
    detail: `${running} of ${members.length} running`,
    // Setup containers finish by design, so they do not make a running group incomplete.
    complete: running > 0 && members.every((m) => m.status.state === 'running' || m.status.exitCode === 0),
  };
}

/** For each container, the ones in the list it depends on. Loops are cut, so nothing waits for itself. */
function dependencies(members) {
  const byService = new Map(members.map((m) => [m.item.service, m]));
  const result = new Map();
  const path = new Set();
  function visit(member) {
    if (result.has(member)) return;
    path.add(member);
    const needs = [];
    result.set(member, needs);
    for (const { service, condition } of member.item.dependsOn ?? []) {
      const other = byService.get(service);
      if (!other || path.has(other)) continue;
      visit(other);
      needs.push({ member: other, condition });
    }
    path.delete(member);
  }
  members.forEach(visit);
  return result;
}

/** Waits until a container that was just started is ready for the ones that need it. */
async function waitUntilReady({ item }, condition, { current, refresh, everyMs = 1000, waitMs = 90000 }) {
  if (condition !== 'service_healthy' && condition !== 'service_completed_successfully') return;
  const deadline = Date.now() + waitMs;
  for (;;) {
    const status = current().find((c) => c.item.id === item.id)?.status;
    if (!status) throw new Error('it is gone');
    const finished = status.exitCode !== undefined;
    if (finished && status.exitCode !== 0) throw new Error(`it ended with error code ${status.exitCode}`);
    if (condition === 'service_completed_successfully' ? finished : status.state === 'running' && (!status.health || status.health === 'healthy')) return;
    if (status.health === 'unhealthy') throw new Error('it is unhealthy');
    if (Date.now() > deadline) throw new Error('it was not ready in time');
    await new Promise((resolve) => setTimeout(resolve, everyMs));
    await refresh();
  }
}

/** Starts containers, each one after the ones it depends on. The rest go at the same time. */
export async function startGroup(members, context) {
  const needs = dependencies(members);
  const reasons = new Map(); // name -> why it failed
  const held = []; // names not started because of a failure
  const started = new Map();
  const ready = new Map();

  function begin(member) {
    if (!started.has(member)) started.set(member, (async () => {
      const waits = await Promise.all(needs.get(member).map(async (need) => await begin(need.member) && isReady(need)));
      if (!waits.every(Boolean)) {
        held.push(member.item.name);
        return false;
      }
      try {
        await context.start(member.item);
        return true;
      } catch (error) {
        reasons.set(member.item.name, error.message);
        return false;
      }
    })());
    return started.get(member);
  }

  function isReady({ member, condition }) {
    const key = `${member.item.id} ${condition}`;
    if (!ready.has(key)) {
      ready.set(key, waitUntilReady(member, condition, context).then(() => true, (error) => {
        reasons.set(member.item.name, error.message);
        return false;
      }));
    }
    return ready.get(key);
  }

  await Promise.all(members.map(begin));
  report(reasons, held);
}

/** Stops containers, each one after the ones that depend on it. */
export async function stopGroup(members, context) {
  const needs = dependencies(members);
  const reasons = new Map();
  const stopped = new Map();
  function end(member) {
    if (!stopped.has(member)) stopped.set(member, (async () => {
      await Promise.all(members.filter((other) => needs.get(other).some((n) => n.member === member)).map(end));
      await context.stop(member.item).catch((error) => reasons.set(member.item.name, error.message));
    })());
    return stopped.get(member);
  }
  await Promise.all(members.map(end));
  report(reasons, []);
}

function report(reasons, held) {
  if (!reasons.size) return;
  const lines = [...reasons].map(([name, reason]) => `${name}: ${reason}`);
  if (held.length) lines.push(`Not started because of this: ${held.join(', ')}`);
  throw new UserError(lines.join('\n'), 502);
}
