// The dedicated worker that runs one Julia session, or answers one describe or
// probe request. The page side is index.mjs; the protocol is in PROTOCOL.md.
// Every message is checked here before use: the descriptor is read and
// validated, the launch configuration derived, and the output stream parsed.
import { relayLoopback } from '../host/loopback.mjs';
import { boot, errorText } from '../host/web-run.mjs';
import { memoryIs64 } from '../host/instance.mjs';
import { detect, support } from './features.mjs';
import { HOST_REQUIRES, JuliaError, checkPackaging, launchConfig, mirrorBase, randomToken } from './descriptor.mjs';
import { assetReader, canStageImage, readBounded, resolveDistribution, withImageStaging } from './assets.mjs';
import { terminalFilter } from './osc.mjs';

const BASE = 'https://julia-distribution.invalid/';
const PENDING_MESSAGES = 4096;
const PENDING_BYTES = 64 << 20;
const FILE_LIMIT = 1 << 30;
const netFetch = globalThis.fetch.bind(globalThis);
// Guest downloads (web.mjs) call globalThis.fetch; image loading never does.
let guestFetch = () => Promise.reject(new TypeError('network access is off for this Julia session'));
globalThis.fetch = (input, init) => guestFetch(input, init);

const post = (m, transfer) => postMessage(m, transfer ?? []);
const failure = (error, stage) => {
  let inner = error;
  while (inner && !(inner instanceof JuliaError)) inner = inner.cause;
  if (inner) return { ...inner.toJSON(), stage: inner.stage ?? stage };
  if (error?.name === 'AbortError') return { code: 'cancelled', message: 'start was cancelled', stage };
  return { code: stage === 'run' ? 'trap' : 'julia', message: String(error?.message ?? error), stage, stack: errorText(error) };
};
const protocolError = (why) => new JuliaError('protocol', `invalid message from the page: ${why}`, { stage: 'protocol' });

// --- message checks ----------------------------------------------------------
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isIndex = (n) => Number.isSafeInteger(n) && n >= 0;
const isHash = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const isStrings = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string');
const isDim = (n) => Number.isInteger(n) && n > 0 && n <= 10000;

function checkSpec(spec) {
  if (!isObject(spec)) throw protocolError('distribution');
  if (spec.kind === 'url') { if (typeof spec.url !== 'string') throw protocolError('distribution url'); }
  else if (spec.kind === 'pin') {
    if (!isHash(spec.sha256) || !isIndex(spec.size) || (spec.url !== undefined && typeof spec.url !== 'string')) throw protocolError('pin');
  } else if (spec.kind === 'object') { if (!isObject(spec.descriptor)) throw protocolError('descriptor'); }
  else throw protocolError('distribution kind');
}

function checkSources(sources) {
  if (!Array.isArray(sources) || sources.length > 64) throw protocolError('sources');
  return sources.map((s) => {
    if (s?.kind === 'base' && typeof s.url === 'string') return { kind: 'base', url: mirrorBase(s.url) };
    if (s?.kind === 'hook' && isIndex(s.index) && (s.release === undefined || typeof s.release === 'boolean')) {
      return { kind: 'hook', index: s.index, release: s.release === true };
    }
    throw protocolError('source');
  });
}

const fileValue = (v) => typeof v === 'string' || v instanceof Uint8Array || v instanceof ArrayBuffer ||
  (typeof Blob === 'function' && v instanceof Blob) || v instanceof ReadableStream;

