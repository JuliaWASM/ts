import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cacheObject } from '../../packages/juliaw/node/cache.mjs';
import { packageFetch } from '../../packages/juliaw/node/host/instance.mjs';
import { digest } from '../edge/plan.mjs';
import { listen } from '../serve.mjs';

const data = Buffer.from('abcdefgh');
const record = { sha256: digest(data), size: data.length };

async function fixture(t, respond) {
  const dir = await mkdtemp(join(tmpdir(), 'juliaw-cache-'));
  const requests = [];
  const server = await listen(async (req, res) => {
    requests.push(req.headers.range);
    respond(req, res);
  });
  t.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true }); });
  const path = join(dir, record.sha256);
  return { dir, path, requests, url: server.url, get: () => cacheObject(dir, server.url, record) };
}

test('rechecks size and SHA-256 on disk, with no request on a verified hit', async (t) => {
  const { get, path, requests } = await fixture(t, (_, res) => res.end(data));
  assert.equal(await get(), path);
  assert.equal(await get(), path);
  assert.equal(requests.length, 1);
  for (const bad of [Buffer.alloc(data.length), data.subarray(0, 3)]) {
    await writeFile(path, bad);
    assert.deepEqual(await readFile(await get()), data);
  }
  assert.equal(requests.length, 3);
});

test('resumes a short transfer with Range and verifies the entire result', async (t) => {
  const { get, requests, dir } = await fixture(t, (req, res) => {
    if (!req.headers.range) res.end(data.subarray(0, 3));
    else res.writeHead(206, { 'Content-Range': 'bytes 3-7/8' }).end(data.subarray(3));
  });
  await assert.rejects(get(), /received 3 bytes, expected 8/);
  assert.deepEqual(await readFile(await get()), data);
  assert.deepEqual(requests, [undefined, 'bytes=3-']);
  assert.deepEqual(await readdir(dir), [record.sha256]);
});

test('a server ignoring Range replaces the prefix, a corrupt prefix triggers a clean retry', async (t) => {
  for (const range of [true, false]) {
    const { get, path, requests } = await fixture(t, (req, res) => {
      if (range && req.headers.range) res.writeHead(206, { 'Content-Range': 'bytes 2-7/8' }).end(data.subarray(2));
      else res.end(data);
    });
    await writeFile(path + '.part', 'xx');
    assert.deepEqual(await readFile(await get()), data);
    assert.deepEqual(requests, range ? ['bytes=2-', undefined] : ['bytes=2-']);
  }
});

test('rejects bad status, redirects, false ranges, excess bytes and wrong hashes before publication', async (t) => {
  for (const [reply, message] of [
    [(res) => res.writeHead(404).end(), /HTTP 404/],
    [(res) => res.writeHead(302, { Location: '/elsewhere' }).end(), /fetch failed/],
    [(res) => res.writeHead(206, { 'Content-Range': 'bytes 1-7/8' }).end(data), /Content-Range/],
    [(res) => res.end('123456789'), /at most 8/],
    [(res) => res.end('12345678'), /SHA-256 mismatch/],
  ]) {
    const { get, path } = await fixture(t, (_, res) => reply(res));
    await writeFile(path + '.part', 'ab');
    await assert.rejects(get(), message);
    await assert.rejects(readFile(path), { code: 'ENOENT' });
  }
});

test('package server permits only GET and HEAD under its prefix without redirects', async (t) => {
  const { url, requests } = await fixture(t, (req, res) => {
    if (req.url === '/pkg/to') res.writeHead(302, { Location: '/forbidden' });
    res.end(data);
  });
  const request = packageFetch(url + 'pkg');
  assert.equal(await (await request(url + 'pkg/registries')).text(), 'abcdefgh');
  assert.equal((await request(url + 'pkg/files', { method: 'HEAD' })).status, 200);
  await assert.rejects(request(url + 'pkg/to'), /fetch failed/);
  await assert.rejects(request(url + 'pkg', { method: 'POST' }), /Only GET/);
  await assert.rejects(request(url + 'pkg-other'), /Only GET/);
  await assert.rejects(request('http://127.0.0.1:9/pkg'), /Only GET/);
  assert.equal(requests.length, 3);
});

test('CLI validates flags and exposes help without fetching', () => {
  const run = (...args) => spawnSync(process.execPath, ['packages/juliaw/bin/juliaw.mjs', ...args], { encoding: 'utf8' });
  assert.match(run('--help').stdout, /Usage: juliaw/);
  for (const [args, pattern] of [
    [['--distribution', 'constructor'], /Unknown distribution/],
    [['--dir'], /argument/], [['--dir='], /directory/],
    [['--mirror', 'file:bad'], /only http/], [['--pkg-server', 'http://example.invalid'], /HTTPS/],
    [['-e', 'exit()'], /Unknown option/],
  ]) {
    const { status, stderr } = run(...args);
    assert.equal(status, 1);
    assert.match(stderr, pattern);
    assert.doesNotMatch(stderr, /downloading/);
  }
});
