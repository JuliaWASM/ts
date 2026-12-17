import assert from 'node:assert/strict';
import { readFile, mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assetReader, readBounded, resolveDistribution, sha256 } from '../../packages/juliaw/browser/src/assets.mjs';
import { launchConfig, validateDescriptor, checkPackaging, JuliaError } from '../../packages/juliaw/browser/src/descriptor.mjs';
import { edgeBase, objectKey, validateRelease } from '../../packages/juliaw/browser/src/edge-layout.mjs';
import { route, selection, assetBase } from '../../packages/juliaw/browser/src/site.mjs';
import { singleRange } from '../../packages/juliaw/browser/src/range.mjs';
import { modulePrefix } from '../../packages/juliaw/bin/julia-distribution.mjs';
import { planRelease } from '../edge/plan.mjs';
import { listen } from '../serve.mjs';
import { createJulia } from '../../packages/juliaw/browser/src/session.mjs';
import { delivery, prepareDistribution } from '../../packages/juliaw/browser/src/kit.mjs';
import { FILE_OPS, guestFile } from '../../packages/juliaw/browser/src/guest-files.mjs';
import { MemFS } from '../../packages/juliaw/browser/host/memfs.mjs';

const sample = new URL('../../distributions/julia-repl/distribution.json', import.meta.url);
const descriptor = JSON.parse(await readFile(sample));
const base = 'http://127.0.0.1:8000/lab/';

test('delivery selection follows the module origin and preserves service worker boundaries', (t) => {
  const page = new URL(base);
  Object.defineProperty(globalThis, 'location', { configurable: true, value: page });
  t.after(() => Reflect.deleteProperty(globalThis, 'location'));
  const cdn = 'http://127.0.0.1:8001/browser/src/kit.mjs';
  const direct = delivery(cdn, page.origin, {});
  assert.equal(direct.scope.href, 'http://127.0.0.1:8001/browser/');
  assert.equal(direct.url, undefined);
  for (const options of [{ sw: './sw.js' }, { scope: '/' }, { assets: 'cache-only' }]) {
    assert.throws(() => delivery(cdn, page.origin, options), { code: 'contract' });
  }
  assert.equal(delivery(base + 'src/kit.mjs', page.origin, {}).url.href, base + 'juliaw-sw.js');
  assert.throws(() => delivery(base + 'src/kit.mjs', page.origin, { sw: cdn }), /on this origin/);
});

test('installed selection pins mirrors, policies, and release names', () => {
  const selected = selection();
  assert.equal(selected.pin.name, 'julia-repl');
  const path = new URL('packaging.json', assetBase(base, selected)).pathname.slice('/lab/'.length);
  assert.equal(route(path).file, 'packaging.json');
  assert.equal(route(path).mirror, 'https://wasm-dist.julialang.workers.dev/');
  assert.throws(() => selection({ assets: 'missing' }), { code: 'contract' });
  assert.throws(() => selection({ distribution: 'unknown' }), /Unknown distribution/);
  assert.throws(() => selection({ distribution: 'constructor' }), /Unknown distribution/);
  assert.throws(() => selection({ mirror: 'https://reader.example/' }), /allowlist/);
  for (const file of ['../asset', 'a/%2e%2e/b', 'a/b?q=1', 'https://outside.example/a', '']) {
    assert.equal(route(path.replace('packaging.json', file)), null);
  }
  assert.equal(route(path.replace('/0/online/', '/9/online/')), null);
  assert.equal(route(path.replace('/0/online/', '/0/any/')), null);
});

test('release metadata matches the catalogue and bounds each file', () => {
  const { pin } = selection();
  assert.equal(validateRelease(descriptor, pin), descriptor);
  for (const field of ['name', 'version']) {
    assert.throws(() => validateRelease(descriptor, { ...pin, [field]: 'other' }), /installed release/);
  }
  const large = structuredClone(descriptor);
  large.files[0].size += 1 << 30;
  large.totalBytes += 1 << 30;
  assert.throws(() => validateRelease(large, pin), /file limit/);
});