function checkOptions(o) {
  if (!isObject(o)) throw protocolError('options');
  const allowed = ['args', 'env', 'files', 'home', 'network', 'terminal', 'richDisplay', 'imageStagingBytes', 'cache'];
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw protocolError(`option ${k}`);
  if (o.args !== undefined && !isStrings(o.args)) throw protocolError('args');
  if (o.env !== undefined && (!isObject(o.env) || !Object.values(o.env).every((v) => typeof v === 'string'))) throw protocolError('env');
  if (o.files !== undefined && (!isObject(o.files) || !Object.values(o.files).every(fileValue))) throw protocolError('files');
  if (o.home !== undefined && (!isObject(o.home) || typeof o.home.kind !== 'string' ||
      (o.home.flush !== undefined && o.home.flush !== 'prompt' && o.home.flush !== 'manual'))) throw protocolError('home');
  if (o.network !== undefined && (!isObject(o.network) || typeof o.network.mode !== 'string')) throw protocolError('network');
  if (o.terminal !== undefined && o.terminal !== null && (!isObject(o.terminal) || !isDim(o.terminal.cols) || !isDim(o.terminal.rows)))
    throw protocolError('terminal');
  if (o.richDisplay !== undefined && typeof o.richDisplay !== 'boolean' &&
      !(typeof o.richDisplay === 'string' && /^[\w-]{1,64}$/.test(o.richDisplay))) throw protocolError('richDisplay');
  if (o.imageStagingBytes !== undefined && !isIndex(o.imageStagingBytes)) throw protocolError('imageStagingBytes');
  if (o.cache !== undefined && o.cache !== false && (!isObject(o.cache) ||
      (o.cache.name !== undefined && (typeof o.cache.name !== 'string' || o.cache.name.length > 256)) ||
      (o.cache.prune !== undefined && typeof o.cache.prune !== 'boolean'))) throw protocolError('cache');
  return o;
}

const RUN_MESSAGES = {
  input: (m) => typeof m.data === 'string' || m.data instanceof Uint8Array || (typeof Blob === 'function' && m.data instanceof Blob),
  eof: () => true,
  interrupt: () => true,
  resize: (m) => isDim(m.cols) && isDim(m.rows),
  store: (m) => isIndex(m.id) && ['flush', 'status', 'export'].includes(m.op),
};

// --- state -------------------------------------------------------------------
let session = null;
let stage = 'new';
const startup = new AbortController();
const pending = [];
let pendingBytes = 0;
const hookCalls = new Map();
startup.signal.addEventListener('abort', () => {
  for (const resolve of hookCalls.values()) resolve({ error: 'cancelled' });
  hookCalls.clear();
});
let hookCount = 0;
let nextHook = 0;
let sequence = 0;

function resolveHook(index, file) {
  if (index >= hookCount) return Promise.resolve({ error: 'no such mirror function' });
  return new Promise((resolve) => {
    const id = ++nextHook;
    hookCalls.set(id, resolve);
    post({ type: 'resolve', id, index, file });
  });
}

function hookAnswer(m) {
  const kinds = ['url', 'stream', 'skip', 'error'].filter((k) => m[k] !== undefined);
  if (!isIndex(m.id) || kinds.length !== 1) throw protocolError('resolve-result');
  if (m.skip !== undefined && m.skip !== true) throw protocolError('resolve-result skip');
  if (m.error !== undefined && typeof m.error !== 'string') throw protocolError('resolve-result error');
  if (m.stream !== undefined && !(m.stream instanceof ReadableStream)) throw protocolError('resolve-result stream');
  if (m.url !== undefined) {
    let u;
    try { u = new URL(m.url); } catch { return { id: m.id, error: 'the mirror function returned an invalid URL' }; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { id: m.id, error: `the mirror function returned a ${u.protocol} URL` };
    return { id: m.id, url: u.href };
  }
  return { ...m };
}

function codeStream(pieces, assets) {
  let i = 0;
  let next = null;
  const fetchPiece = (k) => {
    const p = assets.bytes(pieces[k].file).then((bytes) => {
      assets.forget(pieces[k].file);
      return bytes.subarray(pieces[k].offset, pieces[k].offset + pieces[k].length);
    });
    // Streaming compilation replaces a stream's error with its own, so the cause is recorded here.
    p.catch((error) => startup.abort(error));
    return p;
  };
  return new ReadableStream({
    async pull(out) {
      if (i >= pieces.length) { out.close(); return; }
      const current = next ?? fetchPiece(i);
      next = i + 1 < pieces.length ? fetchPiece(i + 1) : null;
      i++;
      out.enqueue(await current);
    },
  }, { highWaterMark: 0 });
}

function guardNetwork(network) {
  if (network.mode !== 'packages') return;
  const prefix = network.proxyURL.endsWith('/') ? network.proxyURL : network.proxyURL + '/';
  guestFetch = (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (!(url.href + '/').startsWith(prefix) && !url.href.startsWith(prefix))
      return Promise.reject(new TypeError(`${url.origin}${url.pathname}: only the package proxy is reachable`));
    if (method !== 'GET' && method !== 'HEAD') return Promise.reject(new TypeError(`${method}: not allowed to the package proxy`));
    return netFetch(input, { ...init, credentials: 'omit', redirect: 'error' });
  };
}

async function fileBytes(value) {
  if (typeof value === 'string') return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value instanceof ReadableStream) return readBounded(new Response(value), { max: FILE_LIMIT, signal: startup.signal });
  if (value.size > FILE_LIMIT) throw new JuliaError('contract', `a guest file of ${value.size} bytes is over the 1 GiB limit`, { stage: 'start' });
  return new Uint8Array(await value.arrayBuffer());
}

