import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { catalogue } from '../../packages/juliaw/browser/src/catalogue.mjs';
import { planRelease } from '../edge/plan.mjs';

const stage = process.env.JULIAW_TEST_STAGE;
const approved = 'distributions/release-candidates.json';
const base = 'http://127.0.0.1:9/';
const exec = promisify(execFile);

test('plan and both upload modes reject unlisted releases and altered pins before reading staged files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'juliaw-approval-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'approved.json');
  const pin = catalogue['julia-repl'].pin;
  const cases = [
    ['unknown', pin, /allowlist/],
    ['julia-repl', { ...pin, url: undefined, version: '2027.1.1' }, /catalogue pin/],
    ['julia-repl', { ...pin, url: undefined, sha256: '0'.repeat(64) }, /catalogue pin/],
    ['julia-repl', { ...pin, size: pin.size + 1 }, /catalogue pin/],
  ];
  for (const [command, ...args] of [['plan'], ['upload', '--mode', 's3'], ['upload', '--mode', 'wrangler']]) {
    for (const [index, [name, candidate, error]] of cases.entries()) {
      await t.test([command, ...args, name, index + 1].join(' '), async () => {
        await writeFile(file, JSON.stringify({ [name]: candidate }));
        await assert.rejects(exec(process.execPath, ['tools/edge/index.mjs', command, ...args,
          '--stage', dir, '--approved', file, '--base', base, '--bucket', 'wasm-dist']), { stderr: error });
      });
    }
  }
});

test('verifier rejects wrong or conflicting cache directives on immutable objects and channels', { skip: !stage }, async (t) => {
  const plan = await planRelease({ stage, approved, base, bucket: 'wasm-dist' });
  const { serveMirror } = await import('../serve.mjs');
  const mirror = await serveMirror(plan);
  t.after(() => mirror.close());
  let key, policy;
  const proxy = createServer(async (req, res) => {
    const upstream = await fetch(new URL(req.url, mirror.url), { method: req.method, headers: req.headers });
    const headers = Object.fromEntries(upstream.headers);
    if (req.url === '/' + key) headers['cache-control'] = policy;
    res.writeHead(upstream.status, headers);
    if (!upstream.body) return res.end();
    const body = Readable.fromWeb(upstream.body);
    body.on('error', () => res.destroy());
    res.on('close', () => body.destroy());
    body.pipe(res);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => { proxy.close(); proxy.closeAllConnections(); });
  const proxyBase = 'http://127.0.0.1:' + proxy.address().port + '/';
  for ([key, policy] of [
    [plan.objects[0].key, 'private, max-age=0, immutable'],
    [plan.objects[0].key, plan.objects[0].cache + ', no-cache'],
    [plan.objects[0].key, plan.objects[0].cache.replace(', no-transform', '')],
    [plan.channels[0].key, 'no-cache, max-age=86400'],
  ]) {
    await t.test(policy, async () => {
      await assert.rejects(exec(process.execPath, ['tools/edge/index.mjs', 'verify', '--promote',
        '--stage', stage, '--approved', approved, '--base', proxyBase, '--bucket', plan.bucket]),
      { stderr: /Unexpected HTTP status or metadata/ });
    });
  }
});

test('upload defaults to an offline dry run in both modes', { skip: !stage }, async () => {
  for (const mode of ['wrangler', 's3']) {
    const { stdout } = await exec(process.execPath, ['tools/edge/index.mjs', 'upload', '--mode', mode,
      '--stage', stage, '--approved', approved, '--base', base], { env: { ...process.env, PATH: '' } });
    assert.match(stdout, new RegExp('Dry run: upload \\(' + mode + '\\) wasm-dist'));
    assert.equal(stdout.split('\n').filter((line) => mode === 'wrangler' ?
      line.startsWith("wrangler 'r2' 'object' 'put'") : line.startsWith('conditional PUT')).length, 34);
    assert.doesNotMatch(stdout, /stable\.json/);
  }
  const { stdout } = await exec(process.execPath, ['tools/edge/index.mjs', 'upload', '--promote',
    '--stage', stage, '--approved', approved, '--base', base, '--bucket', 'wasm-dist',
    '--jurisdiction', 'eu', '--dry-run'], { env: { ...process.env, PATH: '' } });
  assert.match(stdout, /wasm-dist\/v1\/channels\/julia-repl\/stable\.json.*'--jurisdiction' 'eu'/);
  assert.equal(stdout.split('\n').filter((line) => line.startsWith('wrangler ')).length, 1);
});

test('additional catalogues need separate approval and an explicit mirror name binding', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'catalogue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'catalogue.json');
  const pin = catalogue['julia-repl'].pin;
  await writeFile(file, JSON.stringify({ 'julia-repl': { status: 'testing', pin } }));
  await assert.rejects(planRelease({ stage: dir, approved, catalogue: file, base }), /not enabled/);
  const { default: worker } = await import('../edge/worker/index.mjs');
  const DIST = { head: async () => ({ size: 2, httpEtag: '"a"' }) };
  const path = 'v1/releases/echo/1.0/' + 'a'.repeat(64) + '/distribution.json';
  const head = key => new Request(base + key, { method: 'HEAD' });
  assert.equal((await worker.fetch(head(path), { DIST })).status, 404);
  assert.equal((await worker.fetch(head(path), { DIST, ADDITIONAL_RELEASES: 'demo,echo' })).status, 200);
  const script = await worker.fetch(head('v1/sha256/' + 'b'.repeat(64) + '.mjs'), { DIST });
  assert.equal(script.headers.get('Content-Type'), 'text/javascript');
});

test('variant planning verifies decoded bytes, skips poor savings and reproduces the same digest', async t => {
  const { digest, planVariants } = await import('../edge/plan.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'variants-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const objects = [];
  for (const bytes of [Buffer.alloc(4096, 1), Buffer.from('tiny')]) {
    const sha256 = digest(bytes);
    const file = join(dir, sha256);
    await writeFile(file, bytes);
    objects.push({ key: 'v1/sha256/' + sha256 + '.wasm', sha256, size: bytes.length, file });
  }
  const build = async () => planVariants({ objects }, await mkdtemp(join(dir, 'run-')));
  const { variants, wire, saved, decoded } = await build();
  assert.equal(variants.length, 1);
  assert.equal(variants[0].key, objects[0].key + '.gz');
  assert.equal(decoded, 4100);
  assert.equal(wire, variants[0].size + 4);
  assert.equal(saved, decoded - wire);
  assert.equal((await build()).variants[0].sha256, variants[0].sha256);
  await writeFile(objects[0].file, Buffer.alloc(4096, 2));
  await assert.rejects(build(), /Invalid compressed variant/);
});

test('the original client encoding takes precedence over a normalized edge header', async () => {
  const { default: worker } = await import('../edge/worker/index.mjs');
  const key = 'v1/sha256/' + 'a'.repeat(64) + '.wasm';
  const DIST = { head: async key => ({ size: key.endsWith('.gz') ? 3 : 10, httpEtag: '"a"' }) };
  for (const [client, coding] of [['identity', null], ['', null], ['br, gzip', 'gzip']]) {
    const request = new Request(base + key, { method: 'HEAD', headers: { 'Accept-Encoding': 'gzip, br' } });
    request.cf = { clientAcceptEncoding: client };
    const response = await worker.fetch(request, { DIST });
    assert.equal(response.headers.get('Content-Encoding'), coding);
  }
});
