// The distribution descriptor (schema julia-distribution/1): validation and
// the launch configuration it implies. Pure ECMAScript; used by the producer
// tool (Node), the main thread and the worker.

export const DESCRIPTOR_SCHEMA = 'julia-distribution/1';
export const SOURCE_SCHEMA = 'julia-distribution-source/1';
export const HOST_CONTRACT = 1;
export const TARGETS = ['wasm64-wasip1', 'wasm32-wasip1'];
export const FEATURES = ['jspi', 'memory64', 'table64', 'exnref', 'legacyExceptions', 'simd128', 'bulkMemory',
  'referenceTypes', 'tailCall', 'worker', 'moduleWorker', 'crypto', 'wasmCompile', 'cacheStorage', 'indexedDB',
  'sharedMemory', 'isolation'];
// What every distribution needs from the engine for host contract 1.
export const HOST_REQUIRES = ['jspi', 'worker', 'crypto', 'wasmCompile'];
export const ROLES = ['packaging', 'manifest', 'code', 'data', 'files', 'startup', 'notice', 'frontend', 'library', 'library-source'];

export class JuliaError extends Error {
  constructor(code, message, fields = {}) {
    super(message);
    this.name = 'JuliaError';
    this.code = code;
    this.stage = fields.stage ?? 'describe';
    for (const [k, v] of Object.entries(fields)) if (k !== 'stage' && v !== undefined) this[k] = v;
  }
  toJSON() {
    const out = { code: this.code, message: this.message, stage: this.stage };
    for (const k of ['missing', 'expected', 'found', 'path', 'attempts', 'stack'])
      if (this[k] !== undefined) out[k] = this[k];
    return out;
  }
}

const isHash = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const isSize = (n) => Number.isSafeInteger(n) && n >= 0;
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isGuestPath = (p) => typeof p === 'string' && p.startsWith('/') && !p.includes('\0') &&
  !p.split('/').some((c) => c === '..' || c === '.');

// A path relative to a mirror's base: segments of URL-safe characters only
// (no whitespace, percent, query, fragment, backslash or colon), none of them
// empty, "." or "..". Such a path resolves inside the base's directory.
const SEGMENT = /^[A-Za-z0-9._~+@=,-]+$/;
export function isRelativePath(p) {
  return typeof p === 'string' && p.length > 0 && p.length < 1024 &&
    p.split('/').every((c) => SEGMENT.test(c) && c !== '.' && c !== '..');
}

// `path` resolved against the mirror directory `base` (an http(s) URL ending
// in "/"), or null when the result would leave that directory.
export function mirrorURL(base, path) {
  if (!isRelativePath(path)) return null;
  const b = new URL(base);
  const u = new URL(path, b);
  if (u.origin !== b.origin || !u.pathname.startsWith(b.pathname) || u.search || u.hash) return null;
  return u;
}

// A mirror directory: an absolute http(s) URL without credentials, query or
// fragment, with a trailing "/". Returns its href or throws a contract error.
export function mirrorBase(value, base) {
  let u;
  try { u = new URL(String(value), base); } catch { throw new JuliaError('contract', `mirror ${String(value)} is not a URL`); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new JuliaError('contract', `mirror ${u.href}: only http and https mirrors are allowed`);
  if (u.username || u.password || u.search || u.hash) throw new JuliaError('contract', `mirror ${u.origin}${u.pathname}: no credentials, query or fragment`);
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return u.href;
}

function fail(why, fields) {
  throw new JuliaError('contract', `invalid distribution descriptor: ${why}`, fields);
}

const envName = (k) => typeof k === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k);
const envValue = (v) => typeof v === 'string' && !v.includes('\0');

function checkEnv(env, where) {
  if (!isObject(env)) fail(`${where} must be an object`);
  for (const [k, v] of Object.entries(env)) if (!envName(k) || !envValue(v)) fail(`${where}.${k} is not a valid variable`);
}

