#!/usr/bin/env node
// Builds, checks and stages Julia distributions (schema julia-distribution/1).
//
//   julia-distribution build <source.json> --image <dir> [--frontend <dir>] --out <dir> [--link]
//       Reads a source definition and a built image directory, writes the
//       descriptor (distribution.json) and the file set to <dir>, and prints
//       the pin {url, size, sha256}. Carriers are copied byte for byte.
//   julia-distribution verify <dir>
//       Checks every file of <dir>/distribution.json (size and SHA-256) and
//       the packaging table against it.
//   julia-distribution stage <dir> <dest> [--gzip] [--brotli] [--link]
//       Copies a distribution to <dest>, ready to serve from any static host,
//       optionally with precompressed .gz / .br siblings.
//   julia-distribution pin <dir>/distribution.json
//       Prints the pin of a descriptor.
//
// Node 24, no network, no dependencies.
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, createWriteStream, existsSync, linkSync, mkdirSync, openSync, readSync,
  closeSync, readFileSync, readdirSync, statSync, writeFileSync, unlinkSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createBrotliCompress, createGzip, constants as zlib } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DESCRIPTOR_SCHEMA, HOST_CONTRACT, HOST_REQUIRES, FEATURES, SOURCE_SCHEMA, checkPackaging,
  isRelativePath, validateDescriptor } from '../browser/src/descriptor.mjs';

const TOOL_VERSION = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../package.json'), 'utf8')).version;

const die = (message) => { console.error(`julia-distribution: ${message}`); process.exit(1); };
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function fileDigest(path) {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}
function readRange(path, offset, length) {
  const fd = openSync(path, 'r');
  try {
    const out = Buffer.alloc(length);
    let at = 0;
    while (at < length) {
      const n = readSync(fd, out, at, length - at, offset + at);
      if (n === 0) throw new Error(`${path}: short read`);
      at += n;
    }
    return out;
  } finally { closeSync(fd); }
}

// --- WebAssembly module prefix: imports, memory and table types -----------
function leb(bytes, at) {
  let result = 0n, shift = 0n, byte;
  do {
    if (at >= bytes.length) throw new RangeError('truncated');
    byte = bytes[at++];
    result |= BigInt(byte & 0x7f) << shift;
    shift += 7n;
  } while (byte & 0x80);
  return [result, at];
}
function limits(bytes, at) {
  const flags = bytes[at++];
  let min, max = null;
  [min, at] = leb(bytes, at);
  if (flags & 1) [max, at] = leb(bytes, at);
  return [{ is64: Boolean(flags & 4), shared: Boolean(flags & 2), min: Number(min), max: max === null ? null : Number(max) }, at];
}
export function modulePrefix(bytes) {
  if (bytes.readUInt32LE(0) !== 0x6d736100) throw new Error('not a WebAssembly module');
  const text = (at) => { const [n, p] = leb(bytes, at); return [bytes.subarray(p, p + Number(n)).toString('utf8'), p + Number(n)]; };
  const out = { imports: [], memory: null, table: null };
  let at = 8;
  while (at < bytes.length) {
    const id = bytes[at++];
    let size;
    [size, at] = leb(bytes, at);
    const end = at + Number(size);
    if (id === 2) {
      let [count, p] = leb(bytes, at);
      for (let i = 0n; i < count; i++) {
        let module, name;
        [module, p] = text(p);
        [name, p] = text(p);
        const kind = bytes[p++];
        if (kind === 0) { [, p] = leb(bytes, p); out.imports.push(`${module}.${name}`); }
        else if (kind === 1) { p++; let t; [t, p] = limits(bytes, p); out.table ??= t; out.imports.push(`${module}.${name}:table`); }
        else if (kind === 2) { let m; [m, p] = limits(bytes, p); out.memory ??= m; out.imports.push(`${module}.${name}:memory`); }
        else if (kind === 3) { p += 2; out.imports.push(`${module}.${name}:global`); }
        else if (kind === 4) { p++; [, p] = leb(bytes, p); out.imports.push(`${module}.${name}:tag`); }
        else throw new Error(`import kind ${kind}`);
      }
    } else if (id === 4) {
      let [count, p] = leb(bytes, at);
      if (count > 0n) { p++; [out.table] = limits(bytes, p); }
    } else if (id === 5) {
      const [count, p] = leb(bytes, at);
      if (count > 0n) [out.memory] = limits(bytes, p);
    } else if (id === 10 || id === 11) break;
    at = end;
    if (id === 5) break;
  }
  if (!out.memory) throw new Error('no memory found before the code section (read more of the module)');
  return out;
}

