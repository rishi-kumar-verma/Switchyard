import test from 'node:test';
import assert from 'node:assert/strict';
import { HIDDEN, addressOf, hideSecret, readContainerDetails } from '../server/details.js';

test('hides secrets by name, by shape and inside addresses', () => {
  for (const [name, value] of [['POSTGRES_PASSWORD', 'x'], ['API_KEY', 'x'], ['JWT_SECRET', 'x'], ['GH', 'ghp_abc'], ['X', 'eyJhbGciOi.x.y']]) assert.equal(hideSecret(name, value), HIDDEN, name);
  assert.equal(hideSecret('DATABASE_URL', 'postgres://me:p@ss@db:5432/x'), `postgres://me:${HIDDEN}@db:5432/x`);
  assert.equal(hideSecret('REDIS_URL', 'redis://:pw@cache:6379'), `redis://:${HIDDEN}@cache:6379`);
  assert.equal(hideSecret('CONN', 'Server=db;User=sa;Password=hunter2;Encrypt=no'), `Server=db;User=sa;Password=${HIDDEN};Encrypt=no`);
  assert.equal(hideSecret('NODE_ENV', 'production'), 'production');
  assert.equal(hideSecret('EMPTY_TOKEN', ''), '');
});

test('gives the address to connect to, without a password', () => {
  assert.equal(addressOf(5432, 15432, { POSTGRES_USER: 'shop', POSTGRES_PASSWORD: 'pw' }), 'postgresql://shop@localhost:15432/shop');
  assert.equal(addressOf(3306, 3307), 'mysql://localhost:3307');
  assert.equal(addressOf(1433, 1433), 'localhost:1433');
  assert.equal(addressOf(80, 8080, {}), 'http://localhost:8080');
});

test('keeps the useful part of an engine answer, and copes with an almost empty one', () => {
  const d = readContainerDetails({
    RestartCount: 3, Config: { Env: ['POSTGRES_PASSWORD=pw', 'TZ=UTC', 'ODD'] }, State: { Running: false, ExitCode: 137, OOMKilled: true, FinishedAt: '2026-12-22T01:00:00Z', StartedAt: '0001-01-01T00:00:00Z' },
    HostConfig: { RestartPolicy: { Name: 'always' }, Memory: 1024 }, Mounts: [{ Type: 'volume', Name: 'data', Destination: '/data', RW: true }],
    NetworkSettings: { Ports: { '5432/tcp': [{ HostPort: '5433' }], '53/udp': [{ HostPort: '53' }], '80/tcp': null }, Networks: { shop: { IPAddress: '10.0.0.2' } } },
  });
  assert.deepEqual([d.restarts, d.restartPolicy, d.outOfMemory, d.exitCode, d.started], [3, 'Always', true, 137, null]);
  assert.deepEqual(d.addresses, ['postgresql://postgres@localhost:5433/postgres']);
  assert.deepEqual(d.storage, [{ from: 'data', to: '/data', kind: 'volume', readOnly: false }]);
  assert.ok(!JSON.stringify(d).includes('"pw"'));
  assert.deepEqual(readContainerDetails({}).settings, []);
});
