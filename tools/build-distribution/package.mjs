import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, linkSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { descriptorKey, objectKey } from '../../packages/juliaw/browser/src/edge-layout.mjs';
import { DESCRIPTOR_LIMIT } from '../../packages/juliaw/browser/src/assets.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const mkdir = path => mkdirSync(path, { recursive: true });
const max = 1 << 30;

function uleb(n) {
  const bytes = [];
  while (n >= 128) {
    bytes.push((n & 127) | 128);
    n >>>= 7;
  }
  return [...bytes, n];
}

function* guestFiles(data, rel = '') {
  const entries = readdirSync(join(data, rel), { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(rel, entry.name);
    const top = path.split('/')[0];
    const depot = ['packages', 'artifacts', 'environments'].includes(top);
    if (!depot && !['base', 'stdlib', 'Compiler', 'JuliaLowering', 'JuliaSyntax', 'terminfo', 'cert.pem'].includes(top)) continue;
    if (entry.name === '.git') continue;
    if (entry.isDirectory()) yield* guestFiles(data, path);
    else if (entry.isFile()) yield [join(depot ? '/depot' : '/julia/share/julia', path), join(data, path)];
    else throw Error('Expected regular file or directory in image: ' + path);
  }
}

export function packageImage(prefix, out) {
  const bin = join(prefix, 'bin');
  const manifest = 'img/julia.wasm.data.json';
  mkdir(join(out, 'img'));
  mkdir(join(out, 'fs'));
  cpSync(join(bin, 'julia.wasm.data.json'), join(out, manifest));
  const split = JSON.parse(readFileSync(join(out, manifest)));
  const carriers = {}, chunks = {}, parts = [], files = [];
  function carrier(file, bytes) {
    if (bytes.length > max - 32) throw Error(file + ' exceeds the kit limit. Split into smaller chunks.');
    const name = Buffer.from('julia.payload');
    const section = Buffer.from([...uleb(name.length), ...name]);
    const header = Buffer.from([0,97,115,109,1,0,0,0,0,...uleb(section.length + bytes.length),...section]);
    writeFileSync(join(out, file), header);
    appendFileSync(join(out, file), bytes);
    const digest = createHash('sha256').update(header).update(bytes).digest('hex');
    carriers[file] = { size: header.length + bytes.length, sha256: digest };
    return { file, offset: header.length, length: bytes.length, sha256: sha(bytes) };
  }
  function checked(path, expected) {
    if (statSync(path).size !== expected.size || expected.size > max - 32)
      throw Error('Bad size or over 1 GiB: ' + path);
    const bytes = readFileSync(path);
    if (sha(bytes) !== expected.sha256) throw Error('SHA-256 mismatch: ' + path);
    return bytes;
  }
  const code = checked(join(bin, 'julia.wasm'), split.code);
  const pieces = [];
  const limit = 32 << 20;
  for (let i = 0; i < code.length; i += limit)
    pieces.push(carrier(`img/code-${pieces.length}.wasm`, code.subarray(i, i + limit)));
  for (const [i, chunk] of split.chunks.entries()) {
    if (!/^julia\.wasm\.data\.\d+\.[0-9a-f]{64}\.bin$/.test(chunk.name)) throw Error('Bad split chunk name');
    chunks[chunk.name] = carrier(`img/data-${i}.wasm`, checked(join(bin, chunk.name), chunk));
  }
  let pending = [], size = 0;
  function flush() {
    if (pending.length) parts.push(carrier(`fs/files-${parts.length}.wasm`, Buffer.concat(pending)));
    pending = [];
    size = 0;
  }
  for (const [path, from] of guestFiles(join(prefix, 'share/julia'))) {
    const length = statSync(from).size;
    if (length > limit) throw Error('Guest file exceeds 32 MiB: ' + path);
    if (size + length > limit) flush();
    files.push([path, parts.length, size, length]);
    pending.push(readFileSync(from));
    size += length;
  }
  flush();
  const table = { version: 1, module: 'img/julia.wasm', manifest, code: { ...split.code, pieces },
    chunks, fs: { parts, files }, carriers, total_download: Object.values(carriers).reduce((n,c) => n+c.size, 0) };
  writeFileSync(join(out, 'packaging.json'), JSON.stringify(table) + '\n');
}

export function writeMirror(dist, browser, out) {
  const descriptor = join(dist, 'distribution.json');
  const bytes = readFileSync(descriptor);
  if (bytes.length > DESCRIPTOR_LIMIT) throw Error('Descriptor exceeds 4 MiB');
  const { name, version, files } = JSON.parse(bytes);
  const sha256 = sha(bytes);
  const url = descriptorKey({ name, version, sha256 });
  const pin = { version, url, size: bytes.length, sha256 };
  mkdir(dirname(join(out, url)));
  mkdir(join(out, 'v1/sha256'));
  linkSync(descriptor, join(out, url));
  const linked = new Set();
  for (const file of files) {
    const { key } = objectKey(file);
    if (!linked.has(key)) linkSync(join(dist, file.path), join(out, key));
    linked.add(key);
  }
  const app = join(out, 'app');
  cpSync(browser, app, { recursive: true });
  for (const file of ['LICENSE.md', 'NOTICE.md']) cpSync(join(dirname(browser), file), join(app, file));
  const catalogue = { [name]: { status: 'available', pin } };
  writeFileSync(join(app, 'juliaw-site.js'), `import { kitFiles } from './src/kit-files.mjs';
export const catalogue = ${JSON.stringify(catalogue)};
export const defaultDistribution = ${JSON.stringify(name)};
export const defaultMirror = new URL('../', import.meta.url).href;
export const mirrors = [defaultMirror];
export const shellRevision = '${sha256}';
export const shell = ['', ...kitFiles];
`);
  writeFileSync(join(app, 'index.html'), `<!doctype html>
<meta charset="utf-8">
<title>${name}</title>
<script type="module" src="./juliaw.js"></script>
<pre id="output">Starting Julia…</pre>
<script type="module">
const out = document.querySelector('#output');
try {
  const { session } = await window.juliaw;
  const decoder = new TextDecoder();
  let text = '';
  session.on('output', ({bytes}) => { text += decoder.decode(bytes, {stream:true}); });
  session.on('prompt', () => {
    const value = text.split(/\\x1b\\]133;C(?:\\x07|\\x1b\\\\)/).at(-1).split('\\x1b]133;D')[0];
    const lines = value.replace(/\\x1b\\[[0-?]*[ -/]*[@-~]/g, '').split('\\n');
    const result = lines.filter(line => !line.includes('julia> ')).join('\\n').trim();
    if (result) out.textContent += result + '\\n';
    text = '';
  });
  out.textContent = '';
  await session.stdin.write('println(VERSION)\\r');
} catch (error) { out.textContent = error.message; }
</script>\n`);
  console.log(JSON.stringify({ [name]: pin }, null, 2));
}
