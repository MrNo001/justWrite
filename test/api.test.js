import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../src/app.js';
import { setUserPassword } from '../src/auth.js';

let server;
let base;
let dataDir;

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'justwrite-test-'));
  await setUserPassword(dataDir, 'niko', 'correct horse');
  await setUserPassword(dataDir, 'other', 'another password');
  server = await createApp({ dataDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(dataDir, { recursive: true, force: true });
});

async function call(method, url, { body, cookie, headers = {} } = {}) {
  const res = await fetch(base + url, {
    method,
    redirect: 'manual',
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(cookie && { cookie }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const isJson = (res.headers.get('content-type') ?? '').startsWith('application/json');
  return { status: res.status, headers: res.headers, body: isJson ? JSON.parse(text) : text };
}

async function login(username, password) {
  const res = await call('POST', '/api/login', { body: { username, password } });
  assert.equal(res.status, 204);
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);
  return cookie.split(';')[0];
}

test('the writing page and API need a login', async () => {
  const page = await call('GET', '/');
  assert.equal(page.status, 302);
  assert.equal(page.headers.get('location'), '/login');
  assert.equal((await call('GET', '/login')).status, 200);
  assert.equal((await call('GET', '/app.js')).status, 302);
  assert.equal((await call('GET', '/api/files')).status, 401);
});

test('every response carries security headers', async () => {
  const res = await call('GET', '/login');
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('wrong passwords and unknown users are refused the same way', async () => {
  const wrong = await call('POST', '/api/login', { body: { username: 'niko', password: 'nope nope' } });
  const nobody = await call('POST', '/api/login', { body: { username: 'ghost', password: 'nope nope' } });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.body, nobody.body);
});

test('write, list, read and update a file, with timestamps', async () => {
  const cookie = await login('niko', 'correct horse');
  const created = await call('POST', '/api/files', { cookie, body: { content: '\n  My first note \nsecond line' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.title, 'My first note');
  assert.equal(created.body.version, 1);
  assert.equal(created.body.createdAt, created.body.updatedAt);

  await sleep(5);
  const updated = await call('PUT', `/api/files/${created.body.id}`, {
    cookie,
    body: { content: 'Renamed\nmore text', version: 1 },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.title, 'Renamed');
  assert.equal(updated.body.version, 2);
  assert.equal(updated.body.createdAt, created.body.createdAt);
  assert.ok(updated.body.updatedAt > created.body.updatedAt);

  const read = await call('GET', `/api/files/${created.body.id}`, { cookie });
  assert.equal(read.body.content, 'Renamed\nmore text');

  // The most recently edited file comes first.
  await sleep(5);
  const second = await call('POST', '/api/files', { cookie, body: { content: 'Newer' } });
  const list = await call('GET', '/api/files', { cookie });
  assert.deepEqual(list.body.map((f) => f.id).slice(0, 2), [second.body.id, created.body.id]);
  assert.equal(list.body[0].content, undefined);
});

test('a save based on an old version is refused, not overwritten', async () => {
  const cookie = await login('niko', 'correct horse');
  const file = await call('POST', '/api/files', { cookie, body: { content: 'v1' } });
  await call('PUT', `/api/files/${file.body.id}`, { cookie, body: { content: 'v2 from phone', version: 1 } });
  const stale = await call('PUT', `/api/files/${file.body.id}`, { cookie, body: { content: 'v2 from laptop', version: 1 } });
  assert.equal(stale.status, 409);
  const read = await call('GET', `/api/files/${file.body.id}`, { cookie });
  assert.equal(read.body.content, 'v2 from phone');
});

test("users can't see each other's files", async () => {
  const mine = await login('niko', 'correct horse');
  const theirs = await login('other', 'another password');
  const file = await call('POST', '/api/files', { cookie: mine, body: { content: 'private' } });
  assert.equal((await call('GET', `/api/files/${file.body.id}`, { cookie: theirs })).status, 404);
  assert.equal((await call('GET', '/api/files', { cookie: theirs })).body.length, 0);
});

test('paths outside the app are not served', async () => {
  const cookie = await login('niko', 'correct horse');
  for (const url of ['/src/app.js', '/package.json', '/%2e%2e/package.json', '/fonts/../users.json']) {
    assert.equal((await call('GET', url, { cookie })).status, 404, url);
  }
  assert.equal((await call('GET', '/api/files/..%2fusers', { cookie })).status, 404);
});

test('cross-site writes are refused', async () => {
  const cookie = await login('niko', 'correct horse');
  const evil = await call('POST', '/api/files', {
    cookie,
    body: { content: 'x' },
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(evil.status, 403);
  const form = await call('POST', '/api/files', { cookie, headers: { 'content-type': 'text/plain' } });
  assert.equal(form.status, 415);
});

test('logging out ends the session', async () => {
  const cookie = await login('niko', 'correct horse');
  assert.equal((await call('POST', '/api/logout', { cookie, body: {} })).status, 204);
  assert.equal((await call('GET', '/api/files', { cookie })).status, 401);
});

test('changing a password logs out existing sessions', async () => {
  await setUserPassword(dataDir, 'changer', 'first password');
  const cookie = await login('changer', 'first password');
  await sleep(5);
  await setUserPassword(dataDir, 'changer', 'second password');
  assert.equal((await call('GET', '/api/files', { cookie })).status, 401);
});

test('repeated wrong passwords are slowed down', async () => {
  for (let i = 0; i < 5; i++) {
    const res = await call('POST', '/api/login', { body: { username: 'target', password: 'guess guess' } });
    assert.equal(res.status, 401);
  }
  const blocked = await call('POST', '/api/login', { body: { username: 'target', password: 'guess guess' } });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
});