// Validates a parsed descriptor; returns it. `host`: what this runtime
// supports ({contract, targets}); a mismatch is a 'contract' error.
export function validateDescriptor(d, host = { contract: HOST_CONTRACT, targets: TARGETS }) {
  if (!isObject(d)) fail('not an object');
  if (d.schema !== DESCRIPTOR_SCHEMA) fail(`schema is ${JSON.stringify(d.schema)}, expected ${DESCRIPTOR_SCHEMA}`);
  if (typeof d.name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(d.name)) fail('name');
  if (typeof d.version !== 'string' || !d.version) fail('version');
  if (d.hostContract !== host.contract)
    throw new JuliaError('contract', `distribution ${d.name} needs host contract ${d.hostContract}; this runtime implements ${host.contract}`,
      { expected: host.contract, found: d.hostContract });
  if (!host.targets.includes(d.target))
    throw new JuliaError('contract', `distribution ${d.name} targets ${d.target}; this runtime runs ${host.targets.join(', ')}`,
      { expected: host.targets, found: d.target });
  if (!isObject(d.julia) || typeof d.julia.version !== 'string') fail('julia.version');
  if (!Array.isArray(d.requires) || d.requires.some((f) => !FEATURES.includes(f))) fail('requires');
  for (const f of HOST_REQUIRES) if (!d.requires.includes(f)) fail(`requires lacks ${f}`);
  if (d.target === 'wasm64-wasip1' && !d.requires.includes('memory64')) fail('a wasm64 target requires memory64');
  if (!isObject(d.memory) || !isSize(d.memory.initialPages) ||
      (d.memory.maximumPages !== null && !isSize(d.memory.maximumPages))) fail('memory');
  if (!Array.isArray(d.files) || d.files.length === 0) fail('files');
  const byPath = new Map();
  let total = 0;
  for (const f of d.files) {
    if (!isObject(f) || !isRelativePath(f.path) || !isSize(f.size) || !isHash(f.sha256) || !ROLES.includes(f.role))
      fail(`file entry ${JSON.stringify(f?.path)}`);
    if (byPath.has(f.path)) fail(`duplicate file ${f.path}`);
    byPath.set(f.path, f);
    total += f.size;
  }
  if (d.totalBytes !== total) fail('totalBytes does not match the files');
  const image = d.image;
  if (!isObject(image) || image.format !== 'split-packaged/1') fail('image.format');
  for (const [key, role] of [['packaging', 'packaging'], ['manifest', 'manifest']]) {
    if (byPath.get(image[key])?.role !== role) fail(`image.${key} is not a listed ${role} file`);
  }
  if (!isRelativePath(image.module)) fail('image.module');
  if (!isObject(image.code) || !isSize(image.code.size) || !isHash(image.code.sha256)) fail('image.code');
  const libraries = image.libraries ?? {};
  if (!isObject(libraries)) fail('image.libraries');
  const siblings = image.module.substring(0, image.module.lastIndexOf('/') + 1);
  for (const [name, path] of Object.entries(libraries)) {
    if (!/^lib[A-Za-z0-9_]+\.wasm$/.test(name) || path !== siblings + name || byPath.get(path)?.role !== 'library')
      fail(`image library ${name}`);
  }
  if ([...byPath.values()].filter(f => f.role === 'library').length !== Object.keys(libraries).length)
    fail('unmapped library file');
  const sources = image.librarySources;
  if (sources !== undefined && byPath.get(sources)?.role !== 'library-source') fail('image.librarySources');
  if ([...byPath.values()].filter(f => f.role === 'library-source').length !== Number(sources !== undefined))
    fail('unmapped library sources');
  const launch = d.launch;
  if (!isObject(launch) || !Array.isArray(launch.args) || launch.args.some((a) => typeof a !== 'string' || a.includes('\0')))
    fail('launch.args');
  checkEnv(launch.env ?? {}, 'launch.env');
  for (const mode of ['offline', 'packages']) checkEnv(launch.network?.[mode] ?? {}, `launch.network.${mode}`);
  for (const p of [...(launch.dirs ?? []), ...(launch.readOnly ?? [])]) if (!isGuestPath(p)) fail(`guest path ${p}`);
  for (const f of launch.files ?? []) {
    const kinds = ['text', 'empty', 'file'].filter((k) => f?.[k] !== undefined);
    if (!isGuestPath(f?.path) || kinds.length !== 1 || (f.text !== undefined && typeof f.text !== 'string') ||
        (f.empty !== undefined && f.empty !== true) || (f.file !== undefined && byPath.get(f.file)?.role !== 'startup'))
      fail('launch.files');
  }
  for (const b of launch.bundles ?? []) if (!isGuestPath(b?.file) || !isGuestPath(b.at)) fail('launch.bundles');
  if (launch.home !== undefined && (!isGuestPath(launch.home.path) ||
      (launch.home.temporary !== undefined && !isGuestPath(launch.home.temporary)))) fail('launch.home');
  const seed = launch.home?.seed;
  if (seed !== undefined && (!isGuestPath(seed) || seed.endsWith('/') || seed.includes('//') ||
      !launch.home.temporary)) fail('launch.home.seed');
  const server = d.features?.server;
  if (server !== undefined || d.protocols?.server !== undefined) {
    if (d.protocols?.server !== 1 || !Number.isInteger(server?.port) || server.port < 1 || server.port > 65535 ||
        launch.terminal || byPath.get(server.page)?.role !== 'frontend' || !server.page.endsWith('.html'))
      fail('features.server');
  }
  const rich = d.features?.richDisplay;
  if (rich !== undefined && (byPath.get(rich.file)?.role !== 'startup' || !isGuestPath(rich.path) || !envName(rich.env)))
    fail('features.richDisplay');
  for (const n of d.notices ?? []) if (byPath.get(n)?.role !== 'notice') fail(`notice ${n}`);
  return d;
}

