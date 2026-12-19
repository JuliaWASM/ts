import { Worker } from 'node:worker_threads';
import { manifestIdentityBytes } from '../../packages/juliaw/browser/host/image-data.mjs';
import { compileImage } from '../../packages/juliaw/browser/host/image-data-web.mjs';
import { boot } from '../../packages/juliaw/browser/host/web-run.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CACHE_KEY, assetReader, canStageImage, readBounded, resolveDistribution, sha256, withImageStaging } from '../../packages/juliaw/browser/src/assets.mjs';
import { HOST_REQUIRES, launchConfig, validateDescriptor, checkPackaging, JuliaError } from '../../packages/juliaw/browser/src/descriptor.mjs';
import { edgeBase, objectKey, validateRelease } from '../../packages/juliaw/browser/src/edge-layout.mjs';
import { route, selection, assetBase } from '../../packages/juliaw/browser/src/site.mjs';
import { singleRange } from '../../packages/juliaw/browser/src/range.mjs';
import { modulePrefix } from '../../packages/juliaw/bin/julia-distribution.mjs';
import { planRelease } from '../edge/plan.mjs';
import { listen } from '../serve.mjs';
import { createJulia } from '../../packages/juliaw/browser/src/session.mjs';
import { delivery, prepareDistribution } from '../../packages/juliaw/browser/src/kit.mjs';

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
  const seen = [];
  const assets = assetReader({ descriptor: { files: [file] }, sources: [
    { kind: 'base', url: base }, { kind: 'base', url: 'https://replica.example/' },
  ], fetch: (url) => new Response(url.hostname === 'replica.example' ? data : 'evil'), progress: ({ loaded, received }) => seen.push([loaded, received[file.path]]) });
  assert.deepEqual(await assets.bytes(file.path), data);
  assert.equal(assets.loaded, data.length);
  assert.deepEqual(seen, [[4, 4], [0, 0], [4, 4]]);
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

