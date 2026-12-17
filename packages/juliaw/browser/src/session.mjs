// @julialang/juliaw: Julia (built for WebAssembly) in a dedicated worker.
// This module runs on the page's thread. It only normalizes options, posts
// messages and checks the worker's replies; reading and validating
// descriptors, downloading, hashing, compiling, running Julia and parsing its
// terminal output all happen in the worker (worker.mjs).
import { DESCRIPTOR_SCHEMA, HOST_CONTRACT, JuliaError, TARGETS, mirrorBase } from './descriptor.mjs';
import { releaseMirror } from './assets.mjs';
import { WorkerLoopback } from '../host/loopback.mjs';
import { loopbackFetch, makeLoopbackWebSocket } from './loopback-http.mjs';
import { FILE_OPS, MAX_FILE } from './guest-files.mjs';

export { JuliaError, DESCRIPTOR_SCHEMA, HOST_CONTRACT };
export const VERSION = '0.2.2';
export const workerURL = new URL('./worker.mjs', import.meta.url);

const PREBOOT_MESSAGES = 4096;
const PREBOOT_BYTES = 64 << 20;
const baseURL = () => globalThis.document?.baseURI ?? globalThis.location?.href;
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isIndex = (n) => Number.isSafeInteger(n) && n >= 0;
const isCount = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;

// Mirrors as worker sources: base URLs (absolute, checked) and hooks.
function mirrorSources(mirror) {
  if (mirror === undefined || mirror === null) return { sources: [], hooks: [] };
  const list = Array.isArray(mirror) ? mirror : [mirror];
  const hooks = [];
  const sources = list.map((m) => {
    if (typeof m === 'function') {
      hooks.push(m);
      return { kind: 'hook', index: hooks.length - 1, release: m[releaseMirror] === true };
    }
    return { kind: 'base', url: mirrorBase(m, baseURL()) };
  });
  return { sources, hooks };
}

// A distribution reference as a message: {kind: 'url'|'pin'|'object', …}.
function distributionSpec(distribution) {
  if (distribution instanceof URL || typeof distribution === 'string') {
    const text = String(distribution);
    if (!text) throw new JuliaError('contract', 'no distribution given');
    return { kind: 'url', url: new URL(text, baseURL()).href, relative: !/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : null };
  }
  if (!isObject(distribution)) throw new JuliaError('contract', 'no distribution given');
  if (distribution.schema !== undefined) return { kind: 'object', descriptor: distribution };
  const { url, sha256, size } = distribution;
  if (!/^[0-9a-f]{64}$/.test(sha256 ?? '') || !Number.isSafeInteger(size) || size < 0)
    throw new JuliaError('contract', 'a distribution pin needs sha256 (64 lowercase hex digits) and size');
  if (url !== undefined && typeof url !== 'string') throw new JuliaError('contract', 'a pin url must be a string');
  return { kind: 'pin', sha256, size, ...(url !== undefined ? { url } : {}) };
}

// The spec as the worker reads it: a relative descriptor name is looked up in
// each base mirror when there are any, otherwise resolved against the page.
function wireSpec(spec, sources) {
  if (spec.kind !== 'url') return spec;
  const bases = sources.some((s) => s.kind === 'base');
  return { kind: 'url', url: spec.relative && bases ? spec.relative : spec.url };
}

function makeWorker(option) {
  if (typeof option === 'function') return option();
  const url = new URL(option ?? workerURL, baseURL());
  const options = { type: 'module', name: 'julia' };
  if (!/^https?:$/.test(url.protocol) || url.origin === globalThis.location?.origin) {
    return new Worker(url, options);
  }
  // Static imports install the message handler before the first boot or probe event.
  const source = `import ${JSON.stringify(url.href)};`;
  const blob = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try { return new Worker(blob, options); }
  finally { setTimeout(() => URL.revokeObjectURL(blob), 0); }
}

