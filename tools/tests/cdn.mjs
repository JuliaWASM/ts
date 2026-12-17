import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { planRelease } from '../edge/plan.mjs';
import { listen, serveMirror } from '../serve.mjs';
import { launch } from './driver.mjs';

const { values } = parseArgs({ options: Object.fromEntries(
  ['stage', 'chromium', 'firefox', 'xterm', 'vite', 'next'].map(key => [key, { type: 'string' }])) });
assert(values.stage && (values.chromium || values.firefox), 'Supply --stage DIR and --chromium EXE or --firefox EXE');
const exec = promisify(execFile);
const temp = await mkdtemp(join(tmpdir(), 'juliaw-cdn-'));
const plan = await planRelease({ stage: values.stage, approved: 'distributions/release-candidates.json',
  base: 'http://127.0.0.1/' });
const mirror = await serveMirror(plan);
const prefix = 'npm/@julialang/juliaw@0.2/browser/';
const unpkg = '@julialang/juliaw@0.2/browser/';
const origin = 'https://cdn.jsdelivr.net/';
const text = path => readFile(path, 'utf8');

const mime = { mjs: 'text/javascript', js: 'text/javascript', css: 'text/css', html: 'text/html' };

async function file(response, dir, path) {
  assert(path && !path.includes('..') && !path.startsWith('/'));
  response.setHeader('Content-Type', mime[path.split('.').at(-1)] ?? 'application/octet-stream');
  response.end(await readFile(join(dir, path)));
}

async function check(browser, expected = '2', selector = '#result') {
  const until = Date.now() + 120000;
  do {
    const result = await browser.eval(id => document.querySelector(id)?.textContent, selector);
    if (result === expected) return;
    if (result && result !== 'Starting Julia…') throw Error(result);
    await new Promise(resolve => setTimeout(resolve, 200));
  } while (Date.now() < until);
  throw Error('Timed out waiting for Julia');
}