test('a worker that fails after its modules loaded is not reported as a script that did not load', async () => {
  for (const [messages, stage, text] of [[[], 'load', /failed to load/], [[{ type: 'loaded' }], 'start', /worker failed$/],
    [[{ type: 'loaded' }, { type: 'started', times: {}, downloaded: 0, cached: 0, persistent: [] }], 'run', /worker failed$/]]) {
    const worker = { postMessage() {}, terminate() {} };
    const session = createJulia({ distribution: 'https://reader.example/distribution.json', worker: () => worker });
    session.boot().catch(() => {});
    for (const data of messages) worker.onmessage({ data });
    worker.onerror({});
    const { error } = await session.done;
    assert.deepEqual([error.code, error.stage], ['worker', stage]);
    assert.match(error.message, text);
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

test('staging requires a known length, engine support and room for whole carriers', () => {
  const engine = { InternalError: Error };
  const p = { code: { size: 12 }, carriers: { a: { size: 30 } }, chunks: { x: { file: 'a', length: 4 } } };
  assert.equal(canStageImage(p, 30, engine), true);
  assert.equal(canStageImage(p, 30, {}), false);
  for (const budget of [29, 0, undefined, Infinity]) assert.equal(canStageImage(p, budget, engine), false);
  for (const size of [undefined, 0, -1, NaN, 1.5, 2 ** 53])
    assert.equal(canStageImage({ ...p, code: { size } }, 30, engine), false);
});

async function splitFixture() {
  const parts = [Uint8Array.of(1, 2, 3), Uint8Array.of(4, 5), Uint8Array.of(6), Uint8Array.of(7), Uint8Array.of(8)];
  const chunks = await Promise.all(parts.map(async (part, i) => {
    const hash = await sha256(part);
    return { name: `${i}.${hash}.bin`, sha256: hash, size: part.length };
  }));
  const manifest = { version: 2, initial_pages: 1, chunks,
    extents: [{ offset: 0, length: 2 }, { offset: 1, length: 3 }, { offset: 3, length: 3 }] };
  const marker = Buffer.from(await sha256(manifestIdentityBytes(manifest)), 'hex');
  const bytes = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 0, 49, 16, ...Buffer.from('julia.image_data'), ...marker,
    5, 3, 1, 0, 1, 7, 10, 1, 6, ...Buffer.from('memory'), 2, 0);
  manifest.code = { size: bytes.length, sha256: await sha256(bytes) };
  const response = (body = bytes) => new Response(body, {
    headers: { 'Content-Type': 'application/wasm', 'Content-Length': '1' },
  });
  const read = ({ name }) => parts[parseInt(name)];
  const pinned = { ...manifest.code };
  const compile = (staging, body, fetch, expectedCode = pinned) => compileImage(response(body), base + 'a.wasm',
    Promise.resolve(manifest), true, new AbortController().signal, fetch, undefined, false, staging, expectedCode);
  return { bytes, manifest, read, response, compile };
}

async function packagedFailure(t, { budget, wrongHash = false, guest, lostData = Boolean(guest), stages = [], lostCode = false, noMemory = false }) {
  const { bytes, manifest, read } = await splitFixture();
  const objects = new Map();
  async function file(path, role, value) {
    const data = value instanceof Uint8Array ? value : new TextEncoder().encode(JSON.stringify(value));
    objects.set(base + path, data);
    return { path, role, size: data.length, sha256: await sha256(data) };
  }
  const cut = lostCode ? bytes.length - 4 : bytes.length;
  const code = await file('code', 'code', bytes.subarray(0, cut));
  const rest = lostCode && await file('rest', 'code', bytes.subarray(cut));
  const data = await file('data', 'data', Buffer.concat(manifest.chunks.map(read)));
  const image = { format: 'split-packaged/1', module: 'a.wasm', manifest: 'a.wasm.data.json', packaging: 'packaging.json',
    code: { size: bytes.length, sha256: wrongHash ? '0'.repeat(64) : await sha256(bytes) } };
  let offset = 0;
  const chunks = {};
  for (const { name, size } of manifest.chunks) {
    chunks[name] = { file: 'data', offset, length: size };
    offset += size;
  }
  const packaging = { version: 1, module: image.module, manifest: image.manifest, carriers: { code, data, ...(rest && { rest }) }, chunks,
    code: { ...image.code, pieces: [{ file: 'code', offset: 0, length: cut }, ...(rest ? [{ file: 'rest', offset: 0, length: rest.size }] : [])] }, fs: { parts: [], files: [] } };
  const files = [code, data, ...(rest ? [rest] : []), await file(image.manifest, 'manifest', manifest), await file(image.packaging, 'packaging', packaging)];
  const pin = await file('distribution.json', null, {
    schema: descriptor.schema, name: 'fixture', version: '1', hostContract: 1, target: 'wasm32-wasip1',
    julia: { version: '1' }, requires: HOST_REQUIRES, memory: { initialPages: 1, maximumPages: null },
    launch: { args: [] }, files, totalBytes: files.reduce((n, f) => n + f.size, 0), image,
  });
  if (lostData) objects.delete(base + data.path);
  if (lostCode) objects.delete(base + rest.path);
  if (noMemory) objects.set('refuse memory', true);
  const worker = new Worker(new URL('./session-worker.mjs', import.meta.url), { workerData: objects });
  t.after(() => worker.terminate());
  const crash = new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('message', message => {
      if (message.type === 'stage') stages.push(message);
      if (message.type === 'crash') resolve(message.error);
    });
  });
  worker.postMessage({ type: 'boot', spec: { kind: 'pin', size: pin.size, sha256: pin.sha256 },
    hooks: 0, sources: [{ kind: 'base', url: base }], options: { cache: false, imageStagingBytes: budget,
      files: guest ? { '/input': guest } : {} } }, guest ? [guest] : []);
  return crash;
}

