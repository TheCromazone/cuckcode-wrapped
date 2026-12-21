// The local server: what it serves, and who it refuses.

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { createServer, listen } from '../src/server.mjs';

const payload = (demo) => ({ meta: { demo, label: '2026' }, edition: '2026', pages: [{ id: 'hello' }], stats: { private: 'numbers' } });

async function start(t, build, options = {}) {
  const server = createServer({ build, ...options });
  const port = await listen(server, 0);
  t.after(() => server.close());
  return { port, base: `http://127.0.0.1:${port}` };
}

/** A raw request, so the Host and Origin headers can be forged. */
function raw(port, { path = '/', method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path, method, headers }, (response) => {
      let body = '';
      response.on('data', (chunk) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    });
    request.on('error', reject);
    request.end();
  });
}

test('serves the page with a strict content policy', async (t) => {
  const { base } = await start(t, async ({ demo }) => payload(demo));
  for (const [path, type] of [['/', 'text/html'], ['/wrapped.css', 'text/css'], ['/wrapped.js', 'text/javascript'], ['/field.js', 'text/javascript'], ['/share.js', 'text/javascript'], ['/icon.svg', 'image/svg+xml']]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    assert.ok(response.headers.get('content-type').startsWith(type), path);
    assert.ok((await response.text()).length > 100, path);
  }
  const page = await fetch(base);
  const policy = page.headers.get('content-security-policy');
  assert.match(policy, /default-src 'self'/);
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.doesNotMatch(await page.text(), /<script(?![^>]*\bsrc=)|\son\w+=|style="/); // nothing inline for the policy to block
});

test('hands out the story but never the raw statistics', async (t) => {
  let builds = 0;
  const { base } = await start(t, async ({ demo }) => {
    builds++;
    return payload(demo);
  });
  const first = await (await fetch(`${base}/api/wrapped`)).json();
  assert.deepEqual(first, { meta: { demo: false, label: '2026', forced: false }, edition: '2026', pages: [{ id: 'hello' }] });
  await fetch(`${base}/api/wrapped`);
  assert.equal(builds, 1); // the second read used the last scan
  const sample = await (await fetch(`${base}/api/wrapped?demo=1`)).json();
  assert.equal(sample.meta.demo, true);
});

test('a server started for sample data only ever gives sample data', async (t) => {
  const { base } = await start(t, async ({ demo }) => payload(demo), { demo: true });
  const got = await (await fetch(`${base}/api/wrapped`)).json();
  assert.deepEqual([got.meta.demo, got.meta.forced], [true, true]);
});

test('a scan can be watched', async (t) => {
  const { base } = await start(t, async ({ demo, onProgress }) => {
    onProgress({ step: 'Reading Test Harness', done: 1, total: 2 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    onProgress({ step: 'Writing it up', done: 0, total: 0 });
    return payload(demo);
  });
  const response = await fetch(`${base}/api/scan`);
  assert.ok(response.headers.get('content-type').startsWith('text/event-stream'));
  const events = (await response.text())
    .trim()
    .split('\n\n')
    .map((block) => {
      const [event, data] = block.split('\n');
      return [event.replace('event: ', ''), JSON.parse(data.replace('data: ', ''))];
    });
  assert.deepEqual(events.map(([name]) => name), ['progress', 'progress', 'done']);
  assert.deepEqual(events[0][1], { step: 'Reading Test Harness', done: 1, total: 2 });
  assert.equal(events.at(-1)[1].edition, '2026');
  assert.equal(events.at(-1)[1].stats, undefined);
});

test('reloading replays the last scan, a rescan does the work again', async (t) => {
  let builds = 0;
  const { base } = await start(t, async ({ demo }) => ({ ...payload(demo), edition: String(++builds) }));
  const edition = async (query = '') => (await (await fetch(`${base}/api/scan${query}`)).text()).match(/"edition":"(\d)"/)[1];
  assert.deepEqual([await edition(), await edition(), await edition('?fresh=1'), await edition()], ['1', '1', '2', '2']);
});

test('a scan that fails says so instead of hanging', async (t) => {
  const { base } = await start(t, async () => {
    throw new Error('disk on fire');
  });
  const text = await (await fetch(`${base}/api/scan`)).text();
  assert.match(text, /event: failed\ndata: {"message":"disk on fire"}/);
  assert.equal((await fetch(`${base}/api/wrapped`)).status, 500);
});

test('refuses other sites, other hosts, writes and stray paths', async (t) => {
  const { port, base } = await start(t, async ({ demo }) => payload(demo));
  const host = `127.0.0.1:${port}`;
  assert.equal((await raw(port, { headers: { host } })).status, 200);
  assert.equal((await raw(port, { headers: { host: `localhost:${port}` } })).status, 200);
  assert.equal((await raw(port, { headers: { host: 'evil.example' } })).status, 403); // DNS rebinding
  assert.equal((await raw(port, { path: '/api/wrapped', headers: { host, origin: 'https://evil.example' } })).status, 403);
  assert.equal((await raw(port, { path: '/api/wrapped', headers: { host, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await raw(port, { path: '/api/wrapped', headers: { host, 'sec-fetch-site': 'same-origin', origin: `http://${host}` } })).status, 200);
  assert.equal((await raw(port, { method: 'POST', headers: { host } })).status, 405);
  for (const path of ['/nope', '/../package.json', '/..%2Fpackage.json', '/src/server.mjs', '/wrapped.js/../../package.json']) {
    assert.equal((await raw(port, { path, headers: { host } })).status, 404, path);
  }
  assert.equal((await fetch(`${base}/icon.svg`)).status, 200);
});

test('takes the next port when the first is busy', async (t) => {
  const blocker = http.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  t.after(() => blocker.close());
  const busy = blocker.address().port;
  const server = createServer({ build: async ({ demo }) => payload(demo) });
  t.after(() => server.close());
  const port = await listen(server, busy);
  assert.ok(port > busy && port <= busy + 20);
});
