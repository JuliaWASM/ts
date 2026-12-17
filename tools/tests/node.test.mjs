import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { cacheObject, distribution } from '../../packages/juliaw/node/cache.mjs';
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

test('refuses writable, foreign and symlinked cache directories before fetching', async (t) => {
  const { dir, requests, url } = await fixture(t, (_, res) => res.writeHead(404).end());
  const load = (path) => distribution({ dir: path, name: 'julia-repl', mirror: url });
  for (const component of ['', 'objects', 'home']) {
    const root = await mkdtemp(join(dir, 'cache-'));
    const path = join(root, component);
    await mkdir(path, { recursive: true });
    for (const mode of [0o720, 0o702, 0o777]) {
      await chmod(path, mode);
      await assert.rejects(load(root), /Unsafe cache directory/);
    }
    await rm(path, { recursive: true });
    await symlink(dir, path);
    await assert.rejects(load(root), /Unsafe cache directory/);
  }
  const uid = process.geteuid();
  t.mock.method(process, 'geteuid', () => uid + 1);
  await assert.rejects(load(dir), /Unsafe cache directory/);
  assert.equal(requests.length, 0);
});

test('creates private cache components including missing parents', async (t) => {
  const { dir, url } = await fixture(t, (_, res) => res.writeHead(404).end());
  const root = join(dir, 'parent', 'cache');
  await assert.rejects(distribution({ dir: root, name: 'julia-repl', mirror: url }), /HTTP 404/);
  for (const path of [join(dir, 'parent'), root, join(root, 'objects'), join(root, 'home')])
    assert.equal((await stat(path)).mode & 0o777, 0o700);
});

test('refuses redirected or non-regular objects and partial downloads', async (t) => {
  const { dir, path, requests, get } = await fixture(t, (_, res) => res.end(data));
  const target = join(dir, 'target');
  await writeFile(target, data);
  for (const entry of [path, path + '.part']) {
    await symlink(target, entry);
    await assert.rejects(get(), /Unsafe cache file/);
    await rm(entry);
    await mkdir(entry);
    await assert.rejects(get(), /Unsafe cache file/);
    await rm(entry, { recursive: true });
  }
  assert.equal(requests.length, 0);
});

test('uses the verified bytes even if the object is replaced before unpacking', async (t) => {
  const { path, get, requests } = await fixture(t, (_, res) => res.end(data));
  const cold = await get();
  const hit = await get();
  await writeFile(path + '.new', 'replaced');
  await rename(path + '.new', path);
  for (const result of [cold, hit]) assert.deepEqual(result, data);
  assert.equal(requests.length, 1);
});

test('rechecks size and SHA-256 on disk, with no request on a verified hit', async (t) => {
  const { get, path, requests } = await fixture(t, (_, res) => res.end(data));
  assert.deepEqual(await get(), data);
  assert.deepEqual(await get(), data);
  assert.equal(requests.length, 1);
  for (const bad of [Buffer.alloc(data.length), data.subarray(0, 3)]) {
    await writeFile(path, bad);
    assert.deepEqual(await get(), data);
    assert.deepEqual(await readFile(path), data);
  }
  assert.equal(requests.length, 3);
});

test('resumes a short transfer with Range and verifies the entire result', async (t) => {
  const { get, requests, dir } = await fixture(t, (req, res) => {
    if (!req.headers.range) res.end(data.subarray(0, 3));
    else res.writeHead(206, { 'Content-Range': 'bytes 3-7/8' }).end(data.subarray(3));
  });
  await assert.rejects(get(), /received 3 bytes, expected 8/);
  assert.deepEqual(await get(), data);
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
    assert.deepEqual(await get(), data);
    assert.deepEqual(requests, range ? ['bytes=2-', undefined] : ['bytes=2-']);
  }
});

