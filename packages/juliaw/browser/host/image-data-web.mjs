// This file is a part of Julia. License is MIT: https://julialang.org/license

import { IMAGE_MANIFEST_SUFFIX, IMAGE_PREFIX_SIZE, SplitImageSections, hasImagePrefix, imageManifest,
  manifestIdentityBytes, checkImageIdentity, imageMarker, imageChunks, checkImageSize, checkImageHash,
  hex } from './image-data.mjs';

const PREFETCH = 4;
const browserDigest = (bytes) => crypto.subtle.digest('SHA-256', bytes);

async function checkedResponse(response, url) {
  const result = await response;
  if (!result.ok) throw new Error(`${url}: HTTP ${result.status}`);
  return result;
}

export async function fetchImageManifest(url, signal, fetchAsset = globalThis.fetch) {
  const path = new URL(url);
  path.pathname += IMAGE_MANIFEST_SUFFIX;
  const response = await fetchAsset(path, { signal });
  if (response.status === 404) return null;
  await checkedResponse(response, path);
  return imageManifest(await response.text(), path);
}

async function readMarker(response) {
  const reader = response.clone().body.getReader();
  const prefix = new Uint8Array(IMAGE_PREFIX_SIZE + 32);
  let at = 0;
  try {
    while (at < prefix.length) {
      const { value, done } = await reader.read();
      if (done) break;
      const n = Math.min(value.length, prefix.length - at);
      prefix.set(value.subarray(0, n), at);
      at += n;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return at === prefix.length && hasImagePrefix(prefix) ? hex(prefix.subarray(IMAGE_PREFIX_SIZE)) : null;
}

export async function compileImage(request, url, manifestRequest, verify, signal,
  fetchAsset = globalThis.fetch, digest = browserDigest, identify = false, staging, expectedCode) {
  const sha256 = async (bytes) => hex(new Uint8Array(await digest(bytes)));
  const response = await checkedResponse(request, url);
  const marker = await readMarker(response);
  if (marker === null) {
    if (expectedCode) throw new Error('packaged module is missing its split image marker');
    const identity = identify ? (async () => {
      try {
        const bytes = await response.clone().arrayBuffer();
        return { bootIdentity: { length: bytes.byteLength, sha256: await sha256(bytes) } };
      } catch (error) {
        return { bootIdentityError: new Error(`cannot identify boot module: ${error?.message ?? error}`, { cause: error }) };
      }
    })() : { bootIdentity: null };
    const [module, boot] = await Promise.all([WebAssembly.compileStreaming(response), identity]);
    if (imageMarker(module) !== null) throw new Error('split image marker must be the first Wasm section');
    return { module, ...boot };
  }
  const expected = expectedCode?.size;
  const stage = staging && verify && Number.isSafeInteger(expected) && expected > 0;
  let preloaded;
  const manifestReady = manifestRequest.then(async (manifest) => {
    if (!manifest) throw new Error(`split image requires its ${IMAGE_MANIFEST_SUFFIX} manifest`);
    checkImageIdentity(marker, await sha256(manifestIdentityBytes(manifest)));
    signal.throwIfAborted();
    if (Number.isSafeInteger(expected) && expected > 0) checkImageSize(url, manifest.code.size, expected);
    if (expectedCode) checkImageHash(url, manifest.code.sha256, expectedCode.sha256);
    if (stage) {
      preloaded = await stageImageData(manifest, staging.read, sha256, signal);
    } else preloaded = webImageData(manifest, url, verify, fetchAsset, sha256, signal);
    return manifest;
  });
  const sections = new SplitImageSections();
  let received = 0;
  const code = new Response(response.body.pipeThrough(new TransformStream({
    transform(bytes, out) {
      sections.scan(bytes);
      received += bytes.length;
      if (stage) {
        if (received > expected) checkImageSize(url, received, expected);
        if (received === expected) return manifestReady.then(() => out.enqueue(bytes));
      }
      out.enqueue(bytes);
    },
    flush() {
      if (stage) checkImageSize(url, received, expected);
    },
  }), stage ? { signal } : undefined), { headers: response.headers });
  const hash = verify ? code.clone().arrayBuffer().then(sha256) : null;
  const [module, manifest, codeDigest] = await Promise.all([WebAssembly.compileStreaming(code), manifestReady, hash]);
  checkImageIdentity(imageMarker(module), marker);
  checkImageSize(url, received, manifest.code.size);
  if (verify) checkImageHash(url, codeDigest, expectedCode?.sha256 ?? manifest.code.sha256);
  return { module, imageData: {
    count: manifest.chunks.length,
    forInstance() {
      const data = preloaded ?? webImageData(manifest, url, verify, fetchAsset, sha256);
      preloaded = null;
      return data;
    },
  } };
}

// The packaged reader hands off private ranges of verified carrier buffers.
async function stageImageData(manifest, read, sha256, signal) {
  const saved = [];
  let next = 0;
  async function lane() {
    while (next < manifest.chunks.length) {
      signal.throwIfAborted();
      const index = next++;
      const chunk = manifest.chunks[index];
      const bytes = await read(chunk);
      signal.throwIfAborted();
      checkImageSize(chunk.name, bytes.length, chunk.size);
      checkImageHash(chunk.name, await sha256(bytes), chunk.sha256);
      signal.throwIfAborted();
      saved[index] = bytes;
    }
  }
  await Promise.all(Array.from({ length: PREFETCH }, lane));
  return {
    cancel() { saved.length = 0; },
    initialize(instance) {
      signal.throwIfAborted();
      let index = 0;
      for (const { views } of imageChunks(manifest, instance)) {
        const bytes = saved[index];
        let at = 0;
        for (const view of views) {
          view.set(bytes.subarray(at, at + view.length));
          at += view.length;
        }
        saved[index++] = null;
      }
    },
  };
}

function webImageData(manifest, moduleURL, verify, fetchAsset, sha256, signal) {
  const abort = new AbortController();
  signal = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
  const pending = [];
  let next = 0;
  const prefetch = () => {
    while (pending.length < PREFETCH && next < manifest.chunks.length) {
      const { name } = manifest.chunks[next++];
      const url = new URL(encodeURIComponent(name), moduleURL);
      const request = fetchAsset(url, { signal }).catch((error) => {
        throw new Error(`${name}: could not fetch image data (${error.message})`, { cause: error });
      });
      const response = checkedResponse(request, url);
      response.catch(() => {});
      pending.push(response);
    }
  };
  prefetch();
  return {
    cancel: () => abort.abort(),
    async initialize(instance) {
      for (const { chunk, views } of imageChunks(manifest, instance)) {
        const response = await pending.shift();
        // A chunk can cross an extent boundary, including overlapping stores.
        const digestBytes = verify && views.length !== 1 ? new Uint8Array(chunk.size) : null;
        let received = 0, index = 0, used = 0;
        const place = (bytes) => {
          const end = received + bytes.length;
          if (end > chunk.size) checkImageSize(chunk.name, end, chunk.size);
          digestBytes?.set(bytes, received);
          received = end;
          for (let at = 0; at < bytes.length;) {
            const view = views[index];
            const count = Math.min(view.length - used, bytes.length - at);
            view.set(bytes.subarray(at, at + count), used);
            at += count;
            used += count;
            if (used === view.length) {
              ++index;
              used = 0;
            }
          }
        };
        try {
          for await (const bytes of response.body) place(bytes);
        } catch (error) {
          throw new Error(`${chunk.name}: could not stream image data (${error.message})`, { cause: error });
        }
        checkImageSize(chunk.name, received, chunk.size);
        if (verify) checkImageHash(chunk.name, await sha256(digestBytes ?? views[0]), chunk.sha256);
        prefetch();
      }
    },
  };
}
