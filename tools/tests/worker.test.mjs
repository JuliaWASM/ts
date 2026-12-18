import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import test from 'node:test';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { digest, planRelease } from '../edge/plan.mjs';
import { listen } from '../serve.mjs';
import { localWorker } from './worker-fixture.mjs';

const stage = process.env.JULIAW_TEST_STAGE;
const module = process.env.JULIAW_MINIFLARE;
const approved = 'distributions/release-candidates.json';
const exec = promisify(execFile);
const withdrawalKey = 'v1/withdrawn.json';

test('withdrawn objects and descriptors bypass and evict existing edge cache entries', { skip: !module }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'juliaw-withdrawal-'));
  let worker;
  t.after(async () => {
    await worker?.close();
    await rm(scratch, { recursive: true, force: true });
  });
  worker = await localWorker({ bucket: 'wasm-dist', objects: [], descriptors: [], channels: [] }, scratch, module);
  const cache = (await worker.caches()).default;
  const plain = 'withdrawable object';
  const zipped = gzipSync(plain);
  const descriptor = '{}';
  const object = `v1/sha256/${digest(plain)}.wasm`;
  const copy = object + '.gz';
  const release = `v1/releases/julia-repl/1.0/${digest(descriptor)}/distribution.json`;
  const live = `v1/sha256/${digest('live')}.wasm`;
  await worker.bucket.put(live, 'live');
  await worker.bucket.put(withdrawalKey, JSON.stringify({ sha256: [digest(plain), digest(descriptor)] }));
  const request = (path, method, encoding, extra) => fetch(worker.url + path, {
    method, headers: { 'Accept-Encoding': encoding, ...extra },
  });
  const objectEntries = [[object + '?encoding=identity', Buffer.from(plain)],
    [object + '?encoding=gzip', zipped], [copy + '?encoding=identity', zipped]];
  const descriptorEntries = [[release + '?encoding=identity', Buffer.from(descriptor)]];
  async function seed(entries) {
    for (const [key, body] of entries) {
      await cache.put(worker.url + key, new Response(body, {
        headers: { 'Cache-Control': 'public, max-age=3600', ETag: '"cached"' },
      }));
      assert.deepEqual(Buffer.from(await (await cache.match(worker.url + key)).arrayBuffer()), body, key);
    }
  }
  async function check(path, method, encoding, headers, entries) {
    const response = await request(path, method, encoding, headers);
    assert.equal(response.status, 404, `${method} ${path} (${encoding})`);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(await response.text(), '');
    for (const [key] of entries) assert.equal(await cache.match(worker.url + key), undefined, key);
  }
  async function reseedAndCheck(path, method, encoding, headers, entries) {
    await seed(entries);
    await check(path, method, encoding, headers, entries);
  }
  await t.test('concurrent cold requests refuse cached gzip and descriptors', async () => {
    await seed([...objectEntries, ...descriptorEntries]);
    await Promise.all([
      check(object, 'GET', 'gzip', {}, objectEntries),
      check(release, 'GET', 'identity', {}, descriptorEntries),
    ]);
  });
  await worker.bucket.put(object, plain);
  await worker.bucket.put(copy, zipped);
  await worker.bucket.put(release, descriptor);
  await t.test('identity, negotiated gzip and direct gzip GETs refuse cached copies', async () => {
    for (const [path, encoding] of [[object, 'identity'], [object, 'gzip'], [copy, 'gzip, identity;q=0']]) {
      await reseedAndCheck(path, 'GET', encoding, {}, objectEntries);
    }
    await reseedAndCheck(object, 'GET', 'gzip', { 'If-None-Match': '"cached"' }, objectEntries);
  });
  await t.test('HEAD, ranges and preflight refuse keys still present in R2', async () => {
    for (const [path, encoding] of [[object, 'identity'], [object, 'gzip'], [copy, 'identity']]) {
      await reseedAndCheck(path, 'HEAD', encoding, {}, objectEntries);
      await reseedAndCheck(path, 'GET', encoding, { Range: 'bytes=0-1' }, objectEntries);
      await reseedAndCheck(path, 'OPTIONS', encoding, {}, objectEntries);
    }
  });
  await t.test('descriptor digest withdrawals also evict existing cache entries', async () => {
    await reseedAndCheck(release, 'GET', 'identity', {}, descriptorEntries);
    await reseedAndCheck(release, 'HEAD', 'identity', {}, descriptorEntries);
    await reseedAndCheck(release, 'GET', 'identity', { Range: 'bytes=0-1' }, descriptorEntries);
  });
  const available = await request(live, 'GET', 'identity');
  assert.equal(available.status, 200);
  assert.equal(await available.text(), 'live');
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    const privateList = await request(withdrawalKey, method, 'identity');
    assert.equal(privateList.status, 404);
    assert.equal(privateList.headers.get('Cache-Control'), 'no-store');
    assert.equal(await privateList.text(), '');
  }
});