test('mirrors reject credentials, redirects via paths, queries, and insecure non-loopback origins', () => {
  for (const url of ['http://example.org/', 'https://user@example.org/', 'https://example.org/?',
    'https://example.org/#', '//example.org/', 'file:/image/']) assert.throws(() => edgeBase(url));
  assert.equal(edgeBase('http://127.0.0.1:8001/test'), 'http://127.0.0.1:8001/test/');
  assert.equal(edgeBase('http://[::1]:8001/'), 'http://[::1]:8001/');
  assert.equal(edgeBase('https://example.org/image'), 'https://example.org/image/');
});

test('closed, open, suffix, malformed and unsatisfiable ranges', () => {
  assert.deepEqual(singleRange('bytes=1-7', 5), { start: 1, end: 4 });
  assert.deepEqual(singleRange('bytes=1-', 5), { start: 1, end: 4 });
  assert.deepEqual(singleRange('bytes=-3', 5), { start: 2, end: 4 });
  assert.deepEqual(singleRange('bytes=-0', 5), { unsatisfiable: true });
  assert.deepEqual(singleRange('bytes=5-', 5), { unsatisfiable: true });
  assert.deepEqual(singleRange('bytes=90071992547409999999-', 5), { unsatisfiable: true });
  for (const invalid of ['bytes=-', 'items=1-2', 'bytes=3-2', 'bytes=0-1,2-3']) assert.equal(singleRange(invalid, 5), null);
});

test('descriptor rejects path traversal, unsupported contract, host bits and duplicate files', () => {
  for (const path of ['../carrier.wasm', 'dir\\carrier.wasm', '%2e%2e/asset.wasm', 'dir/asset.wasm?x']) {
    const d = structuredClone(descriptor);
    d.files[0].path = path;
    assert.throws(() => validateDescriptor(d), JuliaError);
  }
  assert.throws(() => validateDescriptor({ ...descriptor, hostContract: 99 }), { code: 'contract' });
  assert.throws(() => validateDescriptor({ ...descriptor, requires: descriptor.requires.filter((value) => value !== 'memory64') }), /requires memory64/);
  assert.throws(() => validateDescriptor({ ...descriptor, files: [...descriptor.files, descriptor.files[0]] }), /duplicate/);
  assert.throws(() => objectKey({ ...descriptor.files[0], role: 'constructor' }), { code: 'contract' });
  assert.throws(() => checkPackaging(descriptor, {}), { code: 'integrity' });
});

test('bounds decoded byte counts and verifies a pinned descriptor before parsing', async () => {
  await assert.rejects(readBounded(new Response('long'), { exact: 3 }), /more than the expected/);
  await assert.rejects(readBounded(new Response('x'), { exact: 3 }), /1 bytes, expected 3/);
  assert.equal(new TextDecoder().decode(await readBounded(new Response('abc'), { max: 3 })), 'abc');
  const data = await readFile(sample);
  const spec = { kind: 'pin', size: data.length, sha256: await sha256(data) };
  assert.equal((await resolveDistribution(spec, [base], { fetch: () => new Response(data) })).descriptor.name, 'julia-repl');
  data[0] = 0;
  await assert.rejects(resolveDistribution(spec, [base], { fetch: () => new Response(data) }), { code: 'integrity' });
});

test('a verified descriptor can boot with a mirror function alone', async () => {
  const spec = { kind: 'object', descriptor };
  await assert.rejects(resolveDistribution(spec, [], {}), /needs a mirror/);
  assert.equal((await resolveDistribution(spec, [], { hasHooks: true })).descriptor, descriptor);
});