test('packaged code must match the pinned digest in both loading modes', { timeout: 5000 }, async t => {
  for (const budget of [40, 0]) {
    const failure = await packagedFailure(t, { budget, wrongHash: true });
    assert.match(failure.message, /SHA-256 mismatch/);
    assert.equal(failure.stage, 'compile');
  }
});

test('a code file lost during streaming compilation is reported as the download error it is', { timeout: 5000 }, async t => {
  for (const budget of [60, 0]) {
    const failure = await packagedFailure(t, { budget, lostCode: true });
    assert.deepEqual([failure.code, failure.stage, failure.path], ['network', 'fetch', 'rest']);
  }
});

test('startup stages name the image files first and placement only once memory exists', { timeout: 5000 }, async t => {
  for (const budget of [40, 0]) {
    const stages = [];
    const failure = await packagedFailure(t, { budget, stages });
    assert.match(failure.message, /no _start function/);
    assert.deepEqual(stages.map(({ stage }) => stage), ['fetch', 'instantiate', 'place']);
    assert.equal(failure.stage, 'place');
    assert.deepEqual(stages[0].files.map(({ path, stored }) => [path, stored]),
      [['packaging.json', false], ['a.wasm.data.json', false], ['code', false], ['data', false]]);
    assert(stages[0].files.every(({ size }) => size > 0));
    const early = [];
    await packagedFailure(t, { budget, stages: early, wrongHash: true });
    assert.deepEqual(early.map(({ stage }) => stage), ['fetch']);
  }
});

test('memory refused for a compiled image is a failure to instantiate it', { timeout: 5000 }, async t => {
  for (const budget of [40, 0]) {
    const stages = [];
    const failure = await packagedFailure(t, { budget, stages, noMemory: true });
    assert.match(failure.message, /Out of memory/);
    assert.deepEqual([failure.code, failure.stage], ['julia', 'instantiate']);
    assert.deepEqual(stages.map(({ stage }) => stage), ['fetch', 'instantiate']);
  }
});

test('a session relays well-formed startup stages and refuses malformed ones', async () => {
  const worker = { postMessage() {}, terminate() {} };
  const open = () => {
    const session = createJulia({ distribution: 'https://reader.example/distribution.json', worker: () => worker });
    const seen = [];
    session.on('stage', (value) => seen.push(value));
    session.boot().catch(() => {});
    return { session, seen };
  };
  const files = [{ path: 'code', size: 1, stored: true }];
  const { session, seen } = open();
  const progress = { phase: 'fetch', loaded: 3, total: 4, cached: 1, received: { code: 2 } };
  session.on('progress', (value) => seen.push(value));
  worker.onmessage({ data: { type: 'progress', ...progress } });
  assert.deepEqual(seen.splice(0), [progress]);
  worker.onmessage({ data: { type: 'stage', stage: 'fetch', files } });
  worker.onmessage({ data: { type: 'stage', stage: 'instantiate' } });
  worker.onmessage({ data: { type: 'stage', stage: 'place' } });
  assert.deepEqual(seen, [{ stage: 'fetch', files }, { stage: 'instantiate' }, { stage: 'place' }]);
  await session.terminate();
  for (const bad of [{}, { stage: 'other' }, { stage: 'fetch' }, { stage: 'fetch', files: [{ path: 'code', size: -1, stored: true }] },
    { stage: 'fetch', files: [{ path: 'code', size: 1 }] }, { ...progress, received: { code: -1 } }]) {
    const { session, seen } = open();
    worker.onmessage({ data: { type: bad.received ? 'progress' : 'stage', ...bad } });
    assert.equal((await session.done).error.code, 'protocol');
    assert.deepEqual(seen, []);
  }
});

