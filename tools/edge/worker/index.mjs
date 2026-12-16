import { catalogue } from '../../../packages/juliaw/browser/src/catalogue.mjs';
import { immutable, mutable, objectTypes, validName, validSHA, validVersion } from '../../../packages/juliaw/browser/src/edge-layout.mjs';
import { singleRange } from '../../../packages/juliaw/browser/src/range.mjs';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, If-Range, If-None-Match, If-Modified-Since, Cache-Control, Pragma',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, ETag, Cache-Control, Content-Encoding',
  'Access-Control-Max-Age': '86400',
};

function publicRoute(path, additional = '') {
  const [, api, group, name, version, digest, file, ...extra] = path.split('/');
  if (api !== 'v1' || extra.length) return null;
  if (group === 'sha256' && name && version === undefined) {
    const [sha, ext, ...rest] = name.split('.');
    if (!rest.length && validSHA(sha) && Object.hasOwn(objectTypes, ext)) return { type: objectTypes[ext], policy: immutable };
  }
  if (!validName(name) || !(Object.hasOwn(catalogue, name) && catalogue[name].status === 'available' ||
      additional.split(',').includes(name))) return null;
  if (group === 'releases' && validVersion(version) && validSHA(digest) && file === 'distribution.json') {
    return { type: 'application/json', policy: immutable };
  }
  if (group === 'channels' && version === 'stable.json' && digest === undefined) {
    return { type: 'application/json', policy: mutable };
  }
  return null;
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
  return new Response(null, { status: 304, headers: result });
}

function objectHeaders(object, route) {
  return {
    ...cors, 'Content-Type': route.type, 'Cache-Control': route.policy, ETag: object.httpEtag,
    'Accept-Ranges': 'bytes', 'Content-Length': String(object.size),
  };
}

function encoded(object) {
  return object.httpMetadata?.contentEncoding !== undefined;
}

async function serve(request, bucket, key, route, ctx) {
  const head = request.method === 'HEAD';
  const range = request.headers.get('Range');
  const cacheable = route.policy === immutable && !head && !range;
  const cacheKey = new Request(request.url);
  if (cacheable) {
    const cached = await caches.default.match(cacheKey).catch(() => undefined);
    if (cached) {
      if (!unchanged(request, cached.headers.get('ETag'))) return cached;
      await cached.body?.cancel();
      return notModified(cached.headers);
    }
  }

  if (head || range) {
    const meta = await bucket.head(key);
    if (!meta) return empty(404);
    if (encoded(meta)) return empty(502);
    const headers = objectHeaders(meta, route);
    if (unchanged(request, meta.httpEtag)) return notModified(headers);
    if (head) return new Response(null, { headers });
    const ifRange = request.headers.get('If-Range');
    const requested = !ifRange || ifRange === meta.httpEtag ? singleRange(range, meta.size) : null;
    if (requested?.unsatisfiable) return empty(416, {
      'Content-Range': 'bytes */' + meta.size, 'Accept-Ranges': 'bytes', ETag: meta.httpEtag,
    });
    if (requested) {
      const { start, end } = requested;
      const length = end - start + 1;
      const partial = await bucket.get(key, { onlyIf: { etagMatches: meta.etag }, range: { offset: start, length } });
      if (!partial) return empty(404);
      if (encoded(partial)) return empty(502);
      if ('body' in partial) return new Response(partial.body, { status: 206, headers: {
        ...headers, 'Content-Range': `bytes ${start}-${end}/${meta.size}`, 'Content-Length': String(length),
      } });
    }
  }

  const object = await bucket.get(key);
  if (!object) return empty(404);
  if (encoded(object)) {
    await object.body.cancel();
    return empty(502);
  }
  const headers = objectHeaders(object, route);
  if (unchanged(request, headers.ETag)) {
    await object.body.cancel();
    return notModified(headers);
  }
  const response = new Response(object.body, { headers });
  if (cacheable) ctx.waitUntil(caches.default.put(cacheKey, response.clone()).catch(() => {}));
  return response;
}

export default {
  async fetch(request, { DIST, ADDITIONAL_RELEASES }, ctx) {
    const url = new URL(request.url);
    const route = !url.search && publicRoute(url.pathname, ADDITIONAL_RELEASES);
    if (!route) return empty(404);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return empty(405, { Allow: 'GET, HEAD, OPTIONS' });
    const key = url.pathname.slice(1);
    try {
      if (request.method === 'OPTIONS') return empty(await DIST.head(key) ? 204 : 404);
      return await serve(request, DIST, key, route, ctx);
    } catch {
      return empty(502);
    }
  },
};