test('retries once from zero if a mirror rejects or misreports the range', async (t) => {
  for (const status of [416, 206]) {
    const { get, path, requests } = await fixture(t, (req, res) => {
      if (req.headers.range) res.writeHead(status, { 'Content-Range': 'bytes 1-7/8' }).end();
      else res.end(data);
    });
    await writeFile(path + '.part', 'ab');
    assert.deepEqual(await get(), data);
    assert.deepEqual(requests, ['bytes=2-', undefined]);
    await assert.rejects(readFile(path + '.part'), { code: 'ENOENT' });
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

const plain = Buffer.from('abcdefgh'.repeat(8192));
const zipped = gzipSync(plain);
const object = { sha256: digest(plain), size: plain.length };

async function gzipFixture(t, respond) {
  const calls = [];
  const { dir, url } = await fixture(t, (req, res) => {
    calls.push([req.url, req.headers.range]);
    respond(req, res);
  });
  const path = join(dir, object.sha256);
  const get = (signal) => cacheObject(dir, url + 'object', object, { gzip: true, signal });
  return { dir, path, calls, get };
}

test('one direct gzip GET populates the decoded cache shared with identity clients', async (t) => {
  const { dir, path, calls, get } = await gzipFixture(t, (_, res) => res.end(zipped));
  assert.deepEqual(await get(), plain);
  assert.deepEqual(await readFile(path), plain);
  assert.deepEqual(await get(), plain);
  assert.deepEqual(calls, [['/object.gz', undefined]]);
  assert.deepEqual(await readdir(dir), [object.sha256]);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test('interruption preserves a compressed prefix and resumes at its wire offset', async (t) => {
  const controller = new AbortController();
  const { dir, path, calls, get } = await gzipFixture(t, (req, res) => {
    if (!req.headers.range) {
      res.writeHead(200, { 'Content-Length': zipped.length });
      res.write(zipped.subarray(0, 27));
    } else res.writeHead(206, { 'Content-Length': zipped.length - 27,
      'Content-Range': `bytes 27-${zipped.length - 1}/${zipped.length}` }).end(zipped.subarray(27));
  });
  const pending = assert.rejects(get(controller.signal), error => error.cause?.name === 'AbortError');
  await t.waitFor(async () => (await stat(path + '.gz.part')).size === 27);
  controller.abort();
  await pending;
  assert.deepEqual(await readFile(path + '.gz.part'), zipped.subarray(0, 27));
  assert.deepEqual(await get(), plain);
  assert.deepEqual(calls, [['/object.gz', undefined], ['/object.gz', 'bytes=27-']]);
  assert.deepEqual(await readdir(dir), [object.sha256]);
});

test('a range at EOF recovers a complete gzip prefix only after decoded verification', async (t) => {
  for (const prefix of [zipped, gzipSync(Buffer.alloc(plain.length)), zipped.subarray(0, -4)]) {
    const { dir, path, calls, get } = await gzipFixture(t, (req, res) => {
      if (req.url.endsWith('.gz')) res.writeHead(416, { 'Content-Range': `bytes */${prefix.length}` }).end();
      else res.end(plain);
    });
    await writeFile(path + '.gz.part', prefix);
    assert.deepEqual(await get(), plain);
    const expected = [['/object.gz', `bytes=${prefix.length}-`]];
    if (prefix !== zipped) expected.push(['/object', undefined]);
    assert.deepEqual(calls, expected);
    assert.deepEqual(await readFile(path), plain);
    assert.deepEqual(await readdir(dir), [object.sha256]);
  }
});

test('missing or invalid gzip falls back to a resumable identity GET', async (t) => {
  for (const reply of [
    res => res.writeHead(404).end(),
    res => res.end('bad gzip'),
    res => res.end(zipped.subarray(0, -4)),
    res => res.end(gzipSync(Buffer.alloc(plain.length))),
    res => res.end(gzipSync(Buffer.alloc(plain.length + 1))),
    res => res.end(gzipSync(plain.subarray(1))),
    res => res.writeHead(206, { 'Content-Range': 'bytes 1-3/4', 'Content-Length': 3 }).end('bad'),
    res => res.writeHead(416).end(),
  ]) {
    const { dir, path, calls, get } = await gzipFixture(t, (req, res) => {
      if (req.url.endsWith('.gz')) return reply(res);
      res.writeHead(206, { 'Content-Range': `bytes 8-${plain.length - 1}/${plain.length}` }).end(plain.subarray(8));
    });
    await writeFile(path + '.part', plain.subarray(0, 8));
    await writeFile(path + '.gz.part', zipped.subarray(0, 5));
    assert.deepEqual(await get(), plain);
    assert.deepEqual(calls, [['/object.gz', 'bytes=5-'], ['/object', 'bytes=8-']]);
    assert.deepEqual(await readdir(dir), [object.sha256]);
  }
});

test('a full gzip response replaces a stale prefix and unsafe prefixes are refused', async (t) => {
  const { path, calls, get } = await gzipFixture(t, (_, res) => res.end(zipped));
  await symlink(path, path + '.gz.part');
  await assert.rejects(get(), /Unsafe cache file/);
  await rm(path + '.gz.part');
  await writeFile(path + '.gz.part', 'stale');
  assert.deepEqual(await get(), plain);
  assert.deepEqual(calls, [['/object.gz', 'bytes=5-']]);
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

test('signals during a pending download preserve the signal status', async (t) => {
  for (const [name, status] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) {
    const { dir, url } = await fixture(t, () => child.kill(name));
    const child = spawn(process.execPath, ['packages/juliaw/bin/juliaw.mjs', '--dir', dir, '--mirror', url],
      { timeout: 5000, killSignal: 'SIGKILL' });
    assert.deepEqual(await once(child, 'exit'), [status, null]);
  }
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