function flusher(mounts) {
  let running = null, again = false;
  const run = () => {
    running = Promise.all(mounts.map((p) => { p.requireWriter(); return p.flush(); }))
      .catch(() => {})
      .finally(() => { running = null; if (again) { again = false; run(); } });
  };
  return () => { if (running) again = true; else run(); };
}

async function start({ spec, sources: rawSources, hooks, options }) {
  const t0 = performance.now();
  const times = {};
  const mark = (k) => { times[k] = Math.round(performance.now() - t0); };
  stage = 'describe';
  checkSpec(spec);
  const sources = checkSources(rawSources);
  if (!isIndex(hooks) || hooks > 64) throw protocolError('hooks');
  hookCount = hooks;
  checkOptions(options);
  const bases = sources.filter((s) => s.kind === 'base').map((s) => s.url);
  const resolved = await resolveDistribution(spec, bases, { fetch: netFetch, signal: startup.signal, hasHooks: hooks > 0 });
  const descriptor = resolved.descriptor;
  const mirrors = sources.length ? sources : resolved.bases.map((url) => ({ kind: 'base', url }));
  const rich = options.richDisplay && descriptor.features?.richDisplay
    ? (typeof options.richDisplay === 'string' ? options.richDisplay : randomToken()) : null;
  const config = launchConfig(descriptor, { ...options, richDisplay: rich });
  post({ type: 'described', descriptor, richDisplay: rich });
  mark('described');

  stage = 'probe';
  const s = support(await detect(), descriptor.requires);
  if (!s.supported) throw new JuliaError('unsupported', s.message, { stage, missing: s.missing });
  mark('probed');
  stage = 'fetch';
  let lastPost = 0, total = descriptor.totalBytes;
  const progress = ({ loaded, cached, received }) => {
    const now = performance.now();
    if (now - lastPost < 100 && loaded + cached < total) return;
    lastPost = now;
    post({ type: 'progress', phase: 'fetch', loaded: loaded + cached, total, cached, received });
  };
  const cacheName = options.cache === false ? null : (options.cache?.name ?? `julia-distribution:${descriptor.name}`);
  const assets = assetReader({ descriptor, sources: mirrors, resolve: resolveHook, cacheName,
    prune: options.cache?.prune ?? true, progress, fetch: netFetch, signal: startup.signal });
  const stored = assets.stored(descriptor.files.map((f) => f.path));
  let packaging;
  try { packaging = JSON.parse(new TextDecoder().decode(await assets.bytes(descriptor.image.packaging))); }
  catch (e) { if (e instanceof JuliaError) throw e; throw new JuliaError('integrity', `packaging: ${e.message}`, { stage: 'verify' }); }
  checkPackaging(descriptor, packaging);
  const bootPaths = [descriptor.image.packaging, descriptor.image.manifest,
    ...Object.keys(packaging.carriers), ...Object.values(descriptor.image.libraries ?? {})];
  const records = new Map(descriptor.files.map(file => [file.path, file]));
  const bootRecords = bootPaths.map(path => records.get(path));
  total = bootRecords.reduce((n, file) => n + file.size, 0);
  const isStored = new Set(await stored);
  post({ type: 'stage', stage: 'fetch', files: bootRecords.map(({ path, size }) => ({
    path, size, stored: isStored.has(path),
  })) });
  mark('packaging');

  const stageImage = spec.kind === 'pin' && canStageImage(packaging, options.imageStagingBytes);
  const first = packaging.code.pieces[0];
  const head = (await assets.bytes(first.file)).subarray(first.offset, first.offset + first.length);
  const is64 = memoryIs64(head);
  if (is64 !== (descriptor.target === 'wasm64-wasip1'))
    throw new JuliaError('contract', `the module's memory is ${is64 ? 'wasm64' : is64 === false ? 'wasm32' : 'unknown'}; the descriptor says ${descriptor.target}`,
      { stage: 'verify', expected: descriptor.target, found: is64 ? 'wasm64-wasip1' : 'wasm32-wasip1' });

  const module = new URL(packaging.module, BASE).href;
  const manifestURL = module + '.data.json';
  if (new URL(packaging.manifest, BASE).href !== manifestURL)
    throw new JuliaError('integrity', 'the image manifest is not where the host looks for it', { stage: 'verify' });
  const imageDir = new URL('./', module).href;
  let parts = packaging.fs.parts.map((part) => assets.bytes(part.file).then((bytes) => {
    assets.forget(part.file);
    return bytes.subarray(part.offset, part.offset + part.length);
  }));
  for (const p of parts) p.catch(() => {});
  const guestIndex = new Map(packaging.fs.files.map((f, i) => [f[0], i]));
  let supplied = [];
  let spare = null;
  async function chunkBytes(chunk) {
    const bytes = await assets.bytes(chunk.file);
    assets.forget(chunk.file);
    return bytes.subarray(chunk.offset, chunk.offset + chunk.length);
  }
  const candidate = stageImage ? {
    read(chunk) {
      const range = packaging.chunks[chunk.name];
      if (!range || range.length !== chunk.size)
        throw new JuliaError('integrity', `invalid packaged range for ${chunk.name}`, { stage: 'verify' });
      return chunkBytes(range);
    },
  } : null;
  async function fetchAsset(url) {
    url = String(url);
    if (url.startsWith('vfs:')) {
      const [, part, offset, length] = packaging.fs.files[Number(url.slice(4))];
      return new Response((await parts[part]).subarray(offset, offset + length));
    }
    if (url.startsWith('mem:')) return new Response(await supplied[Number(url.slice(4))]);
    if (url.startsWith('dist:')) return new Response(await assets.bytes(url.slice(5)));
    if (url === module) {
      let stream;
      if (spare) { stream = spare; spare = null; }
      else [stream, spare] = codeStream(packaging.code.pieces, assets).tee();
      return new Response(stream, { headers: { 'content-type': 'application/wasm', 'content-length': String(packaging.code.size) } });
    }
    if (url === manifestURL) return new Response(await assets.bytes(packaging.manifest));
    if (url.startsWith(imageDir)) {
      const name = decodeURIComponent(url.slice(imageDir.length));
      const library = Object.hasOwn(packaging.libraries ?? {}, name) ? packaging.libraries[name] : null;
      if (library) return new Response(await assets.bytes(library.file), { headers: { 'content-type': 'application/wasm' } });
      const chunk = Object.hasOwn(packaging.chunks, name) ? packaging.chunks[name] : null;
      if (chunk) return new Response(await chunkBytes(chunk));
    }
    return new Response(null, { status: 404 });
  }

  const files = config.files.map((f) => {
    if (f.dist !== undefined) return { path: f.path, url: 'dist:' + f.dist };
    if (f.data !== undefined) {
      const p = fileBytes(f.data);
      p.catch(() => {});
      supplied.push(p);
      return { path: f.path, url: 'mem:' + (supplied.length - 1) };
    }
    return { path: f.path, text: f.text };
  });
  const bundles = config.bundles.map(({ file, at }) => {
    const i = guestIndex.get(file);
    if (i === undefined) throw new JuliaError('integrity', `bundle ${file} is not a guest file of the image`, { stage: 'verify' });
    return { url: 'vfs:' + i, at };
  });
  const guestFiles = packaging.fs.files.map(([path], i) => ({ path, url: 'vfs:' + i }))
    .filter((f, i) => !config.bundles.some((b) => guestIndex.get(b.file) === i));
  guardNetwork(config.network);
  stage = 'start';
  const reached = (name) => { stage = name; post({ type: 'stage', stage: name }); };
  // The host reports memory only once instantiation has succeeded. The call itself tells an image
  // that did not compile from one whose memory could not be allocated. The stack probe has no imports.
  const { instantiate } = WebAssembly;
  WebAssembly.instantiate = (module, imports) => {
    if (imports) { WebAssembly.instantiate = instantiate; reached('instantiate'); }
    return instantiate(module, imports);
  };
  const imageFailed = (error) => {
    // Ending the start for another reason aborts the image too. That reason is the one to report.
    if (error?.name === 'AbortError') return;
    if (stage === 'start') stage = 'compile';
    startup.abort(error);
  };
  let flushHome = null;
  const filters = new Map();
  const filter = (fd) => {
    let f = filters.get(fd);
    if (!f) filters.set(fd, f = terminalFilter({ channel: rich }));
    return f;
  };
  const out = (fd, u8) => {
    const { bytes, events } = filter(fd).push(u8);
    if (bytes) post({ type: 'out', fd, bytes, sequence: ++sequence }, [bytes.buffer]);
    for (const e of events) {
      if (e.mime !== undefined) post({ type: 'display', mime: e.mime, bytes: e.bytes }, [e.bytes.buffer]);
      else if (e.mark === 'B') post({ type: 'prompt' });
      else if (e.mark === 'C') post({ type: 'running' });
      else if (e.mark === 'D') flushHome?.();
    }
  };
  const progressTimer = setInterval(() => {
    if (assets.loaded + assets.cached >= total) {
      post({ type: 'progress', phase: 'start', loaded: total, total, cached: assets.cached, received: assets.received });
      clearInterval(progressTimer);
    }
  }, 250);
  try {
    session = await withImageStaging(candidate, staging => boot({
      module, args: config.args, env: config.env, dirs: config.dirs, persist: config.persist,
      files: [...guestFiles, ...files], bundles, readOnly: config.readOnly, terminal: config.terminal,
      downloadOrigin: config.network.mode === 'packages' ? new URL(config.network.proxyURL).origin : null,
      verifyImage: true,
    }, out, { fetchAsset, staging, expectedCode: descriptor.image.code, signal: startup.signal,
      onMemory: () => reached('place'), onImageError: imageFailed }));
  } finally {
    WebAssembly.instantiate = instantiate;
    parts = null;
    supplied = null;
    spare?.cancel().catch(() => {});
    spare = null;
    clearInterval(progressTimer);
  }
  if (session.persist.length && options.home?.flush !== 'manual') flushHome = flusher(session.persist);
  mark('started');
  serverPort = descriptor.features?.server?.port;
  stage = 'run';
  post({ type: 'progress', phase: 'run', loaded: total, total, cached: assets.cached, received: assets.received });
  post({ type: 'started', times: { ...times, host: session.times }, downloaded: assets.loaded, cached: assets.cached,
    persistent: session.persist.map((p) => p.stats()) });
  for (const m of pending.splice(0)) handle(m);
  pendingBytes = 0;
  let code;
  try {
    code = await session.run.done;
  } catch (error) {
    post({ type: 'crash', error: { code: 'storage', message: String(error.message ?? error), stage: 'close' } });
    return;
  }
  const trap = session.run.failure;
  if (trap) post({ type: 'crash', error: { code: 'trap', message: String(trap.message ?? trap), stage: 'run', stack: errorText(trap) } });
  else post({ type: 'exit', code });
}