test('out-of-order data is verified and placed synchronously in extent order', async () => {
  const { read, compile } = await splitFixture();
  const first = Promise.withResolvers();
  let requests = 0;
  const image = await compile({ read(chunk) {
    requests++;
    if (chunk.name.startsWith('0.')) return first.promise;
    if (requests === 5) first.resolve(Uint8Array.of(1, 2, 3));
    return read(chunk);
  } });
  const instance = await WebAssembly.instantiate(image.module);
  const data = image.imageData.forInstance();
  assert.equal(data.initialize(instance), undefined);
  assert.deepEqual([...new Uint8Array(instance.exports.memory.buffer, 0, 6)], [1, 3, 4, 6, 7, 8]);
  data.cancel();
});

test('unknown package length uses streaming, with both data and code checks intact', async () => {
  const { bytes, manifest, read, compile } = await splitFixture();
  const image = await compile({ read: assert.fail }, bytes, async url =>
    new Response(read({ name: url.pathname.split('/').pop() })), null);
  const instance = await WebAssembly.instantiate(image.module);
  await image.imageData.forInstance().initialize(instance);
  assert.deepEqual([...new Uint8Array(instance.exports.memory.buffer, 0, 6)], [1, 3, 4, 6, 7, 8]);
  const staging = { read };
  await assert.rejects(compile({ ...staging, read: c => new Uint8Array(c.size) }), /SHA-256 mismatch/);
  await assert.rejects(compile({ ...staging, read: () => new Uint8Array(4) }), /expected 3 bytes/);
  await assert.rejects(compile(staging, Uint8Array.of(...bytes, 0)), /expected .* bytes/);
  await assert.rejects(compile(staging, bytes.slice(0, -1)), /expected .* bytes/);
  const changed = bytes.slice();
  changed[bytes.length - 4] ^= 1;
  await assert.rejects(compile(staging, changed), /SHA-256 mismatch/);
  manifest.code.sha256 = '0'.repeat(64);
  await assert.rejects(compile(staging), /SHA-256 mismatch/);
  manifest.extents[0].offset++;
  await assert.rejects(compile({ ...staging, read: assert.fail }), /does not match/);
});

test('first lane failure interrupts sibling reads and blocks later requests', async () => {
  const { manifest, response } = await splitFixture();
  const startup = new AbortController();
  const reason = new Error('interrupted download');
  const fail = Promise.withResolvers();
  let requests = 0, cancelled = 0;
  const staging = { read(chunk) {
    requests++;
    if (requests === 1) return fail.promise;
    if (requests === 4) fail.reject(reason);
    const body = new ReadableStream({ cancel() { cancelled++; } });
    return readBounded(new Response(body), { exact: chunk.size, signal: startup.signal });
  } };
  const fetchAsset = async url => String(url).endsWith('.json') ? Response.json(manifest) : response();
  await assert.rejects(boot({ module: base + 'a.wasm' }, () => {}, { fetchAsset, staging, expectedCode: manifest.code,
    signal: startup.signal, onImageError: error => startup.abort(error) }),
    error => error === reason);
  assert.equal(startup.signal.reason, reason);
  assert.equal(requests, 4);
  assert.equal(cancelled, 3);
});

