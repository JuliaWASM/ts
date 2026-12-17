import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseArgs, promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { planRelease, planVariants } from '../edge/plan.mjs';
import { serveExamples, serveMirror } from '../serve.mjs';
import { launch } from './driver.mjs';
import { serveWorkerMirrors } from './worker-fixture.mjs';

const { values } = parseArgs({ options: {
  'compressed-only': { type: 'boolean' }, stage: { type: 'string' }, xterm: { type: 'string' }, miniflare: { type: 'string' },
  chromium: { type: 'string' }, firefox: { type: 'string' }, 'offline-only': { type: 'boolean' },
} });
const compressed = values['compressed-only'];
if (compressed && (!values.miniflare || values['offline-only'])) throw Error('Use --compressed-only with --miniflare.');
if (!values.stage || (!compressed && !values.xterm) || (!values.chromium && !values.firefox)) {
  throw Error('Provide --stage DIR --xterm DIR and at least one of --chromium EXE or --firefox EXE.');
}
const exec = promisify(execFile);
const plan = await planRelease({ stage: values.stage, approved: 'distributions/release-candidates.json',
  base: 'http://127.0.0.1/' });

async function poll(browser, inspect, input, timeout = 100000) {
  const until = Date.now() + timeout;
  let read;
  do {
    read = await browser.eval(inspect, input);
    if (read.pass) return read;
    if (read.error) throw Error(read.error);
    await new Promise((resolve) => setTimeout(resolve, 150));
  } while (Date.now() < until);
  throw Error('Browser check timed out: ' + JSON.stringify(read));
}

function visible(mode) {
  const status = document.querySelector('#status')?.textContent;
  const error = status && !['Julia is ready', 'Starting Julia…', 'Julia exited successfully'].includes(status) ? status : null;
  const result = document.querySelector('#result')?.textContent
    .replace(/\x1b\][^\x07]*(?:\x07)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  const isolated = self.crossOriginIsolated;
  const timeMs = Math.round(performance.getEntriesByName('julia-first-prompt').at(-1)?.startTime ?? performance.now());
  if (mode === 'command') return { pass: status === 'Julia exited successfully' && result === '42\n', status, result, error };
  if (mode === 'repl') return { pass: status === 'Julia is ready' && !!document.querySelector('.xterm'), status, error, timeMs };
  return { pass: status === 'Julia is ready' && result?.split('\n').some((line) => line.trim() === '2'), status, result, isolated, timeMs, error };
}

function productionResult() {
  const result = document.querySelector('#result')?.textContent;
  return { pass: result === '2', result, error: result && !['2', 'Starting Julia…'].includes(result) ? result : null };
}

async function checkProductionWidget(browser, url) {
  await browser.visit(url);
  await poll(browser, visible, 'repl');
  await browser.type('1+1');
  await poll(browser, () => {
    const rows = [...document.querySelectorAll('.xterm-rows > div')];
    return { pass: rows.some((row) => row.textContent.trim() === '2') };
  });
}

async function armCommand(browser) {
  await browser.eval(() => {
    const repl = window.exampleRepl;
    const decoder = new TextDecoder();
    const response = { output: '', pass: false };
    window.commandResult = response;
    const receive = repl.on('output', ({ bytes }) => { response.output += decoder.decode(bytes, { stream: true }); });
    let running = false;
    const run = repl.on('running', () => { running = true; });
    const prompt = repl.on('prompt', () => {
      if (running) { run(); receive(); prompt(); response.pass = true; }
    });
  });
}

async function send(browser, line) {
  await armCommand(browser);
  await browser.eval((line) => window.exampleRepl.stdin.write('\x1b[200~' + line + '\x1b[201~\r'), line);
  return (await poll(browser, () => window.commandResult)).output;
}

async function stopSession(browser) {
  await browser.eval(async () => {
    const loaded = await window.juliaw?.catch(() => undefined);
    const repl = window.exampleRepl ?? (loaded?.kind === 'repl' ? loaded.session : null);
    await repl?.terminate();
    await (loaded?.kind === 'repl' ? loaded.assets : loaded)?.release();
  });
}

function expectOutput(output, pattern) {
  assert.match(output.replace(/\x1b\][^\x07]*(?:\x07)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ''), pattern);
}

