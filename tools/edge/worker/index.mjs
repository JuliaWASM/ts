import { catalogue } from '../../../packages/juliaw/browser/src/catalogue.mjs';
import { immutable, mutable, objectTypes, validName, validSHA, validVersion } from '../../../packages/juliaw/browser/src/edge-layout.mjs';
import { singleRange } from '../../../packages/juliaw/browser/src/range.mjs';

const cors = {
  Vary: 'Accept-Encoding',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, If-Range, If-None-Match, If-Modified-Since, Cache-Control, Pragma',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, ETag, Cache-Control, Content-Encoding',
  'Access-Control-Max-Age': '86400',
};
const withdrawalTTL = 60_000;
const withdrawalByteLimit = 1024 * 1024;
const withdrawalEntryLimit = 10_000;
let withdrawals;

function publicRoute(path, additional = '') {
  const [, api, group, name, version, digest, file, ...extra] = path.split('/');
  if (api !== 'v1' || extra.length) return null;
  if (group === 'sha256' && name && version === undefined) {
    const [sha, ext, suffix, ...rest] = name.split('.');
    if (rest.length || !validSHA(sha) || !Object.hasOwn(objectTypes, ext)) return null;
    if (suffix === 'gz') return { type: 'application/gzip', policy: immutable, directGzip: true, digest: sha };
    if (suffix === undefined) return { type: objectTypes[ext], policy: immutable, variants: true, digest: sha };
  }
  if (!validName(name) || !(Object.hasOwn(catalogue, name) && catalogue[name].status === 'available' ||
      additional.split(',').includes(name))) return null;
  if (group === 'releases' && validVersion(version) && validSHA(digest) && file === 'distribution.json') {
    return { type: 'application/json', policy: immutable, digest };
  }
  if (group === 'channels' && version === 'stable.json' && digest === undefined) {
    return { type: 'application/json', policy: mutable };
  }
  return null;
}

async function readWithdrawals(bucket) {
  try {
    const object = await bucket.get('v1/withdrawn.json');
    if (object) {
      if (object.size > withdrawalByteLimit) throw new Error('Withdrawal list exceeds byte limit');
      const digests = (await object.json())?.sha256;
      if (!Array.isArray(digests) || digests.length > withdrawalEntryLimit || !digests.every(validSHA)) {
        throw new Error('Invalid withdrawal list');
      }
      return new Set(digests);
    }
    console.warn('Withdrawal list is missing');
  } catch {
    console.warn('Unable to read or validate withdrawal list');
  }
  return new Set();
}

function withdrawalDigests(bucket, ctx) {
  if (withdrawals && Date.now() < withdrawals.expires) return withdrawals.digests;
  const cached = { expires: Infinity, digests: readWithdrawals(bucket).finally(() => {
    cached.expires = Date.now() + withdrawalTTL;
  }) };
  withdrawals = cached;
  ctx?.waitUntil(cached.digests);
  return cached.digests;
}

function cacheKey(url, gzip = false) {
  const key = new URL(url);
  key.search = gzip ? '?encoding=gzip' : '?encoding=identity';
  return new Request(key);
}

async function evictWithdrawn(url, route) {
  const path = url.origin + url.pathname;
  const original = route.directGzip ? path.slice(0, -3) : path;
  const keys = [cacheKey(original)];
  if (route.variants || route.directGzip) keys.push(cacheKey(original, true), cacheKey(original + '.gz'));
  await Promise.all(keys.map((key) => caches.default.delete(key).catch(() => {})));
}

function empty(status, headers) {
  return new Response(null, { status, headers: { ...cors, 'Cache-Control': 'no-store', ...headers } });
}

