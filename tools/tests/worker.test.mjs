import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { planRelease } from '../edge/plan.mjs';
import { localWorker } from './worker-fixture.mjs';

const stage = process.env.JULIAW_TEST_STAGE;
const module = process.env.JULIAW_MINIFLARE;
const approved = 'distributions/release-candidates.json';
const exec = promisify(execFile);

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