async function run(engine) {
  console.log(engine, (await exec(values[engine], ['--version'])).stdout.trim());
  const scratch = await mkdtemp(join(tmpdir(), 'juliaw-browser-'));
  let browser, app, mirror, stopped = false;
  try {
    mirror = values.miniflare ? await serveWorkerMirrors(plan, scratch, values.miniflare) : await serveMirror(plan);
    app = await serveExamples(mirror.url, { xterm: values.xterm, replica: mirror.replica });
    const profile = join(scratch, 'profile');
    await mkdir(profile);
    browser = await launch(engine, values[engine], profile);
    const cdp = compressed && await browser.monitorWorker?.(mirror.url);
    const production = app.url + 'production/';
    const productionWidget = production + 'repl.html';

    if (!values['offline-only']) {
      await browser.visit(production);
      await poll(browser, productionResult);
      assert.equal(await browser.eval(async () => (await navigator.serviceWorker.getRegistration()).scope), production);
      const coldGets = mirror.requests.filter(({ method }) => method === 'GET');
      assert(coldGets.length >= 30 && coldGets.every(({ origin }) => origin === new URL(app.url).origin));
      const coldKeys = new Set(coldGets.map(({ key }) => key));
      const coldBytes = [...plan.objects, ...plan.descriptors]
        .reduce((bytes, row) => bytes + (coldKeys.has(row.key) ? row.size : 0), 0);
      console.log(engine, 'production tag and CSP printed 2;', coldGets.length, 'mirror GETs for', coldBytes, 'bytes');

      if (compressed) {
        const wire = coldGets.reduce((n, r) => n + r.bytes, 0);
        const gzip = coldGets.filter(r => r.encoding === 'gzip');
        const { downloaded, cached } = await browser.eval(async () => (await window.juliaw).session.boot());
        assert.equal(downloaded + cached, coldBytes - plan.descriptors[0].size);
        assert(gzip.length > 0);
        const sizes = new Map(plan.variants.map(row => [row.original.key, row.size]));
        assert.equal(wire, [...plan.objects, ...plan.descriptors].reduce((n, row) =>
          n + (coldKeys.has(row.key) ? sizes.get(row.key) ?? row.size : 0), 0));
        console.log(engine, 'encoded mirror bodies', wire, 'gzip responses', gzip.length, cdp ?? '');
        if (cdp) {
          assert.equal(cdp.requests, coldGets.length);
          assert(cdp.encodedDataLength >= wire && cdp.encodedDataLength < coldBytes);
        }
      }

      await stopSession(browser);
      const warmRequests = mirror.requests.length;
      await browser.reload();
      await poll(browser, productionResult);
      assert.equal(mirror.requests.length, warmRequests);
      console.log(engine, 'warm production reload printed 2 with zero mirror requests');

      await stopSession(browser);
      if (compressed) {
        const carrier = plan.variants.find(row => row.type === 'application/wasm');
        const result = await browser.eval(async url => {
          const response = await fetch(url);
          await WebAssembly.compileStreaming(response);
          return [response.headers.get('Content-Type'), response.headers.get('Content-Encoding')];
        }, mirror.url + carrier.original.key);
        assert.deepEqual(result, ['application/wasm', 'gzip']);
        console.log(engine, 'compileStreaming accepted a gzip carrier');
        return;
      }
      await browser.visit(app.url + 'plain/');
      const cold = await poll(browser, visible, 'plain');
      assert.equal(cold.isolated, false);
      console.log(engine, 'plain example first prompt and 1+1', cold.timeMs, 'ms');

      await stopSession(browser);
      await browser.visit(app.url + 'repl/');
      await poll(browser, visible, 'repl');
      await browser.eval(() => document.querySelector('.xterm-helper-textarea').focus());
      await armCommand(browser);
      await browser.type('1+1');
      expectOutput((await poll(browser, () => window.commandResult)).output, /\n2\r?\n/);
      const inputs = [
        ['using Revise', null],
        ['file = joinpath(homedir(), "demo.jl"); write(file, "twice(x) = 2x\\n"); includet(file)', null],
        ['println(twice(21))', /\n42\r?\n/],
        ['write(file, "twice(x) = 3x\\n"); nothing', null],
        ['println(twice(21))', /\n63\r?\n/],
      ];
      for (const [line, expected] of inputs) {
        const output = await send(browser, line);
        assert.doesNotMatch(output, /ERROR:/);
        if (expected) expectOutput(output, expected);
      }
      console.log(engine, 'terminal attached; 1+1 and Revise 42 → 63 at the next prompt');

      assert.doesNotMatch(await send(browser, 'using Plots'), /ERROR:/);
      await browser.eval(() => {
        const stop = window.exampleRepl.on('display', ({ mime, bytes }) => {
          window.plotResult = { pass: true, mime, bytes: bytes.length };
          stop();
        });
      });
      assert.doesNotMatch(await send(browser, 'display(plot(1:5, [1, 4, 9, 16, 25], label="squares"))'), /ERROR:/);
      const plot = await poll(browser, () => window.plotResult ?? { pass: false });
      assert.match(plot.mime, /^image\//);
      assert(plot.bytes > 0);
      console.log(engine, 'plot display', plot.mime, plot.bytes, 'bytes');


      await stopSession(browser);
      await browser.visit(app.url + 'editor/');
      await poll(browser, visible, 'repl');
      await browser.eval(() => {
        const terminal = window.exampleRepl;
        const decoder = new TextDecoder();
        window.editorOutput = '';
        terminal.on('output', ({ bytes }) => { window.editorOutput += decoder.decode(bytes, { stream: true }); });
        const code = document.querySelector('#code');
        code.select();
        document.querySelector('#run').click();
      });
      await poll(browser, () => {
        const output = window.editorOutput.replace(/\x1b\][^\x07]*(?:\x07)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
        return { pass: output.split('\n').some((line) => line.trim() === '55'), output };
      });
      console.log(engine, 'editor selection returned 55');

      await stopSession(browser);
      await browser.visit(app.url + 'command/');
      await poll(browser, visible, 'command');
      console.log(engine, 'command output 42 and exit 0');

      const descriptor = plan.descriptors[0];
      async function dropDescriptor() {
        await browser.eval(async (sha) => {
          const cache = await caches.open('juliaw:sha256:v1');
          for (const request of await cache.keys()) if (request.url.endsWith('/' + sha)) await cache.delete(request);
        }, descriptor.sha256);
      }
      await dropDescriptor();
      await browser.visit(app.url + 'mirror/');
      await poll(browser, visible, 'plain');
      assert(mirror.requests.some(({ key, prefix }) => key === descriptor.key && prefix === 'replica/'));
      console.log(engine, 'mirror override used the replica for the same pinned descriptor');

      const packaging = plan.objects.find((row) => row.type === 'application/json' && row.file.endsWith('/packaging.json'));
      await browser.eval(async (sha) => {
        const cache = await caches.open('juliaw:sha256:v1');
        for (const request of await cache.keys()) {
          if (request.url.endsWith('/' + sha)) await cache.put(request, new Response('corrupt'));
        }
      }, packaging.sha256);
      await stopSession(browser);
      mirror.corrupt.add(packaging.key);
      await browser.reload();
      const rejected = await poll(browser, async () => {
        if (!window.juliaw) return { pass: false };
        return window.juliaw.then(() => ({ error: 'Corrupt mirror bytes were accepted.' }),
          (error) => ({ pass: true, code: error.code, stage: error.stage }));
      });
      assert.equal(rejected.code, 'integrity');
      assert.equal(rejected.stage, 'verify');
      assert.equal(await browser.eval(async (sha) => !(await (await caches.open('juliaw:sha256:v1')).keys())
        .some((request) => request.url.endsWith('/' + sha)), packaging.sha256), true);
      mirror.corrupt.delete(packaging.key);
      await browser.reload();
      await poll(browser, visible, 'plain');
      console.log(engine, 'same-size corrupt mirror object rejected; poisoned cache evicted and repaired');

      await stopSession(browser);
      await dropDescriptor();
      const overrideRequests = mirror.requests.length;
      await browser.visit(production + '?mirror=replica');
      await poll(browser, productionResult);
      assert(mirror.requests.slice(overrideRequests)
        .some(({ key, prefix }) => key === descriptor.key && prefix === 'replica/'));
      console.log(engine, 'production data-mirror override used the replica for the pinned descriptor');

      await stopSession(browser);
      await checkProductionWidget(browser, productionWidget);
      console.log(engine, 'production REPL widget printed 2 under its CSP');

      const rootApp = await serveExamples(mirror.url, { rootFixture: true, replica: mirror.replica });
      try {
        await browser.visit(rootApp.url);
        const implicit = await poll(browser, async () => {
          if (!window.juliaw) return { pass: false };
          return window.juliaw.then(() => ({ error: 'Implicit root scope accepted.' }), async (error) => ({
            pass: true, code: error.code, message: error.message, registrations: (await navigator.serviceWorker.getRegistrations()).length,
          }));
        });
        assert.equal(implicit.code, 'contract');
        assert.match(implicit.message, /explicit root scope/);
        assert.equal(implicit.registrations, 0);
        await browser.visit(rootApp.url + '?scope=root');
        await poll(browser, productionResult);
        assert.equal(await browser.eval(async () => (await navigator.serviceWorker.getRegistration()).scope), rootApp.url);
        await stopSession(browser);
        console.log(engine, 'origin root refused by default and worked with data-scope="/"');
      } finally { await rootApp.close(); }
    }

    await stopSession(browser);
    await browser.visit(app.url + 'offline/');
    await poll(browser, visible, 'plain');
    await browser.eval(async () => {
      const url = new URL('demo.mjs', location.href);
      for (const name of await caches.keys()) if (name.startsWith('juliaw:shell:' + location.href)) {
        await (await caches.open(name)).delete(url);
      }
      document.querySelector('#save').click();
    });
    await poll(browser, () => {
      const note = document.querySelector('#offline').textContent;
      return { pass: note.startsWith('Julia is ready offline'), error: note && !note.startsWith('Julia is ready offline') ? note : null };
    });
    await stopSession(browser);
    await browser.visit(production);
    await poll(browser, productionResult);
    const saved = await browser.eval(async () => {
      const { assets } = await window.juliaw;
      await assets.saveOffline();
      return assets.offlineStatus();
    });
    assert.deepEqual(saved, { complete: true, bytes: 722045552, missing: [] });
    const before = mirror.requests.length;
    const file = plan.objects.find(({ type }) => type === 'application/wasm');
    const rangeOf = file.file.split('/').slice(-2).join('/');
    await stopSession(browser);
    const closed = [app.url, mirror.url, ...(mirror.replica ? [mirror.replica] : [])];
    await Promise.all([app.close(), mirror.close()]);
    stopped = true;
    for (const url of closed) await assert.rejects(fetch(url));
    await browser.reload();
    await poll(browser, productionResult);
    const productionDownloads = await browser.eval(async () => {
      const { session } = await window.juliaw;
      return (await session.boot()).downloaded;
    });
    assert.equal(productionDownloads, 0);
    console.log(engine, 'saved production page, stopped app and mirror, reloaded and printed 2 with zero downloads');

    await stopSession(browser);
    await checkProductionWidget(browser, productionWidget);
    console.log(engine, 'saved production REPL widget printed 2 offline');

    await browser.visit(app.url + 'offline/');
    const offline = await poll(browser, visible, 'plain');
    const offlineCheck = await browser.eval(async (path) => {
      const { session } = await window.juliaw;
      const { downloaded, cached } = await session.boot();
      const { prepareDistribution } = await import('./src/index.mjs');
      const assets = await prepareDistribution({ assets: 'cache-only' });
      const info = await assets.offlineStatus();
      const requestURL = new URL(path, assets.options.mirror);
      const start = await fetch(requestURL, { headers: { Range: 'bytes=0-3' } });
      const suffix = await fetch(requestURL, { headers: { Range: 'bytes=-3' } });
      const beyond = await fetch(requestURL, { headers: { Range: 'bytes=9007199254740991-' } });
      const bytes = Array.from(new Uint8Array(await start.arrayBuffer()));
      const result = { info, downloaded, cached, range: start.status, bytes, suffix: suffix.status,
        suffixLength: (await suffix.arrayBuffer()).byteLength, beyond: beyond.status };
      await assets.release();
      return result;
    }, rangeOf);
    const { downloaded, cached, ...offlineDetails } = offlineCheck;
    assert.equal(downloaded, 0);
    assert(cached > 700_000_000);
    assert.deepEqual(offlineDetails, { info: { complete: true, bytes: 722045552, missing: [] },
      range: 206, bytes: [0, 97, 115, 109], suffix: 206, suffixLength: 3, beyond: 416 });
    assert.equal(mirror.requests.length, before);
    console.log(engine, 'offline fixture and 1+1', offline.timeMs, 'ms; complete', offlineCheck.info.bytes, 'bytes; ranges 206/206/416');
  } finally {
    await browser?.close();
    if (!stopped) await Promise.all([app?.close(), mirror?.close()]);
    await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}

const variants = compressed && await mkdtemp(join(tmpdir(), 'juliaw-variants-'));
try {
  if (compressed) plan.variants = (await planVariants(plan, variants)).variants;
  for (const engine of ['chromium', 'firefox']) if (values[engine]) await run(engine);
} finally {
  if (variants) await rm(variants, { recursive: true, force: true });
}