// --- tar (ustar, GNU long names, pax paths) --------------------------------
function tarMember(tar, wanted) {
  let at = 0, longName = null;
  while (at + 512 <= tar.length) {
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const str = (o, n) => header.subarray(o, o + n).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const data = tar.subarray(at + 512, at + 512 + size);
    let name = longName ?? ((str(345, 155) ? str(345, 155) + '/' : '') + str(0, 100));
    longName = null;
    if (type === 'L') longName = data.toString('utf8').replace(/\0.*$/s, '');
    else if (type === 'x') {
      const m = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'));
      if (m) longName = m[1];
    } else if (('/' + name.replace(/^\.?\//, '')) === wanted && (type === '0' || type === '\0')) return Buffer.from(data);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return null;
}

// --- minimal TOML for Project.toml / Manifest.toml identities -------------
function manifestPackages(text) {
  const packages = [];
  let current = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const table = /^\[\[deps\.("?)([^"\]]+)\1\]\]$/.exec(line);
    if (table) { current = { name: table[2] }; packages.push(current); continue; }
    if (line.startsWith('[')) { current = null; continue; }
    const kv = /^([\w-]+)\s*=\s*"([^"]*)"$/.exec(line);
    if (current && kv) {
      if (kv[1] === 'uuid') current.uuid = kv[2];
      else if (kv[1] === 'version') current.version = kv[2];
      else if (kv[1] === 'git-tree-sha1') current.tree = kv[2];
      else if (kv[1] === 'path') current.path = kv[2];
    }
  }
  const cmp = (x = '', y = '') => x < y ? -1 : x > y ? 1 : 0;
  return packages.sort((a, b) => cmp(a.name, b.name) || cmp(a.uuid, b.uuid));
}
function manifestFormat(text) {
  return /^manifest_format\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? '1.0';
}
function juliaVersionInfo(text) {
  const field = (k) => new RegExp(`${k}\\s*=\\s*"([^"]*)"`).exec(text)?.[1] ?? null;
  const commit = /GitVersionInfo\(\s*"([0-9a-f]{40})"/.exec(text)?.[1] ?? field('commit');
  return { commit, branch: /GitVersionInfo\([^)]*?"[0-9a-f]{40}",\s*"[0-9a-f]+",\s*"([^"]*)"/s.exec(text)?.[1] ?? null };
}