async function store(m) {
  const mounts = session.persist;
  try {
    let result;
    if (m.op === 'flush') {
      for (const p of mounts) p.requireWriter();
      await Promise.all(mounts.map((p) => p.flush()));
    } else if (m.op === 'status') {
      result = mounts.map((p) => p.stats());
    } else {
      if (!mounts.length) throw new Error('the home is not persistent: nothing to export');
      result = mounts[0].exportTar();
      post({ type: 'store', id: m.id, result }, [result.buffer]);
      return;
    }
    post({ type: 'store', id: m.id, result });
  } catch (error) {
    post({ type: 'store', id: m.id, error: errorText(error) });
  }
}

// Set while a Blob given as input is still being read: later input waits.
let inputChain = null;
function input(sys, data) {
  const encode = (d) => typeof d === 'string' ? new TextEncoder().encode(d) : d;
  const isBlob = typeof Blob === 'function' && data instanceof Blob;
  if (!inputChain && !isBlob) { sys.input(encode(data)); return; }
  const p = (inputChain ?? Promise.resolve())
    .then(async () => sys.input(isBlob ? new Uint8Array(await data.arrayBuffer()) : encode(data)))
    .catch(() => {});
  inputChain = p;
  p.then(() => { if (inputChain === p) inputChain = null; });
}