test('direct assets fall back across mirrors and independently verify bytes', async () => {
  const data = new TextEncoder().encode('good');
  const file = { path: 'image.wasm', size: data.length, sha256: await sha256(data), role: 'code' };
  const assets = assetReader({ descriptor: { files: [file] }, sources: [
    { kind: 'base', url: base }, { kind: 'base', url: 'https://replica.example/' },
  ], fetch: (url) => new Response(url.hostname === 'replica.example' ? data : 'evil'), progress() {} });
  assert.deepEqual(await assets.bytes(file.path), data);
  assert.equal(assets.loaded, data.length);
  const bad = assetReader({ descriptor: { files: [file] }, sources: [{ kind: 'base', url: base }],
    fetch: () => new Response('evil'), progress() {} });
  await assert.rejects(bad.bytes(file.path), { code: 'integrity' });
});

test('only release sources reject redirects and partial responses with the right digest', async t => {
  const data = new Uint8Array([0]);
  const sha = await sha256(data);
  const server = await listen(async (req, res) => {
    const mode = req.url.split('/')[1];
    if (mode === 'redirect') return res.writeHead(302, { Location: '/complete' }).end();
    if (mode === 'partial') res.writeHead(206, { 'Content-Range': 'bytes 0-0/1' });
    res.end(mode === 'corrupt' ? new Uint8Array([1]) : mode === 'short' ? undefined : data);
  });
  t.after(() => server.close());
  for (const [kind, path] of [['base', `v1/releases/test/1/${sha}/distribution.json`], ['hook', `v1/sha256/${sha}.wasm`]]) {
    const file = { path, size: 1, sha256: sha };
    for (const release of [false, true]) {
      for (const mode of ['complete', 'redirect', 'partial', 'corrupt', 'short']) {
        const url = server.url + mode + '/';
        const source = kind === 'base' ? { kind, url, release } : { kind, index: 0, release };
        const assets = assetReader({ descriptor: { files: [file] }, sources: [source],
          resolve: () => ({ url: url + path }), fetch, progress() {} });
        const bytes = assets.bytes(path);
        if (mode === 'corrupt' || mode === 'short') await assert.rejects(bytes, { code: 'integrity' });
        else if (release && mode !== 'complete') await assert.rejects(bytes, { code: 'network' });
        else assert.deepEqual(await bytes, data);
      }
    }
  }
});

test('aborted asset request does not fall back or emit verified bytes', async () => {
  const abort = new AbortController();
  const data = new Uint8Array([0]);
  const file = { path: 'asset.wasm', size: 1, sha256: await sha256(data), role: 'data' };
  let fetched = 0;
  const assets = assetReader({ descriptor: { files: [file] }, sources: [{ kind: 'base', url: base }],
    fetch() { fetched++; return new Response(data); }, progress() {}, signal: abort.signal });
  abort.abort();
  await assert.rejects(assets.bytes(file.path), { name: 'AbortError' });
  assert.equal(fetched, 0);
});

test('module prefixes and descriptor contracts preserve both pointer widths', () => {
  for (const [flag, target] of [[0, 'wasm32-wasip1'], [4, 'wasm64-wasip1']]) {
    const prefix = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, flag, 1]);
    assert.equal(modulePrefix(prefix).memory.is64, flag === 4);
    const requires = flag === 4 ? descriptor.requires : descriptor.requires.filter((feature) => !['memory64', 'table64'].includes(feature));
    assert.equal(validateDescriptor({ ...descriptor, target, requires }).target, target);
  }
});