test('cache misses and corrupt entries recover through the bounded verified reader', async t => {
  const part = Uint8Array.of(42);
  const file = { path: 'input.wasm', size: 1, sha256: await sha256(part) };
  let stored, downloads = 0, deletes = 0;
  const cache = {
    match: () => stored && new Response(stored),
    async put(key, response) { stored = new Uint8Array(await response.arrayBuffer()); },
    delete() { deletes++; stored = null; },
    keys: async () => stored ? [new Request(CACHE_KEY + file.sha256)] : [],
  };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open: async () => cache } });
  t.after(() => Reflect.deleteProperty(globalThis, 'caches'));
  const other = { path: 'other.wasm', size: 1, sha256: '0'.repeat(64) };
  const reader = () => assetReader({ descriptor: { files: [file, other] }, sources: [{ kind: 'base', url: base }],
    cacheName: 'test', fetch() { downloads++; return new Response(part); }, progress() {} });
  for (const bad of [null, Uint8Array.of(43), Uint8Array.of(42, 42)]) {
    stored = bad;
    const cold = reader();
    assert.deepEqual(await cold.stored([file.path, other.path]), bad ? [file.path] : []);
    assert.deepEqual(await cold.bytes(file.path), part);
    assert.deepEqual([cold.loaded, cold.cached, cold.received], [1, 0, { [file.path]: 1 }]);
    const warm = reader();
    assert.deepEqual(await warm.stored([file.path, other.path]), [file.path]);
    assert.deepEqual(await warm.bytes(file.path), part);
    assert.deepEqual([warm.loaded, warm.cached, warm.received], [0, 1, {}]);
  }
  assert.deepEqual([downloads, deletes], [3, 2]);
});

test('cancellation interrupts blocked carrier reads without trying another source', async () => {
  const started = Promise.withResolvers();
  let requests = 0, cancelled = false;
  const startup = new AbortController();
  const file = { path: 'input.wasm', size: 2, sha256: '0'.repeat(64) };
  const assets = assetReader({ descriptor: { files: [file] }, signal: startup.signal,
    sources: Array(2).fill({ kind: 'base', url: base }),
    fetch() {
      requests++;
      return new Response(new ReadableStream({
        start(out) { out.enqueue(Uint8Array.of(42)); },
        cancel() { cancelled = true; },
      }));
    },
    progress() { started.resolve(); },
  });
  const result = assets.bytes(file.path);
  await started.promise;
  startup.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(cancelled, true);
  assert.equal(requests, 1);
  assert.equal(assets.loaded, 0);
});

test('a failed data lane cancels a stalled guest file and reports the first error', { timeout: 5000 }, async t => {
  const cancelled = Promise.withResolvers();
  const guest = new ReadableStream({ cancel: cancelled.resolve });
  const failure = await packagedFailure(t, { budget: 40, guest });
  assert.equal(failure.code, 'network');
  assert.equal(failure.path, 'data');
  await cancelled.promise;
});

test('a failed guest file is reported instead of the image load it stops', { timeout: 5000 }, async t => {
  for (const budget of [40, 0]) {
    const guest = new ReadableStream({ start(out) { out.enqueue(Uint8Array.of(1)); out.error(new RangeError('broken guest file')); } });
    const failure = await packagedFailure(t, { budget, guest, lostData: false });
    assert.deepEqual([failure.code, failure.stage, failure.message], ['julia', 'start', 'broken guest file']);
  }
});

test('only one concurrent boot stages, and a failed boot is never retried', { timeout: 5000 }, async () => {
  const staging = {};
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const first = withImageStaging(staging, async mode => {
    entered.resolve(mode);
    await finish.promise;
  });
  assert.equal(await entered.promise, staging);
  assert.equal(await withImageStaging(staging, mode => mode), null);
  finish.resolve();
  await first;
  const reason = new Error('failed to boot');
  let calls = 0;
  await assert.rejects(withImageStaging(staging, mode => {
    calls++;
    assert.equal(mode, staging);
    throw reason;
  }), error => error === reason);
  assert.equal(calls, 1);
  assert.equal(await withImageStaging(staging, mode => mode), staging);
});

test('missing or denied locks and ineligible boots stream without waiting', async () => {
  const denied = { navigator: { locks: { async request() { throw new Error('denied'); } } } };
  const unavailable = { get navigator() { throw new Error('unavailable'); } };
  for (const host of [{}, denied, unavailable])
    assert.equal(await withImageStaging({}, mode => mode, host), null);
  let requests = 0;
  const host = { navigator: { locks: { request() { requests++; } } } };
  assert.equal(await withImageStaging(null, mode => mode, host), null);
  assert.equal(requests, 0);
});
