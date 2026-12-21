import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRequest } from '../server/security.js';

const token = 'secret-token';
const ask = (method, headers) => checkRequest({ method, headers, token, port: 4600 });
const good = { host: 'localhost:4600', 'x-panel-token': token };

test('accepts a read with the right host and token', () => {
  assert.equal(ask('GET', good), null);
  assert.equal(ask('GET', { ...good, host: '127.0.0.1:4600' }), null);
});

test('accepts a change from the panel page', () => {
  assert.equal(ask('POST', { ...good, origin: 'http://localhost:4600' }), null);
  assert.equal(ask('DELETE', { ...good, origin: 'http://127.0.0.1:4600' }), null);
});

for (const host of ['evil.example', 'evil.example:4600', 'localhost', 'localhost:3000', undefined]) {
  test(`refuses host ${host}`, () => {
    assert.equal(ask('GET', { ...good, host }).status, 403);
  });
}

test('refuses a missing or wrong token', () => {
  assert.equal(ask('GET', { host: good.host }).status, 401);
  assert.equal(ask('GET', { ...good, 'x-panel-token': 'secret-tokex' }).status, 401);
  assert.equal(ask('GET', { ...good, 'x-panel-token': 'short' }).status, 401);
});

for (const origin of ['http://localhost:3000', 'http://evil.example', 'null', 'https://localhost:4600', undefined]) {
  test(`refuses a change from origin ${origin}`, () => {
    assert.equal(ask('POST', { ...good, origin }).status, 403);
  });
}