function unchanged(request, etag) {
  return request.headers.get('If-None-Match')?.split(',').some((tag) => {
    const token = tag.trim();
    return token === '*' || token.replace(/^W\//, '') === etag;
  });
}

function notModified(headers) {
  const result = new Headers(headers);
  result.delete('Content-Length');
  return new Response(null, { status: 304, headers: result, encodeBody: 'manual' });
}

function validator(object, route) {
  return route.directGzip ? `"gz-${object.etag}"` : object.httpEtag;
}

function objectHeaders(object, route, gzip = false) {
  return {
    ...cors, ...(gzip ? { 'Content-Encoding': 'gzip' } : { 'Accept-Ranges': 'bytes' }),
    'Content-Type': route.type, 'Cache-Control': route.policy, ETag: validator(object, route),
    'Content-Length': String(object.size),
  };
}

function encoded(object) {
  return object.httpMetadata?.contentEncoding !== undefined;
}

function negotiate(request) {
  // The edge can normalize Accept-Encoding before invoking the Worker.
  const value = request.cf?.clientAcceptEncoding ?? request.headers.get('Accept-Encoding') ?? '';
  const weights = new Map();
  for (const item of value.toLowerCase().split(',')) {
    const [coding, ...params] = item.trim().split(/\s*;\s*/);
    const quality = /^q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(params.join(';'));
    weights.set(coding, params.length ? Number(quality?.[1] ?? 0) : 1);
  }
  const gzip = weights.get('gzip') ?? weights.get('*') ?? 0;
  const identity = weights.get('identity') ?? (weights.get('*') === 0 ? 0 : 1);
  return { preferGzip: gzip > 0 && gzip >= (weights.get('identity') ?? 0), identity: identity > 0 };
}

function representation(response, gzip) {
  if (!gzip) return response;
  const headers = new Headers(response.headers);
  headers.set('Content-Encoding', 'gzip');
  headers.delete('Accept-Ranges');
  return new Response(response.body, { headers, encodeBody: 'manual' });
}

async function serve(request, bucket, key, route, ctx, gzip = false) {
  const head = request.method === 'HEAD';
  const range = request.headers.get('Range');
  const fullRoute = range === null ? route : { ...route, policy: 'no-store, no-transform' };
  const cacheable = fullRoute.policy === immutable && !head;
  // Cache raw bytes separately, adding the coding only on the outgoing response.
  const entry = cacheKey(request.url, gzip);
  if (cacheable) {
    const cached = await caches.default.match(entry).catch(() => undefined);
    if (cached) {
      const response = representation(cached, gzip);
      if (!unchanged(request, response.headers.get('ETag'))) return response;
      await response.body?.cancel();
      return notModified(response.headers);
    }
  }

  if (head || range !== null) {
    const meta = await bucket.head(key);
    if (!meta) return null;
    if (encoded(meta)) return empty(502);
    const headers = objectHeaders(meta, fullRoute, gzip);
    if (unchanged(request, headers.ETag)) return notModified(headers);
    if (head) return new Response(null, { headers, encodeBody: 'manual' });
    const ifRange = request.headers.get('If-Range');
    const requested = !ifRange || ifRange === headers.ETag ? singleRange(range, meta.size) : null;
    if (requested?.unsatisfiable) return empty(416, {
      'Content-Range': 'bytes */' + meta.size, 'Accept-Ranges': 'bytes', ETag: headers.ETag,
    });
    if (requested) {
      const { start, end } = requested;
      const length = end - start + 1;
      const partial = await bucket.get(key, { onlyIf: { etagMatches: meta.etag }, range: { offset: start, length } });
      if (!partial) return empty(404);
      if (encoded(partial)) return empty(502);
      if ('body' in partial) return new Response(partial.body, { status: 206, headers: {
        ...objectHeaders(meta, route), 'Content-Range': `bytes ${start}-${end}/${meta.size}`, 'Content-Length': String(length),
      } });
    }
  }

  const object = await bucket.get(key);
  if (!object) return null;
  if (encoded(object)) {
    await object.body.cancel();
    return empty(502);
  }
  if (unchanged(request, validator(object, fullRoute))) {
    await object.body.cancel();
    return notModified(objectHeaders(object, fullRoute, gzip));
  }
  const response = new Response(object.body, { headers: objectHeaders(object, fullRoute) });
  if (cacheable) ctx.waitUntil(caches.default.put(entry, response.clone()).catch(() => {}));
  return representation(response, gzip);
}

export default {
  async fetch(request, { DIST, ADDITIONAL_RELEASES }, ctx) {
    const url = new URL(request.url);
    const route = !url.search && publicRoute(url.pathname, ADDITIONAL_RELEASES);
    if (!route) return empty(404);
    const key = url.pathname.slice(1);
    try {
      if (route.digest && (await withdrawalDigests(DIST, ctx)).has(route.digest)) {
        await evictWithdrawn(url, route);
        return empty(404);
      }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return empty(405, { Allow: 'GET, HEAD, OPTIONS' });
      if (request.method === 'OPTIONS') return empty(await DIST.head(key) ? 204 : 404);
      if (route.directGzip) return await serve(request, DIST, key, route, ctx) ?? empty(404);
      const { preferGzip, identity } = negotiate(request);
      if (route.variants && preferGzip && !request.headers.has('Range')) {
        const response = await serve(request, DIST, key + '.gz', route, ctx, true);
        if (response) return response;
      }
      if (!identity) return empty(406);
      return await serve(request, DIST, key, route, ctx) ?? empty(404);
    } catch {
      return empty(502);
    }
  },
};
