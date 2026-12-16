import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { planRelease } from './edge/plan.mjs';
import { singleRange } from '../packages/juliaw/browser/src/range.mjs';

import { defaultMirror as kitDefaultMirror } from '../packages/juliaw/browser/juliaw-site.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const kit = join(root, 'packages/juliaw/browser');
const demos = new Map([
  ['plain', 'plain'], ['mirror', 'plain'], ['offline', 'plain'],
  ['repl', 'repl'], ['editor', 'repl'], ['command', 'command'], ['production', 'production'],
]);
const widgets = new Set(['repl', 'editor', 'production']);
const types = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css' };

export async function listen(handler, port = 0) {
  const server = createServer((request, response) => {
    handler(request, response).catch((error) => {
      if (!response.headersSent) response.writeHead(error.code === 'ENOENT' ? 404 : 500);
      response.end();
    });
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return { url: `http://127.0.0.1:${server.address().port}/`, async close() {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  } };
}

function stream(path, response, range) {
  const body = createReadStream(path, range ?? {});
  body.on('error', () => response.destroy());
  response.once('close', () => body.destroy());
  body.pipe(response);
}

export async function serveMirror(plan, { port } = {}) {
  const rows = new Map([...plan.objects, ...plan.descriptors, ...plan.channels].map((row) => [row.key, row]));
  const requests = [];
  const corrupt = new Set();
  const server = await listen(async (request, response) => {
    const raw = request.url.slice(1);
    const prefix = raw.startsWith('replica/') ? 'replica/' : '';
    const key = raw.slice(prefix.length);
    const row = rows.get(key);
    if (!row) return response.writeHead(404).end();
    const headers = {
      'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD',
      'Access-Control-Allow-Headers': 'Range, If-Range, If-None-Match, If-Modified-Since, Cache-Control, Pragma',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, ETag, Cache-Control, Content-Encoding',
      'Access-Control-Max-Age': '86400', 'Content-Length': row.size, 'Content-Type': row.type,
      'Accept-Ranges': 'bytes', 'Cache-Control': row.cache, ETag: '"' + row.sha256 + '"',
    };
    requests.push({ prefix, key, method: request.method, origin: request.headers.origin ?? null });
    if (request.method === 'OPTIONS') return response.writeHead(204, { ...headers, 'Content-Length': 0 }).end();
    if (request.method === 'HEAD') return response.writeHead(200, headers).end();
    if (request.method !== 'GET') return response.writeHead(405).end();
    if (corrupt.has(key)) return response.writeHead(200, headers).end(Buffer.alloc(row.size));
    const validator = request.headers['if-range'];
    const range = !validator || validator === headers.ETag ? singleRange(request.headers.range, row.size) : null;
    if (range?.unsatisfiable) return response.writeHead(416, { ...headers, 'Content-Length': 0,
      'Content-Range': `bytes */${row.size}` }).end();
    if (range) {
      response.writeHead(206, { ...headers, 'Content-Length': range.end - range.start + 1,
        'Content-Range': `bytes ${range.start}-${range.end}/${row.size}` });
    } else response.writeHead(200, headers);
    if (row.body) response.end(range ? row.body.slice(range.start, range.end + 1) : row.body);
    else stream(row.file, response, range);
  }, port);
  return { ...server, requests, corrupt };
}

export async function serveExamples(mirror, { port, xterm, replica = mirror + 'replica/', rootFixture = false } = {}) {
  return listen(async (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405).end();
    const target = new URL(request.url, 'http://127.0.0.1');
    const [, directory, ...parts] = target.pathname.split('/');
    const atRoot = rootFixture && !demos.has(directory);
    const example = atRoot ? 'production' : directory;
    const path = atRoot ? target.pathname.slice(1) : parts.join('/');
    if (!demos.has(example)) return response.writeHead(404).end();
    if (!atRoot && !target.pathname.endsWith('/') && !parts.length) return response.writeHead(308, { Location: target.pathname + '/' }).end();
    const headers = { 'Cache-Control': 'no-cache', 'Content-Type': types[path.split('.').at(-1)] ?? 'text/html' };
    if (example === 'production') {
      const widget = path === 'repl.html';
      const importMap = widget ? " 'sha256-4o5i6sW37oEv9b7Zx5dLeveCOWJShCsUwyS2CbGPJ2w='" : '';
      const style = widget ? "; style-src 'self' 'unsafe-inline'" : '';
      const origins = new Set([mirror, replica].map((url) => new URL(url).origin));
      headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'" + importMap +
        "; worker-src 'self'; connect-src 'self' " + [...origins].join(' ') + style;
    }
    let data;
    if (!path) {
      data = await readFile(join(root, 'examples', example, 'index.html'), 'utf8');
      if (atRoot && target.searchParams.has('scope')) data = data.replace('src="./juliaw.js"', 'src="./juliaw.js" data-scope="/"');
      if (example === 'mirror') data = data.replace(kitDefaultMirror, replica)
        .replace('data-distribution=', 'data-sw="./juliaw-sw.js" data-assets="online" data-distribution=');
      if (example === 'production' && target.searchParams.get('mirror') === 'replica') {
        data = data.replace('src="./juliaw.js"', `src="./juliaw.js" data-mirror="${replica}"`);
      }
    } else if (path === 'juliaw-site.js') {
      data = await readFile(join(kit, path), 'utf8');
      data = data.replace(kitDefaultMirror, mirror)
        .replace('mirrors = [defaultMirror]', 'mirrors = [defaultMirror, ' + JSON.stringify(replica) + ']');
      if (example === 'production') {
        const pageFiles = ['main.mjs'];
        if (xterm) pageFiles.push('repl.html', 'terminal.mjs', 'repl.mjs', 'xterm.js', 'xterm.css');
        data = data.replace('...kitFiles]', `...kitFiles, ${pageFiles.map((file) => JSON.stringify(file)).join(', ')}]`);
      } else {
        data = data.replace('...kitFiles]', '...kitFiles, "demo.mjs"' + (widgets.has(example) ? ', "repl.mjs", "xterm.js", "xterm.css"' : '') + ']');
      }
    } else if (example === 'production' && ['main.mjs', 'repl.html', 'terminal.mjs'].includes(path)) {
      data = await readFile(join(root, 'examples', example, path));
    } else if (path === 'demo.mjs') data = await readFile(join(root, 'examples', demos.get(example), path));
    else if (widgets.has(example) && path === 'repl.mjs') {
      data = await readFile(join(root, 'packages/repl/src/index.mjs'));
    } else if (widgets.has(example) && xterm && ['xterm.js', 'xterm.css'].includes(path)) {
      const layouts = path.endsWith('.js') ? ['lib/xterm.js', path] : ['css/xterm.css', path];
      for (const candidate of layouts) {
        try { data = await readFile(join(xterm, candidate)); break; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    } else if (/^(?:(?:src|host)\/)?[a-z][a-z-]*\.m?js$/.test(path)) {
      const file = join(kit, path);
      response.writeHead(200, { ...headers, 'Content-Length': (await stat(file)).size });
      if (request.method === 'HEAD') response.end();
      else stream(file, response);
      return;
    }
    if (data === undefined) return response.writeHead(404).end();
    response.writeHead(200, { ...headers, 'Content-Length': Buffer.byteLength(data) });
    response.end(request.method === 'HEAD' ? undefined : data);
  }, port);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { values } = parseArgs({ options: {
    stage: { type: 'string' }, xterm: { type: 'string' }, port: { type: 'string', default: '8000' },
  } });
  if (!values.stage) throw Error('Usage: npm run example -- --stage DIR [--xterm XTERM_PACKAGE_DIR] [--port 8000]');
  const plan = await planRelease({ stage: values.stage, approved: join(root, 'distributions/release-candidates.json'),
    base: 'http://127.0.0.1/' });
  const mirror = await serveMirror(plan);
  try {
    const app = await serveExamples(mirror.url, { port: Number(values.port), xterm: values.xterm });
    console.log(`Open ${app.url}production/ (also plain/, mirror/, repl/, editor/, offline/, command/)`);
    console.log(`Mirror: ${mirror.url}`);
  } catch (error) {
    await mirror.close();
    throw error;
  }
}
