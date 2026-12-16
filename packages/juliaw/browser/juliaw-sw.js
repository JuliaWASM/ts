import { readBounded, sha256 } from './src/assets.mjs';
import { JuliaError, validateDescriptor } from './src/descriptor.mjs';
import { objectKey } from './src/edge-layout.mjs';
import { singleRange } from './src/range.mjs';
import { namespace, protocol, revision, route, shellURLs, loadError } from './src/site.mjs';

const scope = self.registration.scope;
const shell = shellURLs(scope);
const shellCache = sha256(new TextEncoder().encode(revision)).then((hash) => 'juliaw:shell:' + scope + ':' + hash);
const fileCache = 'juliaw:sha256:v1';
const active = new Map();

async function saveShell(cache, urls) {
  await cache.addAll(urls.map((url) => new Request(url, {
    credentials: 'omit', redirect: 'error', cache: 'reload',
  })));
}

self.addEventListener('install', (event) => {
  event.waitUntil(shellCache.then((name) => caches.open(name)).then((cache) => saveShell(cache, shell)));
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('message', (event) => {
  if (event.data?.type === 'juliaw:hello' && event.ports[0]) {
    event.ports[0].postMessage({ protocol, revision });
  }
});

async function checked(response, file) {
  try {
    const bytes = await readBounded(response, { exact: file.size });
    if (await sha256(bytes) !== file.sha256) throw Error('SHA-256 mismatch');
    return bytes;
  } catch (error) {
    throw new JuliaError('integrity', `${file.key}: ${error.message}`, { stage: 'verify' });
  }
}

async function verified(file, mirror, policy) {
  const key = new URL('/' + namespace + 'sha256/' + file.sha256, scope);
  let cache, hit;
  try {
    cache = await caches.open(fileCache);
    hit = await cache.match(key);
  } catch {
    if (policy === 'cache-only') throw loadError('storage', 'The asset cache is unavailable.');
  }

  if (hit) {
    try {
      return { bytes: await checked(hit, file), status: 'hit' };
    } catch (error) {
      await cache.delete(key).catch(() => {});
      if (policy === 'cache-only') throw error;
    }
  }

  if (policy === 'cache-only') throw loadError('storage', `Offline asset missing: ${file.key}`);

  // A faulty mirror cannot share its in-flight request with another origin.
  const pendingKey = mirror + '#' + file.sha256;
  let pending = active.get(pendingKey);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(new URL(file.key, mirror), {
        credentials: 'omit', mode: 'cors', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
        signal: AbortSignal.timeout(120000),
      });
      if (response.status !== 200 || response.headers.has('Content-Range')) {
        await response.body?.cancel();
        throw loadError('network', `Mirror returned HTTP ${response.status} for ${file.key}`);
      }
      const bytes = await checked(response, file);
      try {
        if (cache) {
          await cache.put(key, new Response(bytes));
          return { bytes, status: 'saved' };
        }
      } catch {
        // Online sessions can still use the verified response after quota failure.
      }
      return { bytes, status: 'unstored' };
    })().finally(() => active.delete(pendingKey));
    active.set(pendingKey, pending);
  }
  return pending;
}

async function asset(request, { pin, mirror, assets, file }) {
  const descriptor = { size: pin.size, sha256: pin.sha256, key: pin.url, type: 'application/json' };
  const manifest = await verified(descriptor, mirror, assets);
  const d = validateDescriptor(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifest.bytes)));
  if (d.name !== pin.name || d.version !== pin.version || d.files.some((f) => f.size > 1 << 30)) {
    throw loadError('contract', 'The descriptor does not match the installed release or exceeds the file limit.');
  }
  const entry = d.files.find((f) => f.path === file);
  if (file !== 'distribution.json' && !entry) return new Response(null, { status: 404 });
  const record = entry ? { ...entry, ...objectKey(entry) } : descriptor;
  const { bytes, status } = entry ? await verified(record, mirror, assets) : manifest;
  const headers = {
    'Content-Type': record.type, 'Content-Length': String(record.size), 'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ETag: '"' + record.sha256 + '"', 'X-Juliaw-Cache': status,
  };
  if (record.type === 'text/html') headers['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
  if (request.method === 'HEAD') return new Response(null, { headers });
  const validator = request.headers.get('If-Range');
  const range = !validator || validator === headers.ETag ? singleRange(request.headers.get('Range'), record.size) : null;
  if (range?.unsatisfiable) return new Response(null, { status: 416, headers: {
    'Content-Range': 'bytes */' + record.size, ETag: headers.ETag, 'Accept-Ranges': 'bytes',
  } });
  if (!range) return new Response(bytes, { headers });
  headers['Content-Length'] = String(range.end - range.start + 1);
  headers['Content-Range'] = `bytes ${range.start}-${range.end}/${record.size}`;
  return new Response(bytes.subarray(range.start, range.end + 1), { status: 206, headers });
}

async function shellStatus(repair) {
  const cache = await caches.open(await shellCache);
  const keys = new Set((await cache.keys()).map((key) => key.url));
  const missing = shell.filter((url) => !keys.has(url));
  if (repair && missing.length) await saveShell(cache, missing);
  return Response.json(repair ? [] : missing, { headers: { 'Cache-Control': 'no-store' } });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (!request.url.startsWith(scope)) return;
  const path = request.url.slice(scope.length);
  if (path === namespace + 'shell' && ['GET', 'POST'].includes(request.method)) {
    event.respondWith(shellStatus(request.method === 'POST').catch(() =>
      new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })));
  } else if (!['HEAD', 'GET'].includes(request.method)) return;
  else if (path.startsWith(namespace)) {
    const target = route(path);
    event.respondWith(target ? asset(request, target).catch((error) => {
      const code = error instanceof JuliaError ? error.code : 'network';
      return new Response(request.method === 'HEAD' ? null : error.message, {
        status: code === 'integrity' ? 502 : 503,
        headers: { 'X-Juliaw-Error': code, 'Cache-Control': 'no-store' },
      });
    }) : new Response(null, { status: 404 }));
  } else if (request.method === 'GET' && shell.includes(request.url)) {
    event.respondWith(shellCache.then((name) => caches.open(name)).then((cache) => cache.match(request)).catch(() => null)
      .then((hit) => hit || fetch(request)));
  }
});