function handle(m) {
  const { sys } = session;
  if (m.type === 'input') input(sys, m.data);
  else if (m.type === 'eof') { if (inputChain) inputChain.then(() => sys.endInput()); else sys.endInput(); }
  else if (m.type === 'interrupt') sys.interrupt();
  else if (m.type === 'resize') sys.resize(m.cols, m.rows);
  else if (m.type === 'store') store(m);
}

function queue(m) {
  pendingBytes += m.data?.length ?? m.data?.size ?? 0;
  if (pending.length >= PENDING_MESSAGES || pendingBytes > PENDING_BYTES) throw protocolError('too much input before Julia started');
  pending.push(m);
}

async function answer(type, f) {
  try { post({ type, ...(await f()) }); }
  catch (error) { post({ type, error: failure(error, type === 'probe-result' ? 'probe' : 'describe') }); }
}

let role = null;
let serverPort;
const streams = new Map();
self.onmessage = async ({ data: m }) => {
  try {
    if (!isObject(m) || typeof m.type !== 'string') throw protocolError('not a message');
    if (m.type === 'probe' || m.type === 'describe') {
      if (role) throw protocolError(`${m.type} after ${role}`);
      role = m.type;
      if (m.spec !== null || m.type === 'describe') checkSpec(m.spec);
      if (!isStrings(m.bases) || m.bases.length > 64) throw protocolError('bases');
      const bases = m.bases.map((b) => mirrorBase(b));
      if (m.hasHooks !== undefined && typeof m.hasHooks !== 'boolean') throw protocolError('hasHooks');
      const describe = () => resolveDistribution(m.spec, bases, { fetch: netFetch, hasHooks: m.hasHooks });
      if (m.type === 'describe') answer('describe-result', async () => ({ descriptor: (await describe()).descriptor }));
      else answer('probe-result', async () => {
        const requires = m.spec === null ? HOST_REQUIRES : (await describe()).descriptor.requires;
        return { support: support(await detect(), requires) };
      });
      return;
    }
    if (m.type === 'resolve-result') {
      const a = hookAnswer(m);
      hookCalls.get(a.id)?.(a);
      hookCalls.delete(a.id);
      return;
    }
    if (m.type === 'boot') {
      if (role) throw protocolError(`boot after ${role}`);
      role = 'boot';
      try { await start(m); }
      catch (error) {
        startup.abort(error);
        post({ type: 'crash', error: failure(startup.signal.reason, stage) });
      }
      return;
    }
    if (m.type === 'cancel') { startup.abort(); return; }
    if (m.type === 'loopback' && serverPort && stage === 'run') {
      if (m.op === 'connect' && m.port !== serverPort) throw protocolError('server port');
      relayLoopback(session.sys.loopback, streams, m, post);
      return;
    }
    const check = RUN_MESSAGES[m.type];
    if (!check || !check(m)) throw protocolError(m.type);
    if (session && stage === 'run') handle(m);
    else queue(m);
  } catch (error) {
    post({ type: 'crash', error: failure(error, 'protocol') });
  }
};
post({ type: 'loaded' });
