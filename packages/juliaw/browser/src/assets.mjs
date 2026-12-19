// Distribution files in the worker: each one is fetched whole from the first
// mirror that serves exactly the bytes the descriptor names (size and
// SHA-256), verified before any of it is used, and kept in Cache Storage under
// its digest, where it is verified again on reuse.
import { JuliaError, mirrorURL, validateDescriptor } from './descriptor.mjs';

export const CACHE_KEY = 'https://julia-distribution.invalid/sha256/';
const PARALLEL = 6;
// The tag and a separately imported terminal adapter can use different module instances.
export const releaseMirror = Symbol.for('@julialang/juliaw/release-mirror');
export const DESCRIPTOR_LIMIT = 1 << 22;

export const hex = (buffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
export const sha256 = async (bytes) => hex(await crypto.subtle.digest('SHA-256', bytes));
const integrityError = (message) => Object.assign(new Error(message), { integrity: true });

function kitURL(value) {
  const url = new URL(value);
  return url.origin === globalThis.location?.origin &&
    /\/_juliaw\/assets\/[0-9a-f]{64}\/\d+\/(online|cache-only)\//.test(url.pathname);
}

export function checkKitResponse(response, url) {
  if (response.ok) return;
  const code = kitURL(url) && response.headers.get('X-Juliaw-Error');
  if (code === 'integrity') throw new JuliaError(code, 'The mirror returned bytes with the wrong identity.', { stage: 'verify' });
  if (code === 'storage') throw new JuliaError(code, 'The verified asset is unavailable in offline storage.', { stage: 'store' });
  if (code === 'contract') throw new JuliaError(code, 'The mirror does not match the installed release.', { stage: 'verify' });
  if (code === 'network') throw new JuliaError(code, 'The mirror did not serve the requested object.', { stage: 'fetch' });
  throw new Error(`HTTP ${response.status}`);
}

// The body of `response`, read incrementally and refused as soon as it would
// exceed `max` bytes (or differ from `exact`, when given). `onChunk(n)` sees
// each piece's length. Nothing beyond the limit is buffered. Content-Length
// is not used: with a content coding it is the encoded size, and a
// cross-origin response does not reveal the coding.
export async function readBounded(response, { max, exact, onChunk, signal }) {
  signal?.throwIfAborted();
  const limit = exact ?? max;
  if (!response.body) {
    if (exact === 0) return new Uint8Array(0);
    throw new Error('no response body');
  }
  let out = new Uint8Array(exact ?? Math.min(max, 1 << 16));
  let at = 0;
  const reader = response.body.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (at + value.length > limit) throw integrityError(`more than the expected ${limit} bytes`);
      if (at + value.length > out.length) {
        const grown = new Uint8Array(Math.min(limit, Math.max(out.length * 2, at + value.length)));
        grown.set(out.subarray(0, at));
        out = grown;
      }
      out.set(value, at);
      at += value.length;
      onChunk?.(value.length);
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
  if (exact !== undefined && at !== exact) throw integrityError(`${at} bytes, expected ${exact}`);
  return at === out.length ? out : out.slice(0, at);
}

// Resolves a distribution reference, in the worker:
//   {kind: 'url', url}                 an unpinned descriptor URL
//   {kind: 'pin', url?, size, sha256}  a pinned descriptor, tried at each base mirror
//   {kind: 'object', descriptor}       a descriptor given by the page
// `bases`: absolute mirror directories (already checked). Returns
// {descriptor, bases}, where bases defaults to the descriptor's directory.
export async function resolveDistribution(spec, bases, { fetch: netFetch, signal, hasHooks = false }) {
  if (spec.kind === 'object') {
    if (!bases.length && !hasHooks) throw new JuliaError('contract', 'a descriptor object needs a mirror');
    return { descriptor: validateDescriptor(spec.descriptor), bases };
  }
  const name = spec.url ?? 'distribution.json';
  let candidates;
  if (/^[a-z][a-z0-9+.-]*:/i.test(name) || !bases.length) {
    let u;
    try { u = new URL(name); } catch { throw new JuliaError('contract', `${name}: the descriptor URL must be absolute here`); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new JuliaError('contract', `${u.protocol} descriptor URLs are not allowed`);
    candidates = [u.href];
  } else {
    candidates = bases.map((b) => mirrorURL(b, name)?.href).filter(Boolean);
    if (!candidates.length) throw new JuliaError('contract', `${name}: not a relative path inside the mirrors`);
  }
  const attempts = [];
  let integrity = false;
  for (const url of candidates) {
    try {
      const response = await netFetch(url, { signal, credentials: 'omit', cache: spec.kind === 'pin' ? 'default' : 'no-cache' });
      checkKitResponse(response, url);
      let bytes;
      if (spec.kind === 'pin') {
        bytes = await readBounded(response, { exact: spec.size });
        const digest = await sha256(bytes);
        if (digest !== spec.sha256) throw integrityError(`SHA-256 ${digest.slice(0, 12)}…, pinned ${spec.sha256.slice(0, 12)}…`);
      } else bytes = await readBounded(response, { max: DESCRIPTOR_LIMIT });
      let parsed;
      try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
      catch (e) { throw integrityError(`not JSON: ${e.message}`); }
      const descriptor = validateDescriptor(parsed);
      return { descriptor, bases: bases.length ? bases : [new URL('./', url).href], url };
    } catch (error) {
      if (error instanceof JuliaError) throw error;
      if (signal?.aborted) throw signal.reason;
      integrity ||= Boolean(error.integrity);
      attempts.push(`${url}: ${error.message}`);
    }
  }
  throw new JuliaError(integrity ? 'integrity' : 'network', `could not read the distribution descriptor\n  ${attempts.join('\n  ')}`,
    { attempts });
}

class Limiter {
  constructor(n) { this.n = n; this.queue = []; }
  async run(f) {
    if (this.n === 0) await new Promise((resolve) => this.queue.push(resolve));
    else this.n--;
    try { return await f(); }
    finally {
      const next = this.queue.shift();
      if (next) next(); else this.n++;
    }
  }
}

// `sources`: [{kind: 'base', url}] or [{kind: 'hook', index}] in order of
// preference; `resolve(index, file)` asks the page for a hook's answer:
// {url} or {stream} or {skip: true}. `progress({loaded, cached, received})` gets running
// byte counts; `received` splits `loaded` by file. `cacheName`: Cache Storage name, or null.
export function assetReader({ descriptor, sources, resolve, cacheName, prune, progress, fetch: netFetch, signal }) {
  const files = new Map(descriptor.files.map((f) => [f.path, f]));
  const limiter = new Limiter(PARALLEL);
  const loads = new Map();
  let loaded = 0, cached = 0;
  const received = {};
  const cache = (async () => {
    if (!cacheName || typeof caches === 'undefined') return null;
    try {
      const c = await caches.open(cacheName);
      if (prune) {
        const keep = new Set(descriptor.files.map((f) => CACHE_KEY + f.sha256));
        for (const request of await c.keys()) if (!keep.has(request.url)) await c.delete(request);
      }
      return c;
    } catch {
      return null;
    }
  })();

  async function fromCache(file) {
    const c = await cache;
    if (!c) return null;
    try {
      const response = await c.match(CACHE_KEY + file.sha256);
      if (!response) return null;
      try {
        const bytes = await readBounded(response, { signal, exact: file.size });
        if (await sha256(bytes) === file.sha256) return bytes;
      } catch {}
      if (!signal?.aborted) await c.delete(CACHE_KEY + file.sha256);
    } catch {}
    return null;
  }

  async function download(url, release, local = false) {
    const response = await netFetch(url, { signal, credentials: 'omit', cache: cacheName || local ? 'no-store' : 'default',
      redirect: local || release ? 'error' : 'follow', referrerPolicy: 'no-referrer' });
    if (release && (response.status !== 200 || response.headers.has('Content-Range'))) {
      await response.body?.cancel();
      throw new Error(`Expected a complete release file, received HTTP ${response.status}`);
    }
    return response;
  }

  async function fromSource(source, file) {
    signal?.throwIfAborted();
    let response, localURL;
    if (source.kind === 'base') {
      const url = mirrorURL(source.url, file.path);
      if (!url) throw new Error(`${file.path} is outside the mirror`);
      if (kitURL(url)) localURL = url;
      response = await download(url, source.release, !!localURL);
    } else {
      const answer = await resolve(source.index, { path: file.path, size: file.size, sha256: file.sha256, role: file.role });
      if (answer.error) throw new Error(answer.error);
      if (answer.skip) return null;
      if (answer.stream) response = new Response(answer.stream);
      else response = await download(answer.url, source.release);
    }
    if (localURL) checkKitResponse(response, localURL);
    else if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const hit = localURL && response.headers.get('X-Juliaw-Cache') === 'hit';
    let counted = 0;
    const count = (n) => {
      counted += n;
      if (hit) cached += n;
      else { loaded += n; received[file.path] = counted; }
      progress({ loaded, cached, received });
    };
    let bytes;
    try {
      bytes = await readBounded(response, { signal, exact: file.size, onChunk: count });
    } catch (error) {
      count(-counted);
      throw error;
    }
    const digest = await sha256(bytes);
    if (digest !== file.sha256) {
      count(-counted);
      throw integrityError(`SHA-256 ${digest.slice(0, 12)}…, expected ${file.sha256.slice(0, 12)}…`);
    }
    return bytes;
  }

  async function load(path) {
    const file = files.get(path);
    if (!file) throw new JuliaError('integrity', `${path} is not a file of distribution ${descriptor.name}`, { stage: 'fetch' });
    const stored = await fromCache(file);
    signal?.throwIfAborted();
    if (stored) {
      cached += stored.length;
      progress({ loaded, cached, received });
      return stored;
    }
    const attempts = [];
    let integrity = false;
    for (const source of sources) {
      signal?.throwIfAborted();
      const label = source.kind === 'base' ? source.url : `mirror function ${source.index}`;
      try {
        const bytes = await limiter.run(() => fromSource(source, file));
        if (bytes === null) continue;
        const store = await cache;
        if (store) {
          try { await store.put(CACHE_KEY + file.sha256, new Response(bytes)); } catch {}
        }
        return bytes;
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (error instanceof JuliaError) throw error;
        integrity ||= Boolean(error.integrity);
        attempts.push(`${label}: ${error.message}`);
      }
    }
    throw new JuliaError(integrity ? 'integrity' : 'network',
      `${path}: no mirror served the expected bytes (${file.size} bytes, SHA-256 ${file.sha256})\n  ` + attempts.join('\n  '),
      { stage: 'fetch', path, attempts });
  }

  return {
    // Which of `paths` have an entry in Cache Storage. Entries are verified only when they are used.
    async stored(paths) {
      const c = await cache;
      if (!c) return [];
      try {
        const keys = new Set((await c.keys()).map((request) => request.url));
        return paths.filter((path) => keys.has(CACHE_KEY + files.get(path)?.sha256));
      } catch {
        return [];
      }
    },
    // The verified bytes of the distribution file at `path` (one fetch per path).
    bytes(path) {
      let p = loads.get(path);
      if (!p) {
        p = load(path);
        loads.set(path, p);
        p.catch(() => {});
      }
      return p;
    },
    forget(path) { loads.delete(path); },
    get loaded() { return loaded; },
    get cached() { return cached; },
    get received() { return received; },
  };
}

// A saved range retains its entire carrier, even when it spans just a few bytes.
export function canStageImage(packaging, budget, engine = globalThis) {
  if (typeof engine.InternalError !== 'function' || !Number.isSafeInteger(budget) || budget <= 0 ||
      !Number.isSafeInteger(packaging.code.size) || packaging.code.size <= 0) return false;
  for (const { file } of Object.values(packaging.chunks)) {
    const size = packaging.carriers[file]?.size;
    if (!Number.isSafeInteger(size) || size <= 0 || size > budget) return false;
    budget -= size;
  }
  return true;
}

export async function withImageStaging(staging, start, host = globalThis) {
  if (!staging) return start(null);
  let started = false;
  try {
    const locks = host.navigator?.locks;
    if (locks) {
      return await locks.request('julia-image-staging', { ifAvailable: true }, async lock => {
        started = true;
        return start(lock ? staging : null);
      });
    }
  } catch (error) {
    if (started) throw error;
  }
  return start(null);
}
