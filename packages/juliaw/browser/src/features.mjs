// Engine feature checks, run in the realm Julia will run in (the worker):
// each WebAssembly feature by validating a module of a few bytes that uses it,
// JSPI by a real suspension and resumption.
import { FEATURES } from './descriptor.mjs';

const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const section = (id, ...bytes) => [id, bytes.length, ...bytes];
const module = (...sections) => new Uint8Array([...HEADER, ...sections.flat()]);
// One function of type () -> () with the given body (without locals or end).
const func = (body, ...extra) => module(section(1, 1, 0x60, 0, 0), section(3, 1, 0), ...extra,
  section(10, 1, body.length + 2, 0, ...body, 0x0b));
const memorySection = section(5, 1, 0, 1);

const MODULES = {
  memory64: module(section(5, 1, 0x04, 1)),
  table64: module(section(4, 1, 0x70, 0x04, 1)),
  // try_table with no catch clauses; and the legacy try/catch_all.
  exnref: func([0x1f, 0x40, 0, 0x0b]),
  legacyExceptions: func([0x06, 0x40, 0x19, 0x0b]),
  simd128: func([0xfd, 0x0c, ...new Array(16).fill(0), 0x1a]),
  // memory.copy 0 0 of zero bytes; ref.null func; return_call of itself.
  bulkMemory: func([0x41, 0, 0x41, 0, 0x41, 0, 0xfc, 0x0a, 0, 0], memorySection),
  referenceTypes: func([0xd0, 0x70, 0x1a]),
  tailCall: func([0x12, 0]),
};
// (import "m" "f" (func (result i32))) (func (export "g") (result i32) call 0)
const JSPI_MODULE = module(section(1, 1, 0x60, 0, 1, 0x7f), section(2, 1, 1, 0x6d, 1, 0x66, 0, 0),
  section(3, 1, 0), section(7, 1, 1, 0x67, 0, 1), section(10, 1, 4, 0, 0x10, 0, 0x0b));

async function jspi() {
  if (typeof WebAssembly.Suspending !== 'function' || typeof WebAssembly.promising !== 'function')
    return 'WebAssembly.Suspending or WebAssembly.promising is missing';
  const f = new WebAssembly.Suspending(() => new Promise((resolve) => setTimeout(() => resolve(42), 0)));
  const { instance } = await WebAssembly.instantiate(JSPI_MODULE, { m: { f } });
  const value = await WebAssembly.promising(instance.exports.g)();
  return value === 42 ? true : `a suspended call returned ${value}`;
}

// {features: {name: boolean}, diagnostics: [string]} for every name in FEATURES.
export async function detect() {
  const features = {};
  const diagnostics = [];
  const W = globalThis.WebAssembly;
  for (const [name, bytes] of Object.entries(MODULES)) {
    try { features[name] = Boolean(W?.validate(bytes)); }
    catch (e) { features[name] = false; diagnostics.push(`${name}: ${e.message}`); }
  }
  try {
    features.wasmCompile = Boolean(await W.compile(module()));
  } catch (e) {
    features.wasmCompile = false;
    diagnostics.push(`wasmCompile: ${e.message} (a Content-Security-Policy may need 'wasm-unsafe-eval')`);
  }
  try {
    const r = W ? await jspi() : 'no WebAssembly';
    features.jspi = r === true;
    if (r !== true) diagnostics.push(`jspi: ${r}`);
  } catch (e) {
    features.jspi = false;
    diagnostics.push(`jspi: ${e.message}`);
  }
  features.worker = typeof globalThis.WorkerGlobalScope !== 'undefined' || typeof globalThis.Worker === 'function';
  features.moduleWorker = features.worker;
  features.crypto = Boolean(globalThis.crypto?.subtle?.digest);
  if (!features.crypto) diagnostics.push('crypto: crypto.subtle is unavailable (the page must be a secure context: HTTPS or localhost)');
  features.cacheStorage = typeof globalThis.caches?.open === 'function';
  features.indexedDB = typeof globalThis.indexedDB?.open === 'function';
  features.sharedMemory = typeof globalThis.SharedArrayBuffer === 'function';
  features.isolation = globalThis.crossOriginIsolated === true;
  for (const name of FEATURES) features[name] ??= false;
  return { features, diagnostics };
}

const LABELS = {
  jspi: 'WebAssembly JSPI', memory64: '64-bit WebAssembly memory', table64: '64-bit WebAssembly tables',
  exnref: 'WebAssembly exception handling (exnref)', legacyExceptions: 'legacy WebAssembly exceptions',
  simd128: 'WebAssembly SIMD', bulkMemory: 'WebAssembly bulk memory', referenceTypes: 'WebAssembly reference types',
  tailCall: 'WebAssembly tail calls', worker: 'Web Workers', moduleWorker: 'module workers',
  crypto: 'Web Crypto (a secure context)', wasmCompile: 'WebAssembly compilation (CSP)',
  cacheStorage: 'Cache Storage', indexedDB: 'IndexedDB', sharedMemory: 'SharedArrayBuffer',
  isolation: 'cross-origin isolation',
};

// A Support object for the features `requires` names.
export function support(detected, requires, host = 'browser') {
  const missing = requires.filter((f) => !detected.features[f]);
  const message = missing.length === 0 ? null
    : `This Julia distribution needs ${missing.map((f) => LABELS[f] ?? f).join(', ')}, which this browser does not provide. ` +
      'Use a recent Chrome, Edge or Firefox.';
  return {
    host, supported: missing.length === 0, missing, features: detected.features,
    diagnostics: detected.diagnostics, isolated: globalThis.crossOriginIsolated ?? null, message,
  };
}