// --- build -----------------------------------------------------------------
async function build(sourcePath, { image, frontend, out, link }) {
  const sourceText = readFileSync(sourcePath);
  const src = JSON.parse(sourceText);
  if (src.schema !== SOURCE_SCHEMA) die(`${sourcePath}: schema must be ${SOURCE_SCHEMA}`);
  const sourceDir = dirname(resolve(sourcePath));
  image = resolve(image ?? join(sourceDir, src.image?.dir ?? '.'));
  if (!out) die('--out is required');
  out = resolve(out);
  const packagingPath = src.image?.packaging ?? 'packaging.json';
  const packagingBytes = readFileSync(join(image, packagingPath));
  const packaging = JSON.parse(packagingBytes);
  const files = [];
  const add = async (path, role, from = join(image, path)) => {
    if (!isRelativePath(path)) die(`${path}: not a safe relative path`);
    if (files.some((f) => f.path === path)) return files.find((f) => f.path === path);
    const size = statSync(from).size;
    const entry = { path, size, sha256: await fileDigest(from), role, from };
    files.push(entry);
    return entry;
  };
  await add(packagingPath, 'packaging');
  await add(packaging.manifest, 'manifest');
  const roles = new Map();
  for (const p of packaging.code.pieces) roles.set(p.file, 'code');
  for (const c of Object.values(packaging.chunks)) roles.set(c.file, 'data');
  for (const p of packaging.fs.parts) roles.set(p.file, 'files');
  for (const [path, c] of Object.entries(packaging.carriers)) {
    const f = await add(path, roles.get(path) ?? die(`${path}: carrier with no role`));
    if (f.size !== c.size || f.sha256 !== c.sha256) die(`${path}: does not match packaging.json`);
  }
  const libraries = {};
  async function addPackageFile(record, role) {
    const f = await add(record.file, role);
    if (f.size !== record.size || f.sha256 !== record.sha256) die(`${record.file}: does not match packaging.json`);
    return f.path;
  }
  for (const [name, record] of Object.entries(packaging.libraries ?? {}))
    libraries[name] = await addPackageFile(record, 'library');
  const librarySources = packaging.librarySources && await addPackageFile(packaging.librarySources, 'library-source');
  // Ranges inside carriers carry their own digests: check them too.
  for (const p of [...packaging.code.pieces, ...packaging.fs.parts]) {
    if (sha256(readRange(join(image, p.file), p.offset, p.length)) !== p.sha256) die(`${p.file}: range digest mismatch`);
  }
  const manifest = JSON.parse(readFileSync(join(image, packaging.manifest)));
  for (const [name, c] of Object.entries(packaging.chunks)) {
    const m = manifest.chunks.find((x) => x.name === name);
    if (!m || m.size !== c.length || sha256(readRange(join(image, c.file), c.offset, c.length)) !== m.sha256)
      die(`${name}: chunk does not match the image manifest`);
  }
  if (manifest.code.size !== packaging.code.size || manifest.code.sha256 !== packaging.code.sha256)
    die('the image manifest and packaging disagree on the code');

  const first = packaging.code.pieces[0];
  const prefix = modulePrefix(readRange(join(image, first.file), first.offset, Math.min(first.length, 1 << 22)));
  const target = prefix.memory.is64 ? 'wasm64-wasip1' : 'wasm32-wasip1';
  const requires = new Set([...HOST_REQUIRES, ...(src.requires ?? [])]);
  if (prefix.memory.is64) requires.add('memory64');
  if (prefix.table?.is64) requires.add('table64');
  if (prefix.memory.shared) requires.add('sharedMemory');
  for (const f of requires) if (!FEATURES.includes(f)) die(`unknown feature ${f}`);
  const importModules = [...new Set(prefix.imports.map((i) => i.split('.')[0]))].sort();
  const unknown = importModules.filter((m) => !['wasi_snapshot_preview1', 'julia_host'].includes(m));
  if (unknown.length) die(`imports from ${unknown} are outside host contract ${HOST_CONTRACT}`);

  // Guest files, either directly in the image's file parts or in its bundles.
  const bundles = src.launch?.bundles ?? [];
  const guestFile = (path) => {
    const f = packaging.fs.files.find((x) => x[0] === path);
    if (f) {
      const part = packaging.fs.parts[f[1]];
      return readRange(join(image, part.file), part.offset + f[2], f[3]);
    }
    for (const b of bundles) {
      const t = packaging.fs.files.find((x) => x[0] === b.file);
      if (!t) die(`bundle ${b.file} is not a guest file`);
      const part = packaging.fs.parts[t[1]];
      const tar = readRange(join(image, part.file), part.offset + t[2], t[3]);
      const rel = '/' + relative(b.at, path);
      const m = tarMember(tar, b.at === '/' ? path : rel);
      if (m) return m;
    }
    return null;
  };
  const julia = { version: src.julia?.version ?? die('julia.version is required') };
  const vg = guestFile(src.julia?.versionFile ?? '/julia/share/julia/base/version_git.jl');
  if (vg) Object.assign(julia, juliaVersionInfo(vg.toString('utf8')));
  const environments = [];
  for (const env of src.environments ?? []) {
    const project = guestFile(`${env.path}/Project.toml`);
    const mf = guestFile(`${env.path}/Manifest.toml`);
    if (!project || !mf) die(`${env.path}: no Project.toml and Manifest.toml in the image`);
    const text = mf.toString('utf8');
    environments.push({
      path: env.path, ...(env.role ? { role: env.role } : {}),
      project: { size: project.length, sha256: sha256(project) },
      manifest: { size: mf.length, sha256: sha256(mf), format: manifestFormat(text) },
      julia: /^julia_version\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? null,
      packages: manifestPackages(text),
    });
  }
  const features = {};
  if (src.features?.richDisplay) {
    const r = src.features.richDisplay;
    const f = await add(r.file, 'startup', resolve(sourceDir, r.from ?? join(image, r.file)));
    features.richDisplay = { file: f.path, path: r.path, env: r.env, protocol: r.protocol ?? 'osc-5157/1' };
  }
  const site = resolve(frontend ?? image);
  if (src.features?.server) {
    const { port, page, assets } = src.features.server;
    features.server = { port, page };
    for (const path of [page, ...assets]) {
      if (!isRelativePath(path)) die('invalid frontend path');
      const from = join(site, path);
      if (statSync(from).isDirectory()) {
        for (const file of readdirSync(from).sort()) await add(path + '/' + file, 'frontend', join(from, file));
      } else await add(path, 'frontend', from);
    }
  }
  const notices = [];
  for (const n of src.notices ?? []) notices.push((await add(n, 'notice', join(site, n))).path);

  const launch = { ...(src.launch ?? {}) };
  if (launch.files) {
    launch.files = [];
    for (const f of src.launch.files) {
      if (f.file === undefined) { launch.files.push(f); continue; }
      const added = await add(f.file, 'startup', resolve(sourceDir, f.from ?? join(image, f.file)));
      launch.files.push({ path: f.path, file: added.path });
    }
  }
  const descriptor = {
    schema: DESCRIPTOR_SCHEMA,
    name: src.name, version: src.version, ...(src.title ? { title: src.title } : {}),
    ...(src.description ? { description: src.description } : {}),
    julia, target, hostContract: HOST_CONTRACT,
    requires: FEATURES.filter((f) => requires.has(f)),
    memory: { initialPages: manifest.initial_pages, maximumPages: prefix.memory.max },
    imports: { count: prefix.imports.length, modules: importModules, sha256: sha256(prefix.imports.join('\n')) },
    image: { format: 'split-packaged/1', packaging: packagingPath, manifest: packaging.manifest, module: packaging.module,
      ...(Object.keys(libraries).length ? { libraries } : {}),
      ...(librarySources ? { librarySources } : {}),
      code: { size: packaging.code.size, sha256: packaging.code.sha256 } },
    launch, ...(environments.length ? { environments } : {}), features, notices,
    ...(src.protocols ? { protocols: src.protocols } : {}),
    files: files.map(({ path, size, sha256: s, role }) => ({ path, size, sha256: s, role })),
    totalBytes: files.reduce((n, f) => n + f.size, 0),
    producer: { tool: `@julialang/juliaw/bin/julia-distribution ${TOOL_VERSION}`, source: sha256(sourceText) },
  };
  validateDescriptor(descriptor);
  checkPackaging(descriptor, packaging);
  mkdirSync(out, { recursive: true });
  for (const f of files) place(f.from, join(out, f.path), link);
  const bytes = Buffer.from(JSON.stringify(descriptor, null, 1) + '\n');
  writeFileSync(join(out, 'distribution.json'), bytes);
  for (const f of files) if (await fileDigest(join(out, f.path)) !== f.sha256) die(`${f.path}: copy differs`);
  const pin = { url: 'distribution.json', size: bytes.length, sha256: sha256(bytes) };
  console.log(JSON.stringify({ name: descriptor.name, version: descriptor.version, target, files: files.length,
    totalBytes: descriptor.totalBytes, pin }, null, 1));
}