let app, cdn;
try {
  const { stdout } = await exec('npm', ['pack', '--json', '--pack-destination', temp,
    '--workspace', '@julialang/juliaw', '--workspace', '@julialang/repl']);
  const [{ version }] = JSON.parse(stdout);
  const exact = unpkg.replace('@0.2/', '@' + version + '/');
  const github = `gh/JuliaWASM/ts@v${version}/packages/juliaw/browser/`;
  const archives = JSON.parse(stdout).map(pkg => join(temp, pkg.filename));
  await writeFile(join(temp, 'package.json'), '{"private":true}');
  await exec('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', ...archives], { cwd: temp });
  const packages = join(temp, 'node_modules/@julialang');
  const core = join(packages, 'juliaw/browser');
  const npmExact = 'npm/' + exact;
  const remote = 'https://wasm-dist.julialang.workers.dev/';
  const digest = bytes => 'sha256-' + createHash('sha256').update(bytes).digest('base64');
  const entry = await text(join(core, 'juliaw.js'));
  const loader = await text(join(core, 'cdn-loader.js'));
  const localLoader = loader.replace(remote, mirror.url);
  const localEntry = entry.replace(digest(loader), digest(localLoader));
  const site = join(core, 'juliaw-site.js');
  await writeFile(site, (await text(site)).replace(remote, mirror.url));
  const lab = join(temp, 'public/lab');
  await cp(core, lab, { recursive: true });
  let fault;
  const requests = [];
  cdn = await listen(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    const path = req.url.slice(1);
    requests.push(path);
    if (fault === 'loader' && path === prefix + 'cdn-loader.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(localLoader + '\nwindow.unverified = true;');
    }
    if (fault && path === prefix + 'cdn-worker.mjs') {
      if (fault === 'redirect') return res.writeHead(302, { Location: '/redirect-target' }).end();
      const bytes = await readFile(join(core, path.slice(prefix.length)));
      bytes[0] ^= 1;
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(bytes);
    }
    if (path === 'redirect-target') return file(res, core, 'cdn-worker.mjs');
    if (path === unpkg + 'juliaw.js') return res.writeHead(302, { Location: '/' + exact + 'juliaw.js' }).end();
    for (const root of [prefix, exact, github, npmExact]) {
      if (root === prefix && (path === root + 'juliaw.js' || path === root + 'cdn-loader.js')) {
        res.setHeader('Content-Type', 'text/javascript');
        return res.end(path.endsWith('juliaw.js') ? localEntry : localLoader);
      }
      if (path.startsWith(root)) return file(res, core, path.slice(root.length));
    }
    if (path === 'npm/@julialang/repl@0.2/src/index.mjs') return file(res, packages, 'repl/src/index.mjs');
    if (values.xterm && path.startsWith('npm/@xterm/xterm@5.5.0/')) return file(res, values.xterm, path.split('/').pop());
    res.writeHead(404).end();
  });
  const [, page, terminal] = (await text('README.md')).split('```html\n');
  const html = page.split('```')[0];
  const sri = html.replace(prefix, npmExact).replace('src="' + origin, `integrity="${digest(entry)}" crossorigin="anonymous" src="${origin}`);
  const widget = values.xterm && terminal.split('```')[0];
  if (widget) {
    await cp(join(packages, 'repl/src/index.mjs'), join(lab, 'repl.mjs'));
    for (const name of ['xterm.js', 'xterm.css']) await cp(join(values.xterm, name), join(lab, name));
    for (const name of ['repl.html', 'terminal.mjs']) await cp(join('examples/production', name), join(lab, name));
  }
  await writeFile(join(lab, 'index.html'), html.replace(origin + prefix, './'));
  if (values.vite) {
    const build = async (name, index) => {
      const dir = join(temp, name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'index.html'), index);
      await exec(values.vite, ['build', '--base=/' + name + '/'], { cwd: dir });
    };
    await build('demo', html.replaceAll(origin, cdn.url).replaceAll('<script type=', '<script vite-ignore type='));
    await cp(core, join(temp, 'bundled/public'), { recursive: true });
    const main = (await text('docs/sites.md')).split('```js\n')[1].split('```')[0];
    await writeFile(join(temp, 'bundled/main.js'), main);
    await build('bundled', '<meta charset="utf-8"><output id="result">Starting Julia…</output><script type="module" src="/main.js"></script>');
  }
  if (values.next) {
    const dir = join(temp, 'next');
    await mkdir(join(dir, 'app'), { recursive: true });
    await symlink(resolve(values.next), join(dir, 'node_modules'), 'dir');
    await writeFile(join(dir, 'package.json'), '{"private":true}');
    await writeFile(join(dir, 'next.config.mjs'), 'export default { output: "export", basePath: "/next" }');
    const page = (await text('docs/sites.md')).split('```jsx\n')[1].split('```')[0];
    await writeFile(join(dir, 'app/page.jsx'), page.replaceAll(origin, cdn.url));
    await writeFile(join(dir, 'app/layout.jsx'),
      'export default function Layout({children}) { return <html><body>{children}</body></html> }');
    await exec(join(dir, 'node_modules/.bin/next'), ['build', '--webpack'], {
      cwd: dir, env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
    });
  }
  app = await listen(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
    for (const name of ['demo', 'bundled']) {
      if (values.vite && path.startsWith(name + '/')) {
        return file(res, join(temp, name, 'dist'), path.slice(name.length + 1) || 'index.html');
      }
    }
    if (values.next && path.startsWith('next/')) return file(res, join(temp, 'next/out'), path.slice(5) || 'index.html');
    if (path.startsWith('lab/')) return file(res, lab, path.slice(4) || 'index.html');
    const variants = new Map([['', html], ['sri', sri], ['blocked', html], ['widget', widget], ['unpkg', html.replace(prefix, unpkg)],
      ['github', html.replace(prefix, github)]]);
    if (!variants.get(path)) return res.writeHead(404).end();
    res.setHeader('Content-Type', 'text/html');
    const content = variants.get(path).replaceAll(origin, cdn.url);
    const hashes = [...content.matchAll(/<script [^>]*>([^<]+)<\/script>/g)]
      .map(([, body]) => "'sha256-" + createHash('sha256').update(body).digest('base64') + "'").join(' ');
    const worker = cdn.url + (path === 'unpkg' ? exact : ['github', 'sri'].includes(path) ? npmExact : prefix) + 'cdn-worker.mjs';
    res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' ${cdn.url} ${hashes}; ` +
      `worker-src blob:; connect-src 'self' ${mirror.url} ${path === 'blocked' ? '' : worker}; style-src 'self' 'unsafe-inline' ${cdn.url}`);
    res.end(content);
  });
  for (const engine of ['chromium', 'firefox']) {
    if (!values[engine]) continue;
    const profile = join(temp, engine);
    await mkdir(profile);
    const browser = await launch(engine, values[engine], profile);
    try {
      requests.length = mirror.requests.length = 0;
      await browser.visit(app.url);
      await check(browser);
      assert.deepEqual(requests, ['juliaw.js', 'cdn-loader.js', 'cdn-worker.mjs'].map(file => prefix + file));
      assert.deepEqual(await browser.eval(async url => {
        const { describe, probe } = await import(url);
        const { assets: { options } } = await window.juliaw;
        return Promise.all([
          describe(options.distribution, options).then(d => d.name, e => e.message),
          probe(options.distribution, options).then(s => s.supported, e => e.message),
        ]);
      }, cdn.url + prefix + 'src/index.mjs'), ['julia-repl', true]);
      console.log(engine, 'prepared options passed describe and probe');
      assert(mirror.requests.length >= 30);
      assert(mirror.requests.every(r => r.origin === new URL(app.url).origin));
      assert.equal(await browser.eval(async () => (await navigator.serviceWorker.getRegistrations()).length), 0);
      assert.equal(await browser.eval(() => crossOriginIsolated), false);
      assert.equal(await browser.eval(async () => (await window.juliaw).assets.saveOffline().catch(e => e.code)), 'unsupported');
      const cold = mirror.requests.length;
      await browser.visit(app.url + 'blocked');
      assert.equal(await browser.eval(() => window.juliaw.catch(e => e.code)), 'network');
      console.log(engine, 'CSP without the worker fetch URL blocked startup');
      fault = 'loader';
      await browser.visit(app.url);
      assert.equal(await browser.eval(() => window.juliaw.catch(e => e.code)), 'worker');
      assert.equal(await browser.eval(() => window.unverified === true), false);
      for (fault of ['redirect', 'tamper']) {
        await browser.visit(app.url);
        assert.equal(await browser.eval(() => window.juliaw.then(() => 'accepted', e => e.code)),
          fault === 'tamper' ? 'integrity' : 'network');
        assert(!requests.includes('redirect-target'));
      }
      fault = undefined;
      console.log(engine, 'refused tampered loader, redirecting and tampered workers');
      await browser.reload();
      await check(browser);
      assert.equal(mirror.requests.length, cold);
      console.log(engine, 'CDN printed 2 twice, mirror requests:', cold, 'cold, 0 warm');
      await browser.visit(app.url + 'sri');
      await check(browser);
      assert.equal(mirror.requests.length, cold);
      console.log(engine, 'unmodified archive with entry SRI printed 2');
      if (engine === 'chromium') {
        for (const path of ['unpkg', 'github']) {
          await browser.visit(app.url + path);
          await check(browser);
          assert.equal(mirror.requests.length, cold);
          console.log(engine, path, 'layout printed 2');
        }
      }
      if (widget) {
        await browser.visit(app.url + 'widget');
        await check(browser, 'Ready');
        await browser.type('1+1');
        for (let i = 0; i < 100; ++i) {
          if (await browser.eval(() => [...document.querySelectorAll('.xterm-rows > div')]
            .some(row => row.textContent.trim() === '2'))) break;
          assert(i < 99, 'Missing terminal result');
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.equal(mirror.requests.length, cold);
        console.log(engine, 'CDN terminal printed 2');
      }
      if (values.next && engine === 'chromium') {
        await browser.visit(app.url + 'next/');
        for (let i = 0; i < 100; ++i) {
          if (await browser.eval(() => {
            const button = document.querySelector('#result');
            if (button && !button.disabled) button.click();
            return button?.disabled;
          })) break;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        await check(browser, 'Julia 1.14.0-beta2 is ready');
        assert.equal(mirror.requests.length, cold);
        console.log(engine, 'Next.js static export reached first prompt');
      }
      if (values.vite && engine === 'chromium') {
        await browser.visit(app.url + 'demo/');
        await check(browser);
        assert.equal(mirror.requests.length, cold);
        console.log(engine, 'Vite CDN build printed 2');
        await browser.visit(app.url + 'bundled/');
        await check(browser, 'Julia 1.14.0-beta2 is ready');
        console.log(engine, 'Vite npm import reached first prompt');
      }
      const descriptor = plan.descriptors[0];
      const packaging = plan.objects.find(row => row.file.endsWith('/packaging.json'));
      for (const row of [descriptor, packaging]) {
        await browser.eval(async sha => {
          const cache = await caches.open('juliaw:cdn:v1');
          const key = (await cache.keys()).find(request => request.url.endsWith('/' + sha));
          await cache.put(key, new Response('corrupt'));
        }, row.sha256);
        mirror.corrupt.add(row.key);
        await browser.visit(app.url);
        assert.equal(await browser.eval(() => window.juliaw.then(() => 'accepted', e => e.code)), 'integrity');
        mirror.corrupt.delete(row.key);
      }
      console.log(engine, 'rejected corrupt cached and remote descriptor and packaging');
      await browser.visit(app.url + 'lab/');
      await check(browser);
      assert.equal(await browser.eval(async () => (await navigator.serviceWorker.getRegistration()).scope), app.url + 'lab/');
      console.log(engine, 'npm copy printed 2 under /lab/');
      if (engine === 'chromium') {
        assert.equal(await browser.eval(async () => {
          const { assets } = await window.juliaw;
          await assets.saveOffline();
          return (await assets.offlineStatus()).complete;
        }), true);
        if (widget) {
          await browser.visit(app.url + 'lab/repl.html');
          await check(browser, 'Julia is ready', '#status');
          console.log(engine, 'npm terminal reached first prompt');
        }
        console.log(engine, 'self-hosted offline save complete');
      }
    } finally { await browser.close(); }
  }
} finally {
  await app?.close();
  await cdn?.close();
  await mirror.close();
  await rm(temp, { recursive: true, force: true });
}
