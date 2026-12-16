import assert from 'node:assert/strict';
import { readFile, mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assetReader, readBounded, resolveDistribution, sha256 } from '../../packages/juliaw/browser/src/assets.mjs';
import { validateDescriptor, checkPackaging, JuliaError } from '../../packages/juliaw/browser/src/descriptor.mjs';
import { edgeBase, objectKey } from '../../packages/juliaw/browser/src/edge-layout.mjs';
import { route, selection, assetBase } from '../../packages/juliaw/browser/src/site.mjs';
import { singleRange } from '../../packages/juliaw/browser/src/range.mjs';
import { modulePrefix } from '../../packages/juliaw/bin/julia-distribution.mjs';
import { planRelease } from '../edge/plan.mjs';
import { createJulia } from '../../packages/juliaw/browser/src/session.mjs';
import { prepareDistribution } from '../../packages/juliaw/browser/src/kit.mjs';

const sample = new URL('../../distributions/julia-repl/distribution.json', import.meta.url);
const descriptor = JSON.parse(await readFile(sample));
const base = 'http://127.0.0.1:8000/lab/';

test('installed selection pins mirrors, policies, and release names', () => {
  const selected = selection();
  assert.equal(selected.pin.name, 'julia-repl');
  const path = new URL('packaging.json', assetBase(base, selected)).pathname.slice('/lab/'.length);
  assert.equal(route(path).file, 'packaging.json');
  assert.equal(route(path).mirror, 'https://wasm-dist.julialang.workers.dev/');
  assert.throws(() => selection({ assets: 'missing' }), { code: 'contract' });
  assert.throws(() => selection({ distribution: 'pluto-plants' }), /not yet served/);
  assert.throws(() => selection({ distribution: 'constructor' }), /Unknown distribution/);
  assert.throws(() => selection({ mirror: 'https://reader.example/' }), /allowlist/);
  for (const file of ['../asset', 'a/%2e%2e/b', 'a/b?q=1', 'https://outside.example/a', '']) {
    assert.equal(route(path.replace('packaging.json', file)), null);
  }
  assert.equal(route(path.replace('/0/online/', '/9/online/')), null);
  assert.equal(route(path.replace('/0/online/', '/0/any/')), null);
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