function place(from, to, link) {
  mkdirSync(dirname(to), { recursive: true });
  if (existsSync(to)) unlinkSync(to);
  if (link) {
    try { linkSync(from, to); return; } catch {}
  }
  copyFileSync(from, to);
}

async function verify(dir) {
  const bytes = readFileSync(join(dir, 'distribution.json'));
  const d = validateDescriptor(JSON.parse(bytes));
  const problems = [];
  for (const f of d.files) {
    const p = join(dir, f.path);
    if (!existsSync(p)) { problems.push(`${f.path}: missing`); continue; }
    if (statSync(p).size !== f.size) { problems.push(`${f.path}: size ${statSync(p).size}, expected ${f.size}`); continue; }
    if (await fileDigest(p) !== f.sha256) problems.push(`${f.path}: SHA-256 mismatch`);
  }
  if (!problems.length) {
    try { checkPackaging(d, JSON.parse(readFileSync(join(dir, d.image.packaging)))); }
    catch (e) { problems.push(e.message); }
  }
  if (problems.length) die(`${dir}: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
  console.log(`${d.name} ${d.version}: ${d.files.length} files, ${d.totalBytes} bytes verified; pin ${JSON.stringify({ url: 'distribution.json', size: bytes.length, sha256: sha256(bytes) })}`);
}

async function stage(dir, dest, { gzip, brotli, link }) {
  await verify(dir);
  const d = JSON.parse(readFileSync(join(dir, 'distribution.json')));
  for (const f of [{ path: 'distribution.json' }, ...d.files]) {
    const to = join(dest, f.path);
    place(join(dir, f.path), to, link);
    if (gzip && !to.endsWith('.tgz')) await pipeline(createReadStream(to), createGzip({ level: 9 }), createWriteStream(to + '.gz'));
    if (brotli && !to.endsWith('.tgz')) await pipeline(createReadStream(to), createBrotliCompress({ params: { [zlib.BROTLI_PARAM_QUALITY]: 9 } }),
      createWriteStream(to + '.br'));
  }
  console.log(`staged ${d.files.length + 1} files in ${dest}${gzip ? ' with .gz' : ''}${brotli ? ' with .br' : ''}`);
}

function pin(path) {
  const bytes = readFileSync(path);
  validateDescriptor(JSON.parse(bytes));
  console.log(JSON.stringify({ url: 'distribution.json', size: bytes.length, sha256: sha256(bytes) }));
}

function options(args) {
  const o = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--link' || a === '--gzip' || a === '--brotli') o[a.slice(2)] = true;
    else if (a === '--image' || a === '--frontend' || a === '--out') o[a.slice(2)] = args[++i];
    else o._.push(a);
  }
  return o;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [command, ...rest] = process.argv.slice(2);
  const o = options(rest);
  try {
    if (command === 'build' && o._.length === 1) await build(o._[0], o);
    else if (command === 'verify' && o._.length === 1) await verify(o._[0]);
    else if (command === 'stage' && o._.length === 2) await stage(o._[0], o._[1], o);
    else if (command === 'pin' && o._.length === 1) pin(o._[0]);
    else die('usage: julia-distribution build <source.json> --image <dir> [--frontend <dir>] --out <dir> [--link] | verify <dir> | stage <dir> <dest> [--gzip] [--brotli] [--link] | pin <descriptor>');
  } catch (e) {
    die(e.message);
  }
}