// Checks the packaging table (the image's range map) against the descriptor
// that pinned it: every carrier is a listed file with the same size and
// digest, ranges lie inside their carriers, and code, chunks and guest-file
// parts are covered. Returns the packaging.
export function checkPackaging(d, p) {
  const bad = (why) => { throw new JuliaError('integrity', `packaging does not match distribution ${d.name}: ${why}`, { stage: 'verify' }); };
  if (!isObject(p) || p.version !== 1 || !isObject(p.carriers) || !isObject(p.code) || !isObject(p.chunks) || !isObject(p.fs))
    bad('unsupported packaging format');
  if (p.module !== d.image.module) bad('module path');
  if (p.manifest !== d.image.manifest) bad('manifest path');
  if (p.code.size !== d.image.code.size || p.code.sha256 !== d.image.code.sha256) bad('code identity');
  const files = new Map(d.files.map((f) => [f.path, f]));
  for (const [path, c] of Object.entries(p.carriers)) {
    const f = files.get(path);
    if (!f || f.size !== c.size || f.sha256 !== c.sha256) bad(`carrier ${path}`);
  }
  const libraries = p.libraries ?? {};
  if (!isObject(libraries) || Object.keys(libraries).length !== Object.keys(d.image.libraries ?? {}).length)
    bad('library inventory');
  for (const [name, record] of Object.entries(libraries)) {
    const f = files.get(d.image.libraries?.[name]);
    if (!isObject(record) || !f || record.file !== f.path || record.size !== f.size || record.sha256 !== f.sha256)
      bad(`library ${name}`);
  }
  const sources = p.librarySources;
  const sourceFile = files.get(d.image.librarySources);
  if (sourceFile ? !isObject(sources) || sources.file !== sourceFile.path ||
      sources.size !== sourceFile.size || sources.sha256 !== sourceFile.sha256 : sources !== undefined)
    bad('library sources');
  const inside = (r, what) => {
    const c = p.carriers[r?.file];
    if (!c || !isSize(r.offset) || !isSize(r.length) || r.offset + r.length > c.size) bad(`${what} range`);
  };
  let code = 0;
  for (const piece of p.code.pieces ?? []) { inside(piece, 'code'); code += piece.length; }
  if (code !== p.code.size) bad('code pieces do not add up');
  for (const [name, r] of Object.entries(p.chunks)) {
    if (!/^[\w.-]+$/.test(name)) bad('chunk name');
    inside(r, 'chunk');
  }
  if (!Array.isArray(p.fs.parts) || !Array.isArray(p.fs.files)) bad('guest files');
  for (const part of p.fs.parts) { inside(part, 'guest part'); if (!isHash(part.sha256)) bad('guest part digest'); }
  for (const f of p.fs.files) {
    const [path, part, offset, length] = f;
    if (!isGuestPath(path) || !p.fs.parts[part] || !isSize(offset) || !isSize(length) ||
        offset + length > p.fs.parts[part].length) bad(`guest file ${path}`);
  }
  return p;
}