test('the withdrawal list refreshes on expiry and fails open with a diagnostic', async (t) => {
  const { default: worker } = await import('../edge/worker/index.mjs');
  const sha = digest('withdrawable');
  const url = `https://mirror.example/v1/sha256/${sha}.wasm`;
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const warn = t.mock.method(console, 'warn', () => {});
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const match = t.mock.fn(async () => new Response('cached bytes'));
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: { match, delete: async () => true } } });
  t.after(() => {
    if (previousCaches) Object.defineProperty(globalThis, 'caches', previousCaches);
    else delete globalThis.caches;
  });
  let body;
  const json = t.mock.fn(async () => JSON.parse(body));
  const bucket = {
    head: async () => ({ size: 12, httpEtag: '"present"' }),
    get: t.mock.fn(async (key) => {
      assert.equal(key, withdrawalKey);
      return body === undefined ? null : { size: Buffer.byteLength(body), json };
    }),
  };
  const status = async (method = 'HEAD') =>
    (await worker.fetch(new Request(url, { method }), { DIST: bucket }, { waitUntil() {} })).status;
  assert.deepEqual(await Promise.all([status(), status()]), [200, 200]);
  assert.equal(bucket.get.mock.callCount(), 1);
  assert.equal(warn.mock.callCount(), 1);
  body = JSON.stringify({ sha256: [sha] });
  assert.equal(await status(), 200);
  assert.equal(bucket.get.mock.callCount(), 1);

  now += 5 * 60_000;
  assert.deepEqual(await Promise.all([status(), status('GET')]), [404, 404]);
  assert.equal(match.mock.callCount(), 0);
  assert.equal(bucket.get.mock.callCount(), 2);
  assert.equal(warn.mock.callCount(), 1);

  for (const invalid of ['{', JSON.stringify({ sha256: [sha, 'bad'] }), JSON.stringify({ sha256: sha })]) {
    body = invalid;
    now += 5 * 60_000;
    assert.deepEqual(await Promise.all([status(), status()]), [200, 200]);
  }
  assert.equal(bucket.get.mock.callCount(), 5);
  assert.equal(warn.mock.callCount(), 4);
  body = JSON.stringify({ sha256: [] });
  now += 5 * 60_000;
  assert.equal(await status(), 200);
  assert.equal(warn.mock.callCount(), 4);

  const valid = JSON.stringify({ sha256: [sha] });
  const byteLimit = 1024 * 1024;
  const entryLimit = 10_000;
  for (const [limit, atLimit, overLimit, rejectedReads] of [
    ['byte', valid.padEnd(byteLimit), valid.padEnd(byteLimit + 1), 0],
    ['entry', JSON.stringify({ sha256: Array(entryLimit).fill(sha) }),
      JSON.stringify({ sha256: Array(entryLimit + 1).fill(sha) }), 1],
  ]) {
    await t.test(`the ${limit} limit accepts the boundary and rejects larger lists`, async () => {
      const warnings = warn.mock.callCount();
      body = atLimit;
      now += 60_000;
      assert.equal(await status(), 404);
      assert.equal(warn.mock.callCount(), warnings);

      const reads = json.mock.callCount();
      const lookups = bucket.get.mock.callCount();
      body = overLimit;
      now += 60_000;
      const responses = await Promise.all([status(), status()]);
      assert.equal(json.mock.callCount() - reads, rejectedReads);
      assert.deepEqual(responses, [200, 200]);
      assert.equal(await status(), 200);
      assert.equal(bucket.get.mock.callCount(), lookups + 1);
      assert.equal(warn.mock.callCount(), warnings + 1);
    });
  }
});

