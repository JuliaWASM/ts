import * as cdnSite from './site.mjs';
import { createJulia, probe, JuliaError } from './session.mjs';
import { checkPackaging } from './descriptor.mjs';
import { objectKey, validateRelease } from './edge-layout.mjs';
import { assetReader, checkKitResponse, readBounded, releaseMirror, sha256 } from './assets.mjs';

const loadError = (code, message) => new JuliaError(code, message, { stage: 'load' });

function deadline(signal, milliseconds) {
  const timeout = AbortSignal.timeout(milliseconds);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function asLoadError(error, signal) {
  if (signal?.aborted) {
    return loadError(signal.reason?.name === 'TimeoutError' ? 'worker' : 'cancelled',
      signal.reason?.name === 'TimeoutError' ? 'Julia startup timed out.' : 'Julia startup was cancelled.');
  }
  return error instanceof JuliaError ? error : loadError('worker', String(error?.message ?? error));
}

function wait(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function workerLocation(value, requestedScope) {
  let url, scope;
  try {
    url = new URL(value ?? './juliaw-sw.js', location.href);
    scope = new URL('./', url);
  } catch { throw loadError('contract', 'The service worker URL is invalid.'); }
  if (url.origin !== location.origin || url.username || url.password || /[?#]/.test(url.href) ||
      !location.href.startsWith(scope.href)) {
    throw loadError('contract', 'The service worker must be on this origin in a directory containing this page.');
  }
  if (scope.pathname === '/' && requestedScope !== '/') {
    throw loadError('contract', 'The origin root requires an explicit root scope (data-scope="/" or scope: "/").');
  }
  if (requestedScope !== undefined && (requestedScope !== '/' || scope.pathname !== '/')) {
    throw loadError('contract', 'Explicit scope "/" requires a service worker at the origin root.');
  }
  return { url, scope };
}

async function controllerFor(url, scope, signal) {
  const registry = navigator.serviceWorker;
  const controller = () => {
    const value = registry.controller;
    if (value && value.scriptURL !== url.href) {
      throw loadError('contract', 'This page is controlled by another service worker.');
    }
    return value;
  };
  const existing = controller();
  if (existing) {
    const current = await wait(registry.getRegistration(), signal);
    if (current?.scope !== scope.href) throw loadError('contract', 'The controlling service worker uses a different scope.');
    return existing;
  }

  const registrations = await wait(registry.getRegistrations(), signal);
  for (const registration of registrations) {
    if (registration.scope !== scope.href && !location.href.startsWith(registration.scope)) continue;
    const workers = [registration.active, registration.waiting, registration.installing].filter(Boolean);
    if (registration.scope !== scope.href || workers.some((worker) => worker.scriptURL !== url.href)) {
      throw loadError('contract', 'A different service worker is registered for this page.');
    }
  }

  const registration = await wait(registry.register(url.href, { scope: scope.href, type: 'module', updateViaCache: 'none' }), signal);
  const controlled = controller();
  if (controlled) return controlled;
  let changed;
  const control = new Promise((resolve, reject) => {
    changed = () => {
      try {
        const current = controller();
        if (current) resolve(current);
        else if (![registration.installing, registration.waiting, registration.active].some((worker) =>
          worker && worker.state !== 'redundant')) reject(loadError('worker', 'The service worker could not install its shell.'));
      } catch (error) { reject(error); }
    };
    registry.addEventListener('controllerchange', changed);
    registration.installing?.addEventListener('statechange', changed);
    changed();
  });
  const installing = registration.installing;
  try { return await wait(control, signal); }
  finally {
    registry.removeEventListener('controllerchange', changed);
    installing?.removeEventListener('statechange', changed);
  }
}

async function handshake(controller, site, signal) {
  const { port1, port2 } = new MessageChannel();
  const reply = new Promise((resolve, reject) => {
    port1.onmessage = ({ data }) => resolve(data);
    port1.onmessageerror = () => reject(loadError('protocol', 'Invalid service worker handshake.'));
    controller.postMessage({ type: 'juliaw:hello' }, [port2]);
  });
  try {
    const received = await wait(reply, signal);
    if (received?.protocol !== site.protocol || received?.revision !== site.revision) {
      throw loadError('protocol', 'The page and its controlling service worker use different kit revisions.');
    }
  } finally { port1.close(); }
}

function localFetch(url, options) {
  return fetch(url, { credentials: 'omit', cache: 'no-store', redirect: 'error', ...options });
}

function deepFreeze(value) {
  for (const child of Object.values(value)) if (child && typeof child === 'object') deepFreeze(child);
  return Object.freeze(value);
}

export function delivery(moduleURL, pageOrigin, options) {
  const url = new URL(moduleURL);
  if (!/^https?:$/.test(url.protocol) || url.origin === pageOrigin) return workerLocation(options.sw, options.scope);
  if (options.sw !== undefined || options.scope !== undefined || options.assets === 'cache-only') {
    throw loadError('contract', 'Service worker settings and cache-only mode require a self-hosted loader.');
  }
  return { scope: new URL('../', url) };
}

const workerPin = {"size":221578,"sha256":"cae60ad0a540a16ff5bacaa7f4b9aefbdf2cd68036e88b6f9e1abcac17c7e427"};

async function verifiedWorker(scope, signal) {
  const url = new URL('cdn-worker.mjs', scope);
  let bytes;
  try {
    const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    if (response.status !== 200 || response.headers.has('Content-Range')) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    bytes = await readBounded(response, { exact: workerPin.size });
  } catch (error) {
    throw loadError(error.integrity ? 'integrity' : 'network', `Could not load the Julia worker: ${error.message}`);
  }
  if (await sha256(bytes) !== workerPin.sha256) throw loadError('integrity', 'Julia worker digest mismatch.');
  const source = new Blob([bytes], { type: 'text/javascript' });
  return () => {
    const blob = URL.createObjectURL(source);
    try { return new Worker(blob, { type: 'module', name: 'julia' }); }
    finally { setTimeout(() => URL.revokeObjectURL(blob), 0); }
  };
}

async function metadata(base, path, file, cache, signal) {
  let bytes;
  if (cache) {
    const reader = assetReader({ descriptor: { files: [{ ...file, path }] }, cacheName: cache.name,
      sources: [{ kind: 'base', url: base.href, release: true }], fetch: localFetch, progress() {}, signal });
    bytes = await reader.bytes(path);
  } else {
    const url = new URL(path, base);
    const response = await localFetch(url, { signal });
    checkKitResponse(response, url);
    bytes = await readBounded(response, { exact: file.size });
    if (await sha256(bytes) !== file.sha256) throw loadError('integrity', `Digest mismatch for ${path}.`);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

export async function prepareDistribution(options = {}) {
  const signal = deadline(options.signal, 60000);
  try {
    signal.throwIfAborted();
    if (!globalThis.isSecureContext || !globalThis.crypto?.subtle) {
      throw loadError('unsupported', 'Julia requires Web Crypto on HTTPS or loopback.');
    }
    const { url, scope } = delivery(import.meta.url, location.origin, options);
    const siteURL = new URL('src/site.mjs', scope);
    const site = url ? await wait(import(/* @vite-ignore */ siteURL.href), signal) : cdnSite;
    const selected = site.selection(options);
    if (url) {
      if (!navigator.serviceWorker) throw loadError('unsupported', 'Self-hosted Julia requires service workers.');
      const controller = await controllerFor(url, scope, signal);
      await handshake(controller, site, signal);
    }
    const base = url ? site.assetBase(scope, selected) : new URL(site.mirrorList[selected.mirrorID]);
    const cache = url ? false : Object.freeze({ name: 'juliaw:cdn:v1', prune: false });
    const worker = url ? new URL('src/worker.mjs', scope).href : await verifiedWorker(scope, signal);
    const path = url ? 'distribution.json' : selected.pin.url;
    const pin = Object.freeze({ size: selected.pin.size, sha256: selected.pin.sha256, url: new URL(path, base).href });
    const descriptor = deepFreeze(validateRelease(await metadata(base, path, pin, cache, signal), selected.pin));
    const support = await probe(descriptor, { mirror: base, worker, signal });
    if (!support.supported) throw new JuliaError('unsupported', support.message, { stage: 'probe', missing: support.missing });

    const packaging = descriptor.files.find((file) => file.path === descriptor.image.packaging);
    checkPackaging(descriptor, await metadata(base, url ? packaging.path : objectKey(packaging).key, packaging, cache, signal));

    const mirror = (file) => new URL(objectKey(file).key, base);
    Object.defineProperty(mirror, releaseMirror, { value: true });
    const sessionOptions = Object.freeze(url ? { distribution: pin, mirror: base.href, cache, worker } :
      { distribution: descriptor, mirror, cache, worker });
    const offline = site.assetBase(scope, { ...selected, assets: 'cache-only' });
    const records = [{ path: 'distribution.json', size: pin.size },
      ...descriptor.files.filter(file => file.role !== 'library-source')];
    const source = descriptor.files.find(file => file.role === 'library-source');
    const offlineRecords = includeLibrarySources => includeLibrarySources && source ? [...records, source] : records;
    let released = false;
    function requireOfflineSupport() {
      if (released) throw loadError('closed', 'This preparation handle has been released.');
      if (!url) throw loadError('unsupported', 'Saving the page offline requires a self-hosted service worker.');
    }
    async function offlineStatus({ includeLibrarySources = false } = {}) {
      requireOfflineSupport();
      const status = await localFetch(new URL(site.namespace + 'shell', scope));
      if (!status.ok) throw loadError('storage', 'The controlling service worker could not check the offline shell.');
      const missing = await status.json();
      let bytes = 0;
      for (const file of offlineRecords(includeLibrarySources)) {
        const response = await localFetch(new URL(file.path, offline), { method: 'HEAD' });
        if (response.ok && response.headers.get('X-Juliaw-Cache') === 'hit') bytes += file.size;
        else missing.push(file.path);
      }
      return { complete: missing.length === 0, bytes, missing };
    }
    async function saveOffline({ signal: abort, includeLibrarySources = false } = {}) {
      requireOfflineSupport();
      const saving = deadline(abort, 600000);
      const files = offlineRecords(includeLibrarySources);
      try {
        saving.throwIfAborted();
        navigator.storage?.persist?.().catch(() => false);
        if (selected.assets === 'online') {
          const shell = await localFetch(new URL(site.namespace + 'shell', scope), { method: 'POST', signal: saving });
          if (!shell.ok) throw loadError('storage', 'Could not save the offline shell.');
          const info = await wait(offlineStatus({ includeLibrarySources }), saving);
          const storage = await wait(navigator.storage?.estimate?.().catch(() => null), saving);
          const missingBytes = files.reduce((sum, file) => sum + file.size, 0) - info.bytes;
          if (storage?.quota !== undefined && storage.quota - storage.usage < missingBytes) {
            throw loadError('storage', 'Storage quota is too small to save this release.');
          }
          for (const file of files.filter(({ path }) => info.missing.includes(path))) {
            const fileURL = new URL(file.path, base);
            const response = await localFetch(fileURL, { method: 'HEAD', signal: saving });
            checkKitResponse(response, fileURL);
            if (response.headers.get('X-Juliaw-Cache') === 'unstored') {
              throw loadError('storage', `Could not cache ${file.path}.`);
            }
          }
        }
        const status = await wait(offlineStatus({ includeLibrarySources }), saving);
        if (!status.complete) throw loadError('storage', `Offline save is incomplete: ${status.missing.join(', ')}`);
      } catch (error) { throw asLoadError(error, saving); }
    }
    return Object.freeze({ kind: 'prepared', descriptor, pin, options: sessionOptions, offlineStatus, saveOffline,
      async release() { released = true; } });
  } catch (error) { throw asLoadError(error, signal); }
}

export async function loadJulia(options = {}, onProgress) {
  const assets = await prepareDistribution(options);
  let session;
  const signal = deadline(options.signal, 600000);
  let offPrompt, offEnd, offProgress;
  try {
    if (assets.descriptor.protocols?.repl !== 1) throw loadError('protocol', 'This release does not provide REPL protocol 1.');
    session = createJulia({ ...options.session, ...assets.options, terminal: { cols: 80, rows: 24 }, args: [] });
    const prompted = new Promise((resolve, reject) => {
      offPrompt = session.on('prompt', resolve);
      offEnd = session.on('end', (end) => reject(end.kind === 'crash' ? end.error :
        new JuliaError('julia', `Julia ended (${end.kind}) before its first prompt.`, { stage: 'start' })));
    });
    prompted.catch(() => {});
    if (onProgress) offProgress = session.on('progress', onProgress);
    await session.boot({ signal });
    await wait(prompted, signal);
    return Object.freeze({ kind: 'repl', session, assets });
  } catch (error) {
    await session?.terminate();
    await assets.release();
    throw asLoadError(error, signal);
  } finally {
    offPrompt?.();
    offEnd?.();
    offProgress?.();
  }
}