function workerFailure(event, stage) {
  const why = event?.message ? `: ${event.message}` : stage === 'load'
    ? ' to load (check the worker URL, that it is served as JavaScript, and the Content-Security-Policy worker-src)' : '';
  return new JuliaError('worker', `the Julia worker failed${why}`, { stage });
}

const CRASH_FIELDS = ['missing', 'expected', 'found', 'path', 'attempts', 'stack'];
function remoteError(e, fallbackStage) {
  if (!isObject(e) || typeof e.code !== 'string' || typeof e.message !== 'string')
    return new JuliaError('protocol', 'the worker sent a malformed error', { stage: fallbackStage });
  const fields = { stage: typeof e.stage === 'string' ? e.stage : fallbackStage };
  for (const k of CRASH_FIELDS) if (e[k] !== undefined) fields[k] = e[k];
  return new JuliaError(e.code, e.message, fields);
}

// One request to a short-lived worker (describe, probe): resolves to the
// reply's `field`.
function ask(type, spec, sources, options, field) {
  if (typeof Worker !== 'function') return Promise.reject(new JuliaError('unsupported', 'Web Workers are not available', { stage: type }));
  const worker = makeWorker(options.worker);
  const signal = options.signal;
  return new Promise((resolve, reject) => {
    const done = (f, v) => { clearTimeout(timer); worker.terminate(); f(v); };
    const timer = setTimeout(() => done(reject, new JuliaError('worker', `the ${type} worker did not answer`, { stage: type })),
      options.timeoutMs ?? 60000);
    if (signal?.aborted) { done(reject, new JuliaError('cancelled', `${type} was cancelled`, { stage: type })); return; }
    signal?.addEventListener('abort', () => done(reject, new JuliaError('cancelled', `${type} was cancelled`, { stage: type })), { once: true });
    worker.onerror = (e) => { e.preventDefault?.(); done(reject, workerFailure(e, 'load')); };
    worker.onmessageerror = () => done(reject, new JuliaError('protocol', 'a message from the worker could not be read', { stage: type }));
    worker.onmessage = ({ data: m }) => {
      if (!isObject(m)) return done(reject, new JuliaError('protocol', 'the worker sent a malformed message', { stage: type }));
      if (m.type === 'loaded') return;
      if (m.type === 'crash') return done(reject, remoteError(m.error, type));
      if (m.type !== `${type}-result`) return done(reject, new JuliaError('protocol', `unexpected ${String(m.type)} from the worker`, { stage: type }));
      if (m.error !== undefined) return done(reject, remoteError(m.error, type));
      if (!isObject(m[field])) return done(reject, new JuliaError('protocol', `the worker's ${type} reply is malformed`, { stage: type }));
      done(resolve, m[field]);
    };
    worker.postMessage({ type, spec, bases: sources.filter((s) => s.kind === 'base').map((s) => s.url),
      hasHooks: sources.some((s) => s.kind === 'hook') });
  });
}

// The descriptor of `distribution`, read and checked (in a short-lived
// worker) without starting anything.
export async function describe(distribution, options = {}) {
  const { sources } = mirrorSources(options.mirror);
  const spec = distributionSpec(distribution);
  if (spec.kind === 'object' && !sources.length) throw new JuliaError('contract', 'a descriptor object needs a mirror');
  return ask('describe', wireSpec(spec, sources), sources, options, 'descriptor');
}

// Checks what `distribution` (or, without one, any distribution of this host
// contract) needs from the engine, in a short-lived worker: only the
// descriptor is downloaded. Resolves to a Support object; never rejects for
// a missing feature.
export async function probe(distribution, options = {}) {
  if (typeof Worker !== 'function') {
    return { host: 'browser', supported: false, missing: ['worker'], features: { worker: false }, diagnostics: [],
      isolated: globalThis.crossOriginIsolated ?? null, message: 'This Julia distribution needs Web Workers.' };
  }
  const { sources } = mirrorSources(options.mirror);
  const spec = distribution === undefined ? null : wireSpec(distributionSpec(distribution), sources);
  return ask('probe', spec, sources, options, 'support');
}