test('the Worker serves and verifies the planner layout from local R2', { skip: !stage || !module }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'juliaw-edge-worker-'));
  let worker;
  t.after(async () => {
    await worker?.close();
    await rm(scratch, { recursive: true, force: true });
  });
  const plan = await planRelease({ stage, approved, base: 'http://127.0.0.1/' });
  worker = await localWorker(plan, scratch, module);
  const carrier = plan.objects.find((row) => row.type === 'application/wasm');
  const channel = plan.channels[0];
  const descriptor = plan.descriptors[0];
  const request = (key, headers = {}, method = 'GET') => fetch(new URL(key, worker.url), {
    method, headers: { Origin: 'https://reader.example', 'Accept-Encoding': 'identity', ...headers },
  });

  await t.test('layout, methods and preflight reject unknown paths and publish CORS for real keys', async () => {
    const unrelated = [
      'unlisted.txt', 'v1/sha256/' + '0'.repeat(64) + '.zip', 'v1/channels/unknown/stable.json',
      'v1/releases/unknown/1.0/' + '0'.repeat(64) + '/distribution.json',
    ];
    for (const key of unrelated) {
      await worker.bucket.put(key, 'hidden');
      assert.equal((await request(key)).status, 404);
    }
    assert.equal((await request('v1/sha256/' + '0'.repeat(64) + '.json')).status, 404);
    assert.equal((await request(carrier.key + '?query')).status, 404);
    const post = await request(carrier.key, {}, 'POST');
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('Allow'), 'GET, HEAD, OPTIONS');
    const preflight = await request(carrier.key, { 'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'range,if-none-match' }, 'OPTIONS');
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
    assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Range.*If-None-Match/);
  });

  await t.test('configured allowlist and frontend types for notebook releases', async () => {
    const sha = 'a'.repeat(64);
    for (const name of ['pluto-welcome', 'pluto-plants', 'pluto-other']) {
      const expected = name === 'pluto-other' ? 404 : 200;
      for (const key of [`v1/releases/${name}/1.0/${sha}/distribution.json`, `v1/channels/${name}/stable.json`]) {
        await worker.bucket.put(key, '{}');
        const response = await request(key, {}, 'HEAD');
        assert.equal(response.status, expected, key);
        if (expected === 200) assert.equal(response.headers.get('Content-Type'), 'application/json');
      }
    }
    const types = { js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', html: 'text/html',
      png: 'image/png', woff: 'font/woff', woff2: 'font/woff2' };
    for (const [ext, type] of Object.entries(types)) {
      const key = `v1/sha256/${sha}.${ext}`;
      await worker.bucket.put(key, 'asset');
      const response = await request(key);
      assert.equal(response.status, 200, key);
      assert.equal(response.headers.get('Content-Type'), type, key);
      assert.equal(await response.text(), 'asset');
    }
  });

  await t.test('HEAD, ETags, ranges and representation metadata', async () => {
    const head = await request(carrier.key, {}, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('Content-Type'), 'application/wasm');
    assert.equal(head.headers.get('Content-Length'), String(carrier.size));
    assert.equal(head.headers.get('Cache-Control'), carrier.cache);
    assert.equal(head.headers.get('Access-Control-Allow-Origin'), '*');
    assert.match(head.headers.get('Access-Control-Expose-Headers'), /Content-Length, Content-Range,.*ETag/);
    assert.equal(head.headers.get('Content-Encoding'), null);
    assert.equal(await head.text(), '');
    const etag = head.headers.get('ETag');
    assert.match(etag, /^"[^"]+"$/);
    for (const tag of [etag, 'W/' + etag, '"other", ' + etag, '*']) {
      const match = await request(carrier.key, { 'If-None-Match': tag, Range: 'bytes=0-3' });
      assert.equal(match.status, 304);
      assert.equal(match.headers.get('ETag'), etag);
      assert.equal(match.headers.get('Access-Control-Allow-Origin'), '*');
    }
    const partial = await request(carrier.key, { Range: 'bytes=0-3', 'If-Range': etag });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('Content-Range'), 'bytes 0-3/' + carrier.size);
    assert.equal(partial.headers.get('Content-Length'), '4');
    assert.equal(Buffer.from(await partial.arrayBuffer()).toString('hex'), '0061736d');
    for (const range of ['bytes=-3', `bytes=${carrier.size - 3}-`]) {
      const suffix = await request(carrier.key, { Range: range });
      assert.equal(suffix.status, 206);
      assert.equal(suffix.headers.get('Content-Range'), `bytes ${carrier.size - 3}-${carrier.size - 1}/${carrier.size}`);
      assert.equal((await suffix.arrayBuffer()).byteLength, 3);
    }
    const beyond = await request(carrier.key, { Range: `bytes=${carrier.size}-` });
    assert.equal(beyond.status, 416);
    assert.equal(beyond.headers.get('Content-Range'), 'bytes */' + carrier.size);
    for (const row of [descriptor, channel]) {
      const excluded = await request(row.key, { 'Accept-Encoding': 'gzip, identity;q=0' }, 'HEAD');
      assert.equal(excluded.status, 406);
    }
    for (const headers of [{ Range: 'bytes=0-1,4-5' }, { Range: 'bytes=0-1', 'If-Range': '"changed"' }]) {
      const full = await request(descriptor.key, headers);
      assert.equal(full.status, 200);
      assert.equal((await full.arrayBuffer()).byteLength, descriptor.size);
    }
  });

  await t.test('only complete immutable GETs populate the edge cache', async () => {
    const range = await request(descriptor.key, { Range: 'bytes=0-0' });
    assert.equal(range.status, 206);
    await range.arrayBuffer();
    await worker.bucket.delete(descriptor.key);
    assert.equal((await request(descriptor.key)).status, 404);
    await worker.restore(descriptor);
    const first = await request(descriptor.key);
    const etag = first.headers.get('ETag');
    assert.equal((await first.arrayBuffer()).byteLength, descriptor.size);
    await worker.bucket.delete(descriptor.key);
    const cacheMatch = await request(descriptor.key, { 'If-None-Match': etag });
    assert.equal(cacheMatch.status, 304);
    await worker.restore(descriptor);

    const pointer = await request(channel.key);
    assert.equal(pointer.headers.get('Cache-Control'), channel.cache);
    assert.equal(await pointer.text(), channel.body);
    const revised = channel.body.replace('rc1', 'rc2');
    await worker.bucket.put(channel.key, revised);
    assert.equal(await (await request(channel.key)).text(), revised);
    await worker.restore(channel);
  });

  await t.test('release verifier reads the real Worker and the stable channel', async () => {
    const { stdout } = await exec(process.execPath, ['tools/edge/index.mjs', 'verify', '--promote',
      '--stage', stage, '--approved', approved, '--base', worker.url]);
    assert.match(stdout, /Verified objects: 33\nVerified descriptors: 1\nVerified channels: 1/);
  });
});