test('edge planner rejects unknown names, stale pins, and symlinked inputs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'juliaw-test-'));
  try {
    const stage = join(dir, 'stage');
    const approved = join(dir, 'approved.json');
    await mkdir(join(stage, 'julia-repl'), { recursive: true });
    const options = { stage, approved, base, bucket: 'frozen-check' };
    await writeFile(approved, JSON.stringify({ unknown: {} }));
    await assert.rejects(planRelease(options), /public allowlist/);
    const pin = selection().pin;
    await writeFile(approved, JSON.stringify({ 'julia-repl': { ...pin, sha256: '0'.repeat(64), url: undefined } }));
    const bytes = await readFile(sample);
    const file = join(stage, 'julia-repl/distribution.json');
    await writeFile(file, bytes);
    await assert.rejects(planRelease(options), /catalogue pin/);
    await rm(file);
    await writeFile(approved, JSON.stringify({ 'julia-repl': pin }));
    const outside = join(dir, 'outside.json');
    await writeFile(outside, bytes);
    await symlink(outside, file);
    await assert.rejects(planRelease(options), /Unsafe input path/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('initial and queued worker transfers crash and settle the session on DataCloneError', async () => {
  for (const kind of ['initial', 'queued']) {
    let terminated = false;
    const stream = new ReadableStream();
    const lock = stream.getReader();
    const buffer = new ArrayBuffer(8);
    const worker = {
      postMessage(message, transfer) { structuredClone(message, { transfer }); },
      terminate() { terminated = true; },
    };
    const session = createJulia({ distribution: 'https://reader.example/distribution.json', worker: () => worker,
      files: kind === 'initial' ? { '/input': stream } : undefined });
    try {
      if (kind === 'queued') {
        await session.stdin.write(buffer, { transfer: true });
        structuredClone(buffer, { transfer: [buffer] });
      }
      let crash;
      session.on('crash', (error) => { crash = error; });
      await assert.rejects(session.boot(), { name: 'JuliaError', code: 'worker', stage: 'boot' });
      assert.equal(session.state, 'ended');
      const end = await session.done;
      assert.deepEqual(end, { kind: 'crash', error: crash });
      assert(terminated);
    } finally {
      lock.releaseLock();
      await session.terminate();
    }
  }
});

test('the default worker at the document root requires an explicit root scope', async (t) => {
  for (const [object, key, value] of [
    [globalThis, 'location', { href: 'http://127.0.0.1/', origin: 'http://127.0.0.1' }],
    [globalThis, 'isSecureContext', true],
    [navigator, 'serviceWorker', {}],
  ]) {
    Object.defineProperty(object, key, { configurable: true, value });
    t.after(() => Reflect.deleteProperty(object, key));
  }
  await assert.rejects(prepareDistribution(), { code: 'contract', message: /explicit.*root scope/i });
});

test('server protocol 1 validates its page, port and image-keyed persistent seed', () => {
  const d = structuredClone(descriptor);
  d.name = 'echo';
  d.launch = { args: ['julia', '/echo.jl'], home: { path: '/user', temporary: '/tmp', seed: '/depot' } };
  d.protocols = { server: 1 };
  d.features = { server: { page: 'echo.html', port: 8080 } };
  const page = { path: 'echo.html', size: 2, sha256: '0'.repeat(64), role: 'frontend' };
  d.files.push(page);
  d.totalBytes += page.size;
  validateDescriptor(d);
  assert.equal(objectKey(page).type, 'text/html');
  assert.equal(objectKey({ ...page, path: 'echo.mjs' }).type, 'text/javascript');
  assert.throws(() => objectKey({ ...page, path: 'echo.exe' }));
  assert.deepEqual(launchConfig(d).persist, []);
  const config = launchConfig(d, { home: { kind: 'indexeddb', name: 'echo' } });
  assert.deepEqual(config.persist[0].seed, { path: '/depot', name: '.image-' + d.image.code.sha256 });
  for (const port of [0, -1, 65536, 1.5, '80']) {
    assert.throws(() => validateDescriptor({ ...d, features: { server: { ...d.features.server, port } } }));
  }
  assert.throws(() => validateDescriptor({ ...d, protocols: { server: 2 } }));
  assert.throws(() => validateDescriptor({ ...d, features: {} }));
  d.launch.home.seed = '/invalid/../path';
  assert.throws(() => validateDescriptor(d), /seed/);
  d.launch.home.seed = '/depot';
  d.features.server.page = 'missing.html';
  assert.throws(() => validateDescriptor(d), /server/);
});

test('session routes HTTP and WebSocket over the guest relay and closes both on termination', async () => {
  const endpoint = { family: 'inet', address: '127.0.0.1', port: 8001 };
  const encoder = new TextEncoder();
  const worker = new EventTarget();
  worker.terminate = () => {};
  const reply = data => queueMicrotask(() => {
    const event = new MessageEvent('message', { data });
    worker.onmessage(event);
    worker.dispatchEvent(event);
  });
  worker.postMessage = ({ type, op, id, port, bytes }) => {
    const send = (op, data) => reply({ type, id, op, ...data });
    if (type === 'boot') {
      reply({ type: 'described', descriptor: { features: { server: { port: endpoint.port } } }, richDisplay: null });
      reply({ type: 'started', times: {}, downloaded: 0, cached: 0, persistent: [] });
    } else if (op === 'connect') {
      assert.equal(port, endpoint.port);
      send('connected', { local: endpoint, remote: endpoint });
    } else if (op === 'data') {
      const header = new TextDecoder().decode(bytes);
      if (header.startsWith('GET /echo?q=1 ')) {
        send('data', { bytes: encoder.encode('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nOK') });
        send('close');
      } else {
        assert.match(header, /^GET \/socket HTTP/);
        send('data', { bytes: encoder.encode('HTTP/1.1 101 Switching Protocols\r\n\r\n') });
        send('data', { bytes: Uint8Array.of(129, 2, 79, 75) });
      }
    }
  };
  const session = createJulia({ distribution: base + 'distribution.json', worker: () => worker });
  assert.throws(() => session.server(), /running server/);
  await session.boot();
  const server = session.server({ socketPath: () => '/socket' });
  assert.equal(await (await server.fetch(new URL('/echo?q=1', base))).text(), 'OK');
  const ws = new server.WebSocket('ws://127.0.0.1/');
  assert.equal(await new Promise(resolve => { ws.onmessage = event => resolve(event.data); }), 'OK');
  await session.terminate();
  assert.equal(ws.readyState, ws.CLOSED);
  await assert.rejects(server.fetch(base), /ended/);
});

test('loopback fetch honours cancellation before and during connect', async () => {
  const { loopbackFetch } = await import('../../packages/juliaw/browser/src/loopback-http.mjs');
  let connects = 0, writes = 0, closes = 0;
  const connect = async callbacks => {
    connects++;
    return {
      write(bytes) {
        writes++;
        callbacks.ondata(new TextEncoder().encode('HTTP/1.1 200 OK\r\n\r\n'));
        callbacks.onend();
        return bytes.length;
      },
      close() { closes++; callbacks.onclose(); },
    };
  };
  await assert.rejects(loopbackFetch(connect, base, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(connects, 0);
  const controller = new AbortController();
  const response = loopbackFetch(connect, base, { signal: controller.signal });
  controller.abort(new Error('cancelled'));
  await assert.rejects(response, controller.signal.reason);
  assert.deepEqual([connects, writes, closes], [1, 0, 1]);
});

test('loopback HTTP rejects truncated bodies and checks the final chunk and trailers', async () => {
  const { loopbackFetch } = await import('../../packages/juliaw/browser/src/loopback-http.mjs');
  const read = (header, body, method = 'GET', status = '200 OK') => loopbackFetch(async callbacks => ({
    write(bytes) {
      callbacks.ondata(new TextEncoder().encode(`HTTP/1.1 ${status}\r\n${header}\r\n\r\n${body}`));
      callbacks.onclose();
      return bytes.length;
    },
  }), base, { method }).then(r => r.text());
  const length = 'Content-Length: 5', chunked = 'Transfer-Encoding: chunked';
  assert.equal(await read(length, '', 'HEAD'), '');
  assert.equal(await read(length, '', 'GET', '304 Not Modified'), '');
  assert.equal(await read(length, 'hello'), 'hello');
  assert.equal(await read(chunked, '2;ext=x\r\nOK\r\n0\r\nX-End: yes\r\n\r\n'), 'OK');
  await assert.rejects(read(length, 'OK'), TypeError);
  for (const body of ['', '2', '5\r\nOK', '2\r\nOKxx0\r\n\r\n', '2\r\nOK\r\n', '0\r\n', '0\r\nTrailer: x\r\n', 'z\r\n\r\n']) {
    await assert.rejects(read(chunked, body), TypeError, JSON.stringify(body));
  }
});

test('closing a connecting socket suppresses late connections and upgrades', async () => {
  const { makeLoopbackWebSocket } = await import('../../packages/juliaw/browser/src/loopback-http.mjs');
  for (const connected of [false, true]) {
    const events = [];
    let relay, writes = 0, closes = 0;
    const Socket = makeLoopbackWebSocket(async callbacks => {
      relay = callbacks;
      return {
        write(bytes) { writes++; return bytes.length; },
        close() { closes++; relay.onclose(); },
      };
    }, () => '/socket');
    const socket = new Socket('ws://127.0.0.1/');
    for (const type of ['open', 'message', 'close']) socket.addEventListener(type, () => events.push(type));
    if (connected) await Promise.resolve();
    socket.close();
    await Promise.resolve();
    relay.ondata(new TextEncoder().encode('HTTP/1.1 101 Switching Protocols\r\n\r\n'));
    relay.ondata(Uint8Array.of(129, 2, 79, 75));
    relay.onend();
    await Promise.resolve();
    assert.deepEqual(events, ['close']);
    assert.equal(socket.readyState, socket.CLOSED);
    assert.equal(writes, Number(connected));
    assert.equal(closes, 1);
  }
});

test('guest file changes keep data when they fail and stop at mount points and protected entries', () => {
  const fs = new MemFS();
  let full = false;
  const store = { dev: 2, ino: 2, allocIno() { return this.ino++; },
    reserve() { if (full) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); } };
  fs.mount('/home/web', fs.makeDir(0o755, 2, 1), new Proxy(store, { get: (o, k) => k in o ? o[k] : () => {} }));
  const op = (m) => guestFile(fs, { id: 1, ...m });
  const text = (path) => new TextDecoder().decode(op({ op: 'read', path }));

  op({ op: 'write', path: '/home/web/w/a.jl', data: 'old' });
  full = true;
  assert.throws(() => op({ op: 'write', path: '/home/web/w/a.jl', data: 'new' }), { code: 'ENOSPC' });
  full = false;
  assert.equal(text('/home/web/w/a.jl'), 'old');
  assert.deepEqual(op({ op: 'readdir', path: '/home/web/w' }), [['a.jl', 'file']]);
  op({ op: 'write', path: '/home/web/w/a.jl', data: 'new' });
  assert.equal(text('/home/web/w/a.jl'), 'new');

  assert.throws(() => op({ op: 'remove', path: '/home' }), { code: 'EBUSY' });
  assert.throws(() => op({ op: 'remove', path: '/home/web' }), { code: 'EBUSY' });
  assert.equal(text('/home/web/w/a.jl'), 'new');
  op({ op: 'write', path: '/tmp/x/kept', data: new Uint8Array([1, 2]) });
  fs.protect('/tmp/x/kept');
  op({ op: 'write', path: '/tmp/y', data: '' });
  assert.throws(() => op({ op: 'remove', path: '/tmp' }), { code: 'EROFS' });
  assert.equal(op({ op: 'stat', path: '/tmp/y' }).type, 'file');

  op({ op: 'remove', path: '/home/web/w' });
  assert.equal(op({ op: 'stat', path: '/home/web/w' }), null);
  assert.equal(op({ op: 'readdir', path: '/tmp/y' }), null);
  op({ op: 'remove', path: '/no/such/path' });
  assert.equal(FILE_OPS.write({ path: '/a/../b', data: '' }), false);
});