// Session options as a message (structured-clonable data, plus transferable
// streams for large guest files).
function wireOptions(options) {
  const o = {};
  const transfer = [];
  for (const k of ['args', 'env', 'home', 'network', 'terminal', 'richDisplay', 'cache']) if (options[k] !== undefined) o[k] = options[k];
  if (options.files !== undefined) {
    if (!isObject(options.files)) throw new JuliaError('contract', 'files must map guest paths to contents');
    o.files = {};
    for (const [path, v] of Object.entries(options.files)) {
      if (typeof v === 'string' || v instanceof Uint8Array || v instanceof ArrayBuffer || v instanceof Blob) o.files[path] = v;
      else if (v instanceof ReadableStream) { o.files[path] = v; transfer.push(v); }
      else throw new JuliaError('contract', `files[${JSON.stringify(path)}]: a string, Uint8Array, ArrayBuffer, Blob or ReadableStream`);
    }
  }
  return { options: o, transfer };
}

// Replies the session accepts from its worker, each with its field checks.
const REPLIES = {
  loaded: () => true,
  described: (m) => isObject(m.descriptor) && (m.richDisplay === null || typeof m.richDisplay === 'string'),
  progress: (m) => typeof m.phase === 'string' && isCount(m.loaded) && isCount(m.total) && isCount(m.cached),
  resolve: (m) => isIndex(m.id) && isIndex(m.index) && isObject(m.file) && typeof m.file.path === 'string',
  started: (m) => isObject(m.times) && isCount(m.downloaded) && isCount(m.cached) && Array.isArray(m.persistent),
  out: (m) => (m.fd === 1 || m.fd === 2) && m.bytes instanceof Uint8Array && isIndex(m.sequence),
  prompt: () => true,
  running: () => true,
  display: (m) => typeof m.mime === 'string' && m.bytes instanceof Uint8Array,
  store: (m) => isIndex(m.id) && (m.error === undefined || typeof m.error === 'string'),
  exit: (m) => Number.isInteger(m.code),
  crash: (m) => isObject(m.error),
};

class Session {
  #options;
  #listeners = new Map();
  #worker = null;
  #loopback = null;
  #state = 'new';
  #booting = null;
  #bootReject = null;
  #end = null;
  #settle;
  #stores = new Map();
  #nextStore = 0;
  #descriptor = null;
  #queue = [];
  #queueBytes = 0;
  #hooks = [];

  constructor(options) {
    this.#options = { ...options };
    this.richDisplayChannel = null;
    this.done = new Promise((resolve) => { this.#settle = resolve; });
    const write = (data, { transfer = false } = {}) => this.#input(data, transfer);
    const end = () => this.#send({ type: 'eof' });
    this.stdin = Object.freeze({ write, end });
    this.tty = Object.freeze({ write, end, resize: (size) => this.resize(size) });
    this.fs = Object.freeze({
      flush: () => this.#store('flush'),
      status: () => this.#store('status'),
      exportHome: () => this.#store('export'),
      writeFile: (path, data) => this.#store('write', { path,
        data: data instanceof Uint8Array && data.byteLength !== data.buffer.byteLength ? data.slice() : data }),
      remove: (path) => this.#store('remove', { path }),
      mkdir: (path) => this.#store('mkdir', { path }),
      rename: (from, to) => this.#store('rename', { path: from, to }),
      stat: (path) => this.#store('stat', { path }),
      readdir: (path) => this.#store('readdir', { path }),
      readFile: (path) => this.#store('read', { path }),
    });
  }

