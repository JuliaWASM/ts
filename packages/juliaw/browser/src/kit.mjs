import { createJulia, probe, JuliaError } from './session.mjs';
import { checkPackaging, validateDescriptor } from './descriptor.mjs';
import { checkKitResponse, readBounded, sha256 } from './assets.mjs';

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

export async function prepareDistribution(options = {}) {
  const signal = deadline(options.signal, 60000);
  try {
    signal.throwIfAborted();
    if (!globalThis.isSecureContext || !globalThis.navigator?.serviceWorker || !globalThis.crypto?.subtle) {
      throw loadError('unsupported', 'Julia requires service workers and Web Crypto on HTTPS or loopback.');
    }
    const { url, scope } = workerLocation(options.sw, options.scope);
    const siteURL = new URL('src/site.mjs', scope);
    const site = await wait(import(/* @vite-ignore */ siteURL.href), signal);
    const selected = site.selection(options);
    const controller = await controllerFor(url, scope, signal);
    await handshake(controller, site, signal);
    const base = site.assetBase(scope, selected);
    const worker = new URL('src/worker.mjs', scope).href;
    const pin = Object.freeze({ size: selected.pin.size, sha256: selected.pin.sha256,
      url: new URL('distribution.json', base).href });
    const res = await localFetch(pin.url, { signal });
    checkKitResponse(res, pin.url);
    const bytes = await readBounded(res, { exact: pin.size });
    if (await sha256(bytes) !== pin.sha256) throw loadError('integrity', 'The descriptor digest does not match the installed pin.');
    const descriptor = deepFreeze(validateDescriptor(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))));
    const support = await probe(descriptor, { mirror: base, worker, signal });
    if (!support.supported) throw new JuliaError('unsupported', support.message, { stage: 'probe', missing: support.missing });

    const packaging = descriptor.files.find((file) => file.path === descriptor.image.packaging);
    const packagingURL = new URL(packaging.path, base);
    const metadata = await localFetch(packagingURL, { signal });
    checkKitResponse(metadata, packagingURL);
    const packagingBytes = await readBounded(metadata, { exact: packaging.size });
    if (await sha256(packagingBytes) !== packaging.sha256) throw loadError('integrity', 'The packaging digest does not match the descriptor.');
    checkPackaging(descriptor, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(packagingBytes)));

    const sessionOptions = Object.freeze({ distribution: pin, mirror: base.href, cache: false, worker });
    const offline = site.assetBase(scope, { ...selected, assets: 'cache-only' });
    const records = [{ path: 'distribution.json', size: pin.size }, ...descriptor.files];
    let released = false;
    function usable() {
      if (released) throw loadError('closed', 'This preparation handle has been released.');
    }
    async function offlineStatus() {
      usable();
      const status = await localFetch(new URL(site.namespace + 'shell', scope));
      if (!status.ok) throw loadError('storage', 'The controlling service worker could not check the offline shell.');
      const missing = await status.json();
      let bytes = 0;
      for (const file of records) {
        const response = await localFetch(new URL(file.path, offline), { method: 'HEAD' });
        if (response.ok && response.headers.get('X-Juliaw-Cache') === 'hit') bytes += file.size;
        else missing.push(file.path);
      }
      return { complete: missing.length === 0, bytes, missing };
    }
    async function saveOffline({ signal: abort } = {}) {
      usable();
      const saving = deadline(abort, 600000);
      try {
        saving.throwIfAborted();
        navigator.storage?.persist?.().catch(() => false);
        if (selected.assets === 'online') {
          const shell = await localFetch(new URL(site.namespace + 'shell', scope), { method: 'POST', signal: saving });
          if (!shell.ok) throw loadError('storage', 'Could not save the offline shell.');
          const info = await wait(offlineStatus(), saving);
          const storage = await wait(navigator.storage?.estimate?.().catch(() => null), saving);
          const missingBytes = records.reduce((sum, file) => sum + file.size, 0) - info.bytes;
          if (storage?.quota !== undefined && storage.quota - storage.usage < missingBytes) {
            throw loadError('storage', 'Storage quota is too small to save this release.');
          }
          for (const file of records.filter(({ path }) => info.missing.includes(path))) {
            const fileURL = new URL(file.path, base);
            const response = await localFetch(fileURL, { method: 'HEAD', signal: saving });
            checkKitResponse(response, fileURL);
            if (response.headers.get('X-Juliaw-Cache') === 'unstored') {
              throw loadError('storage', `Could not cache ${file.path}.`);
            }
          }
        }
        const status = await wait(offlineStatus(), saving);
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