test('gzip and identity have independent validators, lengths and cache entries', { skip: !module }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'juliaw-encoding-'));
  let worker;
  t.after(async () => {
    await worker?.close();
    await rm(scratch, { recursive: true, force: true });
  });
  const key = 'v1/sha256/' + 'a'.repeat(64) + '.wasm';
  const plain = Buffer.alloc(8192, 42);
  const zipped = gzipSync(plain);
  worker = await localWorker({ bucket: 'wasm-dist', objects: [], descriptors: [], channels: [] }, scratch, module);
  const request = (encoding, method = 'GET', headers = {}) => fetch(worker.url + key, {
    method, headers: { 'Accept-Encoding': encoding, ...headers },
  });
  async function rawGet(encoding, headers = {}, path = key) {
    const response = await new Promise((resolve, reject) => {
      get(worker.url + path, { headers: { 'Accept-Encoding': encoding, ...headers } }, resolve).on('error', reject);
    });
    return { status: response.statusCode, headers: new Headers(response.headers), body: await buffer(response) };
  }
  await t.test('direct gzip ignores identity exclusions and cannot seed the negotiated cache', async () => {
    const original = 'v1/sha256/' + 'b'.repeat(64) + '.wasm';
    const path = original + '.gz';
    const encoding = 'gzip, identity;q=0';
    const head = () => fetch(worker.url + path, { method: 'HEAD', headers: { 'Accept-Encoding': encoding } });
    const range = { Range: 'bytes=1-3' };
    await worker.bucket.put(original, plain);
    assert.equal((await head()).status, 404);
    assert.equal((await rawGet(encoding, {}, path)).status, 404);
    assert.equal((await rawGet(encoding, range, path)).status, 404);
    await worker.bucket.put(path, zipped);
    assert.equal((await head()).status, 200);
    const partial = await rawGet(encoding, range, path);
    assert.equal(partial.status, 206);
    assert.deepEqual(partial.body, zipped.subarray(1, 4));
    const full = await rawGet(encoding, {}, path);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('Content-Encoding'), null);
    assert.deepEqual(full.body, zipped);
    await worker.bucket.delete(path);
    assert.deepEqual((await rawGet('gzip', {}, original)).body, plain);
    assert.deepEqual((await rawGet('identity', {}, path)).body, zipped);
  });
  await worker.bucket.put(key, plain);
  const fallback = await request('gzip');
  assert.equal(fallback.headers.get('Vary'), 'Accept-Encoding');
  assert.equal(fallback.headers.get('Content-Encoding'), null);
  assert.deepEqual(Buffer.from(await fallback.arrayBuffer()), plain);
  const identity = fallback.headers.get('ETag');
  assert.equal((await request('gzip, identity;q=0', 'HEAD')).status, 406);
  const copy = (headers = {}, method = 'GET') => fetch(worker.url + key + '.gz', {
    method, headers: { 'Accept-Encoding': 'gzip', ...headers },
  });
  for (const method of ['GET', 'HEAD', 'OPTIONS']) assert.equal((await copy({}, method)).status, 404);
  for (const suffix of ['.gz.gz', '.gz.', '.br', '.', '.zip.gz']) {
    await worker.bucket.put(key + suffix, zipped);
    assert.equal((await fetch(worker.url + key + suffix)).status, 404);
  }
  await worker.bucket.put(key + '.gz', zipped);
  const preflight = await request('gzip', 'OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Vary'), 'Accept-Encoding');
  assert.equal(preflight.headers.get('Content-Encoding'), null);
  const head = await request('gzip', 'HEAD');
  const etag = head.headers.get('ETag');
  assert.ok(etag && identity && etag !== identity);
  const meta = await copy({}, 'HEAD');
  const direct = meta.headers.get('ETag');
  await t.test('the gzip object has its own byte offsets and validator', async () => {
    const preflight = await copy({}, 'OPTIONS');
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Range, If-Range/);
    assert.equal(meta.status, 200);
    assert.equal(meta.body, null);
    assert.equal(meta.headers.get('Content-Length'), String(zipped.length));
    assert.match(direct, /^"[^"]+"$/);
    assert.notEqual(direct, etag);
    assert.notEqual(direct, identity);
    for (const method of ['GET', 'HEAD']) {
      const match = await copy({ 'If-None-Match': direct }, method);
      assert.equal(match.status, 304);
      assert.equal(match.headers.get('ETag'), direct);
    }
    assert.equal((await copy({ 'If-None-Match': etag }, 'HEAD')).status, 200);
    assert.equal((await request('gzip', 'HEAD', { 'If-None-Match': direct })).status, 200);
    const partial = await copy({ Range: 'bytes=3-', 'If-Range': direct });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('Content-Range'), `bytes 3-${zipped.length - 1}/${zipped.length}`);
    assert.equal(partial.headers.get('Content-Length'), String(zipped.length - 3));
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), zipped.subarray(3));
    for (const response of [meta, partial]) {
      assert.equal(response.headers.get('ETag'), direct);
      assert.equal(response.headers.get('Content-Type'), 'application/gzip');
      assert.equal(response.headers.get('Content-Encoding'), null);
      assert.equal(response.headers.get('Accept-Ranges'), 'bytes');
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
      assert.equal(response.headers.get('Cache-Control'), 'public, max-age=31536000, immutable, no-transform');
    }
    for (const tag of [identity, etag, 'W/' + direct]) {
      const full = await copy({ Range: 'bytes=3-', 'If-Range': tag });
      assert.equal(full.status, 200);
      assert.equal(full.headers.get('ETag'), direct);
      assert.deepEqual(Buffer.from(await full.arrayBuffer()), zipped);
    }
    const beyond = await copy({ Range: `bytes=${zipped.length}-` });
    assert.equal(beyond.status, 416);
    assert.equal(beyond.headers.get('Content-Range'), 'bytes */' + zipped.length);
    assert.equal(beyond.headers.get('ETag'), direct);
  });
  for (const response of [head, await request('gzip', 'GET', { 'If-None-Match': identity }), await request('br, GZip; q=0.5')]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Vary'), 'Accept-Encoding');
    assert.equal(response.headers.get('Content-Encoding'), 'gzip');
    assert.equal(response.headers.get('Accept-Ranges'), null);
    assert.equal(response.headers.get('Content-Type'), 'application/wasm');
    assert.equal(response.headers.get('Content-Length'), String(zipped.length));
    assert.equal(response.headers.get('ETag'), etag);
    assert.match(response.headers.get('Cache-Control'), /no-transform/);
    if (response === head) assert.equal(response.body, null);
    else assert.deepEqual(Buffer.from(await response.arrayBuffer()), plain);
  }
  for (const encoding of ['unknown', 'identity', 'gzip;q=0, *', 'gzip;q=0.4, identity;q=1', 'gzip;q=bad']) {
    const response = await request(encoding, 'GET', { 'If-None-Match': etag });
    assert.equal(response.headers.get('Content-Encoding'), null);
    assert.equal(response.headers.get('Content-Length'), String(plain.length));
    assert.equal(response.headers.get('ETag'), identity);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), plain);
  }
  const match = await request('*', 'GET', { 'If-None-Match': 'W/' + etag });
  assert.equal(match.status, 304);
  assert.equal(match.headers.get('Vary'), 'Accept-Encoding');
  assert.equal(match.headers.get('ETag'), etag);
  assert.equal(match.headers.get('Content-Encoding'), 'gzip');
  assert.equal(match.headers.get('Accept-Ranges'), null);
  assert.equal((await request('gzip', 'HEAD', { 'If-None-Match': etag })).status, 304);
  const range = await request('gzip', 'GET', { Range: 'bytes=1-3', 'If-Range': identity });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(range.headers.get('Content-Range'), 'bytes 1-3/' + plain.length);
  assert.equal(range.headers.get('Content-Encoding'), null);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), plain.subarray(1, 4));
  await t.test('identity exclusions apply before serving a range', async () => {
    const headers = { Range: 'bytes=1-3', 'If-Range': identity };
    for (const encoding of ['gzip, identity;q=0', '*;q=0', 'gzip, *;q=0']) {
      const response = await rawGet(encoding, headers);
      assert.equal(response.status, 406, encoding);
      assert.equal(response.body.length, 0);
      assert.equal(response.headers.get('Vary'), 'Accept-Encoding');
    }
    const resumed = await rawGet('*;q=0, identity', headers);
    assert.equal(resumed.status, 206);
    assert.equal(resumed.headers.get('ETag'), identity);
    assert.equal(resumed.headers.get('Content-Range'), 'bytes 1-3/' + plain.length);
    assert.deepEqual(resumed.body, plain.subarray(1, 4));
  });
  await t.test('full range fallbacks cannot seed downstream gzip or identity cache entries', async () => {
    for (const headers of [{ Range: 'bytes=1-3', 'If-Range': etag }, { Range: 'bytes=1-3', 'If-Range': direct },
      { Range: 'bytes=1-3,5-7' },
      { Range: 'items=1-3' }, { Range: 'bytes=' }]) {
      const cache = new Map();
      async function downstream(encoding, extra = {}) {
        const cacheKey = worker.url + key + '\n' + encoding;
        if (cache.has(cacheKey)) return cache.get(cacheKey);
        const response = await rawGet(encoding, extra);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Vary'), 'Accept-Encoding');
        if (!response.headers.get('Cache-Control').includes('no-store')) cache.set(cacheKey, response);
        return response;
      }
      const full = await downstream('gzip', headers);
      assert.equal(full.headers.get('ETag'), identity, JSON.stringify(headers));
      assert.equal(full.headers.get('Content-Encoding'), null);
      assert.equal(full.headers.get('Content-Length'), String(plain.length));
      assert.deepEqual(full.body, plain);
      const compressed = await downstream('gzip');
      assert.equal(compressed.headers.get('ETag'), etag);
      assert.deepEqual(compressed.body, zipped);
      assert.equal(full.headers.get('Cache-Control'), 'no-store, no-transform');
      const metadata = await request('gzip', 'HEAD', headers);
      assert.equal(metadata.headers.get('ETag'), identity);
      assert.equal(metadata.headers.get('Cache-Control'), 'no-store, no-transform');
      const original = await downstream('identity');
      assert.deepEqual(original.body, plain);
      for (const [encoding, response] of [['identity', original], ['gzip', compressed]]) {
        assert.match(response.headers.get('Cache-Control'), /immutable, no-transform/);
        assert.equal(await downstream(encoding), response);
      }
    }
  });
  await t.test('the negotiated cache entry cannot satisfy a direct gzip GET', async () => {
    await worker.bucket.delete(key + '.gz');
    assert.equal((await copy()).status, 404);
    await worker.bucket.put(key + '.gz', zipped);
    const raw = await copy({ 'If-None-Match': etag });
    assert.equal(raw.status, 200);
    assert.equal(raw.headers.get('ETag'), direct);
    assert.equal(raw.headers.get('Content-Type'), 'application/gzip');
    assert.equal(raw.headers.get('Content-Encoding'), null);
    assert.deepEqual(Buffer.from(await raw.arrayBuffer()), zipped);
    await worker.bucket.delete(key + '.gz');
    const match = await copy({ 'If-None-Match': direct });
    assert.equal(match.status, 304);
    assert.equal(match.headers.get('ETag'), direct);
    assert.equal(match.headers.get('Content-Encoding'), null);
    assert.equal(match.headers.get('Content-Type'), 'application/gzip');
  });
  const cached = await request('gzip', 'GET', { 'If-None-Match': direct });
  assert.equal(cached.status, 200);
  assert.equal(cached.headers.get('ETag'), etag);
  assert.equal(cached.headers.get('Content-Type'), 'application/wasm');
  assert.equal(cached.headers.get('Content-Encoding'), 'gzip');
  assert.deepEqual(Buffer.from(await cached.arrayBuffer()), plain);
});