  server({ path = (url) => url.pathname + url.search, socketPath = path, beforeMessage } = {}) {
    const port = this.#descriptor?.features?.server?.port;
    if (this.#state !== 'ready' || !port) throw new JuliaError('contract', 'A running server distribution is required.');
    const net = this.#loopback ??= new WorkerLoopback(this.#worker);
    const connect = (callbacks) => net.connect(port, callbacks);
    return {
      fetch: (input, init) => loopbackFetch(connect, input, init, path),
      WebSocket: makeLoopbackWebSocket(connect, socketPath, beforeMessage),
    };
  }

  get state() { return this.#state; }
  get distribution() { return this.#descriptor; }

  on(event, handler) {
    if (!this.#listeners.has(event)) this.#listeners.set(event, new Set());
    this.#listeners.get(event).add(handler);
    return () => this.#listeners.get(event)?.delete(handler);
  }

  #emit(event, value) {
    for (const f of [...(this.#listeners.get(event) ?? [])]) {
      try { f(value); } catch (error) { setTimeout(() => { throw error; }); }
    }
  }

  // Strings are encoded in the worker. A Uint8Array is copied by the message
  // (structured clone) unless `transfer` is set, which detaches its buffer.
  // A Blob is passed by reference and read in the worker.
  #input(data, transfer) {
    let message, list = [];
    if (typeof data === 'string' || data instanceof Blob) message = { type: 'input', data };
    else if (data instanceof Uint8Array) {
      message = { type: 'input', data };
      if (transfer) {
        if (data.byteOffset !== 0 || data.byteLength !== data.buffer.byteLength)
          return Promise.reject(new JuliaError('contract', 'transfer: true needs a Uint8Array that spans its whole buffer', { stage: 'input' }));
        list = [data.buffer];
      }
    } else if (data instanceof ArrayBuffer) {
      message = { type: 'input', data: new Uint8Array(data) };
      if (transfer) list = [data];
    } else return Promise.reject(new JuliaError('contract', 'input must be a string, Uint8Array, ArrayBuffer or Blob', { stage: 'input' }));
    return this.#send(message, list);
  }

  #send(message, transfer = []) {
    if (this.#state === 'ended' || this.#state === 'closing' && message.type === 'input')
      return Promise.reject(new JuliaError('closed', 'the session has ended', { stage: this.#state }));
    if (!this.#worker) {
      const size = message.data?.length ?? message.data?.size ?? 0;
      if (this.#queue.length >= PREBOOT_MESSAGES || this.#queueBytes + size > PREBOOT_BYTES)
        return Promise.reject(new JuliaError('closed', 'too much input before the session started', { stage: 'input' }));
      this.#queue.push([message, transfer]);
      this.#queueBytes += size;
      return Promise.resolve();
    }
    const error = this.#post(message, transfer, this.#state === 'booting' ? 'boot' : 'run');
    return error ? Promise.reject(error) : Promise.resolve();
  }

  #post(message, transfer, stage) {
    try {
      this.#worker.postMessage(message, transfer);
    } catch (cause) {
      const error = workerFailure(cause, stage);
      this.#finish({ kind: 'crash', error });
      return error;
    }
  }

  #store(op, fields = {}) {
    if (this.#state !== 'ready') return Promise.reject(new JuliaError('closed', `no running session (${this.#state})`, { stage: 'store' }));
    if (Object.hasOwn(FILE_OPS, op) && !FILE_OPS[op](fields)) {
      return Promise.reject(new JuliaError('contract', `invalid arguments to fs.${op}: absolute paths without . or .. parts, data a string or Uint8Array up to ${MAX_FILE} bytes`, { stage: 'store' }));
    }
    return new Promise((resolve, reject) => {
      const id = ++this.#nextStore;
      this.#stores.set(id, { resolve, reject });
      try { this.#worker.postMessage({ type: 'store', op, id, ...fields }); }
      catch (error) { this.#stores.delete(id); reject(error); }
    });
  }

  boot({ signal } = {}) {
    this.#booting ??= this.#boot(signal);
    return this.#booting;
  }

  #boot(signal) {
    if (this.#state !== 'new') return Promise.reject(new JuliaError('closed', `cannot boot a session that is ${this.#state}`, { stage: 'boot' }));
    let wire;
    try {
      const { sources, hooks } = mirrorSources(this.#options.mirror);
      const spec = distributionSpec(this.#options.distribution);
      if (spec.kind === 'object' && !sources.some((s) => s.kind === 'base') && !hooks.length)
        throw new JuliaError('contract', 'a descriptor object needs a mirror');
      this.#hooks = hooks;
      const { options, transfer } = wireOptions(this.#options);
      wire = [{ type: 'boot', spec: wireSpec(spec, sources), sources, hooks: hooks.length, options }, transfer];
    } catch (error) {
      const e = error instanceof JuliaError ? error : new JuliaError('contract', String(error?.message ?? error));
      this.#finish({ kind: 'crash', error: e });
      return Promise.reject(e);
    }
    if (signal?.aborted) {
      const e = new JuliaError('cancelled', 'start was cancelled', { stage: 'boot' });
      this.#finish({ kind: 'crash', error: e });
      return Promise.reject(e);
    }
    this.#state = 'booting';
    const t0 = performance.now();
    const started = new Promise((resolve, reject) => {
      this.#bootReject = reject;
      let worker;
      try {
        worker = this.#worker = makeWorker(this.#options.worker);
      } catch (error) {
        this.#finish({ kind: 'crash', error: workerFailure({ message: error?.message }, 'load') });
        return;
      }
      const fail = (error) => this.#finish({ kind: 'crash', error });
      worker.onerror = (e) => { e.preventDefault?.(); fail(workerFailure(e, this.#state === 'booting' ? 'load' : 'run')); };
      worker.onmessageerror = () => fail(new JuliaError('protocol', 'a message from the worker could not be read', { stage: this.#state }));
      signal?.addEventListener('abort', () => {
        if (this.#state === 'booting') this.#finish({ kind: 'crash', error: new JuliaError('cancelled', 'start was cancelled', { stage: 'boot' }) });
      }, { once: true });
      worker.onmessage = ({ data: m }) => {
        if (this.#worker !== worker) return;
        if (m?.type === 'loopback' && this.#loopback) return;
        const check = isObject(m) ? REPLIES[m.type] : undefined;
        if (!check || !Object.hasOwn(REPLIES, m.type) || !check(m)) {
          fail(new JuliaError('protocol', `the worker sent an unexpected or malformed message (${isObject(m) ? String(m.type).slice(0, 40) : typeof m})`, { stage: this.#state }));
          return;
        }
        switch (m.type) {
          case 'described':
            this.#descriptor = m.descriptor;
            this.richDisplayChannel = m.richDisplay;
            break;
          case 'out': this.#emit('output', { fd: m.fd, bytes: m.bytes, sequence: m.sequence }); break;
          case 'prompt': this.#emit('prompt', {}); break;
          case 'running': this.#emit('running', {}); break;
          case 'display': this.#emit('display', { mime: m.mime, bytes: m.bytes }); break;
          case 'progress': this.#emit('progress', { phase: m.phase, loaded: m.loaded, total: m.total, cached: m.cached }); break;
          case 'resolve': this.#answerHook(m); break;
          case 'started': {
            if (this.#state !== 'booting') break;
            this.#state = 'ready';
            this.#bootReject = null;
            const ready = { kind: 'started', times: { ...m.times, page: Math.round(performance.now() - t0) },
              downloaded: m.downloaded, cached: m.cached, persistent: m.persistent };
            this.#emit('ready', ready);
            resolve(ready);
            break;
          }
          case 'store': {
            const call = this.#stores.get(m.id);
            this.#stores.delete(m.id);
            if (m.error !== undefined) call?.reject(new JuliaError('storage', m.error, { stage: 'store' }));
            else call?.resolve(m.result);
            break;
          }
          case 'exit': {
            const end = { kind: 'exit', code: m.code };
            this.#emit('exit', end);
            this.#finish(end);
            break;
          }
          case 'crash': fail(remoteError(m.error, this.#state)); break;
        }
      };
      if (this.#post(wire[0], wire[1], 'boot')) return;
      for (const [m, t] of this.#queue.splice(0)) if (this.#post(m, t, 'boot')) return;
      this.#queueBytes = 0;
    });
    started.catch(() => {});
    return started;
  }

  async #answerHook(m) {
    let answer;
    try {
      const hook = this.#hooks[m.index];
      if (!hook) throw new Error('no such mirror function');
      const r = await hook(Object.freeze({ path: m.file.path, size: m.file.size, sha256: m.file.sha256, role: m.file.role }));
      if (r === null || r === undefined) answer = { skip: true };
      else if (r instanceof Response) {
        if (!r.ok) answer = { error: `HTTP ${r.status}` };
        else if (!r.body) answer = { error: 'the response has no body' };
        else answer = { stream: r.body };
      } else answer = { url: new URL(String(r), baseURL()).href };
    } catch (error) {
      answer = { error: String(error?.message ?? error) };
    }
    try {
      this.#worker?.postMessage({ type: 'resolve-result', id: m.id, ...answer }, answer.stream ? [answer.stream] : []);
    } catch (error) {
      this.#worker?.postMessage({ type: 'resolve-result', id: m.id, error: `cannot pass the response to the worker: ${error.message}` });
    }
  }

  // Every terminal path ends here: the worker is stopped, pending calls and a
  // pending boot() are rejected, `done` settles and listeners are dropped.
  #finish(end) {
    if (this.#end) return;
    this.#end = end;
    const wasBooting = this.#state === 'booting' || this.#state === 'new';
    this.#state = 'ended';
    for (const call of this.#stores.values()) call.reject(new JuliaError('closed', 'the session has ended', { stage: 'store' }));
    this.#stores.clear();
    this.#queue = [];
    this.#queueBytes = 0;
    this.#loopback?.dispose();
    this.#worker?.terminate();
    this.#worker = null;
    if (wasBooting && this.#bootReject) {
      this.#bootReject(end.kind === 'crash' ? end.error
        : end.kind === 'exit' ? new JuliaError('julia', `Julia exited (${end.code}) before it was ready`, { stage: 'start' })
        : new JuliaError('cancelled', 'the session was stopped while starting', { stage: 'start' }));
    }
    this.#bootReject = null;
    if (end.kind === 'crash') this.#emit('crash', end.error);
    this.#emit('end', end);
    this.#listeners.clear();
    this.#settle(end);
  }

  interrupt() {
    if (this.#state === 'ready') this.#worker.postMessage({ type: 'interrupt' });
  }

  resize({ cols, rows }) {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 10000 || rows > 10000) return;
    if (this.#state !== 'ended') this.#send({ type: 'resize', cols, rows }).catch(() => {});
  }

  // Ends standard input and waits for Julia to exit; after `timeoutMs`
  // (default 10 s) the worker is terminated.
  async close({ timeoutMs = 10000 } = {}) {
    if (this.#end) return this.#end;
    if (this.#state !== 'ready') return this.terminate();
    this.#state = 'closing';
    this.#worker.postMessage({ type: 'eof' });
    const timer = setTimeout(() => this.terminate(), timeoutMs);
    const end = await this.done;
    clearTimeout(timer);
    return end;
  }

  // Stops the worker at once (unsaved changes to a persistent home are lost).
  async terminate() {
    this.#finish({ kind: 'terminated' });
    return this.done;
  }
}

// A session; nothing happens until boot().
export function createJulia(options = {}) {
  if (options.distribution === undefined) throw new JuliaError('contract', 'createJulia needs a distribution');
  return new Session(options);
}

export const runtime = Object.freeze({ hostContract: HOST_CONTRACT, targets: TARGETS, version: VERSION });
