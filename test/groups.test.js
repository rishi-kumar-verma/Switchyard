import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGroups, startGroup, stopGroup } from '../server/groups.js';

/** Containers in memory. Each start takes a moment, and health arrives after that. */
function setup(list, { fail = {} } = {}) {
  const events = [];
  const all = new Map(list.map((c) => [c.service, {
    item: { id: `container:podman:${c.service}`, kind: 'container', name: c.service, service: c.service, engine: 'podman', project: c.project ?? 'shop', dependsOn: (c.needs ?? []).map((n) => ({ service: n.split(':')[0], condition: n.split(':')[1] ?? 'service_started' })) },
    status: { state: c.state ?? 'stopped', exitCode: c.exitCode },
  }]));
  const set = (service, status) => { all.get(service).status = status; events.push(`${service} ${status.health ?? status.state}`); };
  const context = {
    everyMs: 5, waitMs: 200,
    current: () => [...all.values()],
    refresh: async () => {},
    start: async ({ service }) => {
      if (fail[service]) throw new Error(fail[service]);
      const c = list.find((x) => x.service === service);
      set(service, { state: 'running', health: c.health ? 'starting' : null });
      if (c.health) setTimeout(() => set(service, { state: 'running', health: c.health }), 20);
      if (c.task !== undefined) setTimeout(() => set(service, { state: c.task ? 'failed' : 'stopped', exitCode: c.task }), 20);
    },
    stop: async ({ service }) => { await new Promise((r) => setTimeout(r, 5)); set(service, { state: 'stopped', exitCode: 0 }); },
  };
  return { events, context, members: () => [...all.values()] };
}

test('gathers containers by compose project and engine, and leaves the others alone', () => {
  const { members } = setup([{ service: 'web', state: 'running' }, { service: 'db' }, { service: 'x', project: 'other' }]);
  const lone = { item: { id: 'container:podman:lone', kind: 'container', project: null, engine: 'podman' }, status: { state: 'running' } };
  const groups = buildGroups([...members(), lone]);
  assert.deepEqual(groups.map((g) => g.item.id), ['group:podman:shop', 'group:podman:other']);
  assert.deepEqual([groups[0].item.kind, groups[0].item.name, groups[0].item.members], ['group', 'shop', ['container:podman:web', 'container:podman:db']]);
  assert.deepEqual([groups[0].status.state, groups[0].status.detail, groups[0].status.running], ['running', '1 of 2 running', 1]);
  assert.equal(groups[1].status.state, 'stopped');
});

test('a group whose work is all done counts as complete; one with a crash does not', () => {
  const status = (list) => buildGroups(setup(list).members())[0].status;
  assert.equal(status([{ service: 'web', state: 'running' }, { service: 'setup', exitCode: 0 }]).complete, true);
  assert.equal(status([{ service: 'web', state: 'running' }, { service: 'api', state: 'failed', exitCode: 1 }]).complete, false);
  assert.equal(status([{ service: 'web', exitCode: 0 }]).complete, false);
  assert.equal(status([{ service: 'api', state: 'failed', exitCode: 1 }]).state, 'failed');
});

test('starts in order: waits for health, for tasks to finish, then starts the rest', async () => {
  const { events, context, members } = setup([
    { service: 'web', needs: ['api:service_started', 'setup:service_completed_successfully'] },
    { service: 'api', needs: ['db:service_healthy'] }, { service: 'db', health: 'healthy' }, { service: 'setup', task: 0 },
  ]);
  await startGroup(members(), context);
  const at = (event) => { assert.ok(events.includes(event), event); return events.indexOf(event); };
  assert.ok(at('db healthy') < at('api running'));
  assert.ok(at('setup stopped') < at('web running'));
  assert.ok(at('api running') < at('web running'));
});

test('does not start what depends on a failure, and reports each reason once', async () => {
  const { events, context, members } = setup([
    { service: 'web', needs: ['api'] }, { service: 'api', needs: ['db'] }, { service: 'db' }, { service: 'mail' },
  ], { fail: { db: 'port is taken' } });
  await assert.rejects(startGroup(members(), context), (error) => {
    assert.match(error.message, /db: port is taken/);
    assert.match(error.message, /Not started because of this: api, web/);
    return true;
  });
  assert.deepEqual(events, ['mail running']);
});

for (const [name, db, reason] of [
  ['an unhealthy one', { health: 'unhealthy' }, /db: it is unhealthy/],
  ['one that crashes at once', { health: 'starting', task: 1 }, /db: it ended with error code 1/],
  ['one that is never healthy', { health: 'starting' }, /db: it was not ready in time/],
]) {
  test(`stops waiting for ${name}`, async () => {
    const { context, members, events } = setup([{ service: 'api', needs: ['db:service_healthy'] }, { service: 'db', ...db }]);
    await assert.rejects(startGroup(members(), context), reason);
    assert.ok(!events.includes('api running'));
  });
}

test('starts only the containers it is given', async () => {
  const { events, context, members } = setup([{ service: 'web', needs: ['setup:service_completed_successfully'] }, { service: 'setup', exitCode: 0 }]);
  await startGroup(members().filter((c) => c.item.service === 'web'), context);
  assert.deepEqual(events, ['web running']);
});

test('stops in the opposite order', async () => {
  const { events, context, members } = setup([
    { service: 'db', state: 'running' }, { service: 'api', state: 'running', needs: ['db'] }, { service: 'web', state: 'running', needs: ['api'] },
  ]);
  await stopGroup(members(), context);
  assert.deepEqual(events, ['web stopped', 'api stopped', 'db stopped']);
});

test('containers that wait for each other do not hang the panel', async () => {
  const { events, context, members } = setup([{ service: 'a', needs: ['b'] }, { service: 'b', needs: ['a'] }]);
  await startGroup(members(), context);
  assert.equal(events.length, 2);
});