export function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');
}

// The host boot configuration (web-run.mjs boot) for `d` with the session
// options; the worker adds module, fetchAsset and the guest file parts.
export function launchConfig(d, options = {}) {
  const launch = d.launch;
  const network = options.network ?? { mode: 'offline' };
  if (network.mode !== 'offline' && network.mode !== 'packages') throw new JuliaError('network', `unknown network mode ${network.mode}`);
  let proxyURL = null;
  if (network.mode === 'packages') {
    try { proxyURL = new URL(network.proxyURL); }
    catch { throw new JuliaError('network', 'network.proxyURL must be an absolute HTTP(S) URL'); }
    if (!/^https?:$/.test(proxyURL.protocol)) throw new JuliaError('network', 'network.proxyURL must use HTTP(S)');
  }
  const substitute = (v) => proxyURL ? v.replaceAll('{proxyURL}', proxyURL.href.replace(/\/$/, '')) : v;
  const env = { ...(launch.env ?? {}) };
  for (const [k, v] of Object.entries(launch.network?.[network.mode] ?? {})) env[k] = substitute(v);
  for (const [k, v] of Object.entries(options.env ?? {})) {
    if (!envName(k) || !envValue(v)) throw new JuliaError('contract', `invalid environment variable ${k}`);
    env[k] = v;
  }
  const files = (launch.files ?? []).map((f) => f.file !== undefined ? { path: f.path, dist: f.file }
    : { path: f.path, text: f.text ?? '' });
  for (const [path, value] of Object.entries(options.files ?? {})) {
    if (!isGuestPath(path)) throw new JuliaError('contract', `invalid guest path ${path}`);
    files.push({ path, data: value });
  }
  const rich = d.features?.richDisplay;
  if (options.richDisplay && rich) {
    env[rich.env] = options.richDisplay;
    files.push({ path: rich.path, dist: rich.file });
  }
  const home = options.home ?? { kind: 'memory' };
  const dirs = [...(launch.dirs ?? [])];
  const persist = [];
  if (launch.home) {
    if (home.kind === 'indexeddb') {
      if (typeof home.name !== 'string' || !/^[\w.:-]{1,128}$/.test(home.name))
        throw new JuliaError('storage', 'home.name must be 1–128 letters, digits, ".", ":", "_" or "-"');
      const { path, temporary, seed } = launch.home;
      persist.push({ path, name: home.name, ...(temporary ? { temporary } : {}),
        ...(seed ? { seed: { path: seed, name: '.image-' + d.image.code.sha256 } } : {}) });
    } else if (home.kind === 'memory') {
      dirs.unshift(launch.home.path);
    } else throw new JuliaError('storage', `unknown home kind ${home.kind}`);
  }
  let terminal = null;
  if (options.terminal) terminal = { cols: options.terminal.cols | 0, rows: options.terminal.rows | 0 };
  else if (options.terminal === undefined && launch.terminal) terminal = { cols: 80, rows: 24 };
  return {
    args: [...launch.args, ...(options.args ?? [])],
    env, dirs, files, persist, terminal,
    readOnly: [...(launch.readOnly ?? [])],
    bundles: (launch.bundles ?? []).map((b) => ({ ...b })),
    network: { mode: network.mode, proxyURL: proxyURL?.href ?? null },
  };
}