test('variant publishing detects missing and existing gzip copies behind a normalizing proxy', { skip: !module }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'juliaw-publish-'));
  let worker;
  t.after(async () => {
    await worker?.close();
    await rm(dir, { recursive: true, force: true });
  });
  const image = { format: 'split-packaged/1', packaging: 'packaging.json', manifest: 'manifest.json',
    module: 'test.wasm', code: { size: 0, sha256: digest('') } };
  const assets = [
    ['packaging', image.packaging, JSON.stringify({ ...image, version: 1, chunks: {}, carriers: {}, fs: { parts: [], files: [] } })],
    ['manifest', image.manifest, '{}'], ['notice', 'notice.html', 'notice'.repeat(500)],
  ];
  const files = assets.map(([role, path, body]) => ({ role, path, size: body.length, sha256: digest(body) }));
  const descriptor = JSON.stringify({ name: 'test', version: '1', schema: 'julia-distribution/1', image, files,
    totalBytes: files.reduce((n, file) => n + file.size, 0), notices: ['notice.html'], launch: { args: [] },
    julia: { version: '1' }, target: 'wasm32-wasip1', memory: { initialPages: 0, maximumPages: null },
    hostContract: 1, requires: ['jspi', 'crypto', 'worker', 'wasmCompile'] });
  const pin = { version: '1', sha256: digest(descriptor), size: descriptor.length };
  pin.url = 'v1/releases/test/1/' + pin.sha256 + '/distribution.json';
  await mkdir(join(dir, 'test'));
  for (const [, path, body] of assets) await writeFile(join(dir, 'test', path), body);
  await writeFile(join(dir, 'test/distribution.json'), descriptor);
  const approved = join(dir, 'approved.json'), catalogue = join(dir, 'catalogue.json');
  await writeFile(approved, JSON.stringify({ test: pin }));
  await writeFile(catalogue, JSON.stringify({ test: { status: 'available', pin } }));
  const plan = await planRelease({ stage: dir, approved, catalogue, base: 'http://127.0.0.1/' });
  worker = await localWorker(plan, dir, module);
  let override;
  const front = await listen(async (req, res) => {
    const headers = { ...req.headers, host: new URL(worker.url).host };
    if (headers['accept-encoding'] === 'gzip, identity;q=0') headers['accept-encoding'] = 'gzip';
    const upstream = await new Promise((resolve, reject) => {
      get(new URL(req.url, worker.url), { method: req.method, headers }, resolve).on('error', reject);
    });
    const patch = headers['accept-encoding'] === 'gzip' && req.method === 'HEAD' ? override : undefined;
    res.writeHead(upstream.statusCode, { ...upstream.headers, ...patch });
    upstream.pipe(res);
  });
  t.after(() => front.close());
  const command = (op, ...args) => exec(process.execPath, ['tools/edge/index.mjs', op, '--variants-only',
    '--stage', dir, '--approved', approved, '--catalogue', catalogue, '--base', front.url, ...args],
    { env: { ...process.env, PATH: dir } });
  const { variants } = JSON.parse((await command('plan')).stdout);
  assert.equal(variants.length, 2);
  const normalized = await fetch(front.url + variants[0].original, {
    method: 'HEAD', headers: { 'Accept-Encoding': 'gzip, identity;q=0' },
  });
  assert.equal(normalized.status, 200);
  assert.equal(normalized.headers.get('Content-Encoding'), null);
  assert.match((await command('upload')).stdout, /Dry run/);
  await writeFile(join(dir, 'wrangler'), `#!/bin/sh
set -eu
[ "$1 $2 $3" = "r2 object put" ] && [ "$5" = "--file" ] || exit 1
/bin/cp "$6" "$0.\${4##*/}"
`, { mode: 0o700 });
  await command('upload', '--apply');
  await rm(join(dir, 'wrangler'));
  await assert.rejects(command('verify'), { stderr: /Unexpected HTTP status or metadata/ });
  for (const patch of [{ etag: '"changed"' }, { 'content-encoding': 'br' }, { vary: 'Origin' }]) {
    override = patch;
    await assert.rejects(command('upload', '--apply'), { stderr: /metadata differs/ });
  }
  override = undefined;
  for (const row of variants) {
    const bytes = await readFile(join(dir, 'wrangler.' + row.key.split('/').at(-1)));
    assert.equal(digest(bytes), row.sha256);
    await worker.bucket.put(row.key, bytes);
  }
  await command('upload', '--apply');
  await command('verify');
  override = { etag: normalized.headers.get('ETag') };
  await assert.rejects(command('upload', '--apply'), { stderr: /Existing variant metadata differs/ });
  override = undefined;
  await worker.bucket.put(variants[0].key, 'wrong');
  await assert.rejects(command('upload', '--apply'), { stderr: /Existing variant metadata differs/ });
});
