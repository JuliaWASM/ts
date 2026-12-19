import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { HOST_CONTRACT } from '../packages/juliaw/browser/src/descriptor.mjs';
import { kitFiles } from '../packages/juliaw/browser/src/kit-files.mjs';

const { values } = parseArgs({ options: { from: { type: 'string' }, julia: { type: 'string' } } });
const browser = new URL('../packages/juliaw/browser/', import.meta.url);
const host = new URL('host/', browser);
const read = (file) => readFileSync(new URL(file, host));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const snapshot = JSON.parse(read('HOST.json'));
const entries = Object.entries(snapshot.files);
assert.equal(snapshot.hostContract, HOST_CONTRACT);
assert.match(snapshot.commit, /^[a-f0-9]{40}$/);
assert.equal(hash(read('wasm-host.json')), snapshot.juliaContract.sha256);
assert.deepEqual(readdirSync(host).sort(), [...Object.keys(snapshot.files), 'HOST.json', 'wasm-host.json'].sort());
const imports = new Set(['web-run.mjs', 'instance.mjs']);
for (const [file, digest] of entries) {
  const bytes = read(file);
  assert.equal(hash(bytes), digest, file);
  if (file.endsWith('.mjs')) {
    for (const match of bytes.toString().matchAll(/['"]\.\/([a-z0-9-]+\.mjs)['"]/g)) imports.add(match[1]);
  }
  if (values.from) {
    const source = execFileSync('git', ['-C', values.from, 'show', `${snapshot.commit}:${file}`]);
    assert.equal(hash(source), snapshot.upstreamFiles?.[file] ?? digest, file);
  }
}
assert.deepEqual([...imports].sort(), Object.keys(snapshot.files).filter((file) => file.endsWith('.mjs')).sort());
if (values.julia) assert.deepEqual(read('wasm-host.json'), execFileSync('git',
  ['-C', values.julia, 'show', `${snapshot.juliaContract.commit}:${snapshot.juliaContract.path}`]));
const modules = ['host', 'src'].flatMap((dir) =>
  readdirSync(new URL(dir + '/', browser)).filter((file) => file.endsWith('.mjs') && file !== 'script.mjs')
    .map((file) => dir + '/' + file));
assert.deepEqual([...kitFiles].sort(), [...modules, 'juliaw-site.js', 'juliaw-sw.js', 'juliaw.js'].sort());
console.log(`${entries.length} pinned host files, 1 Julia contract and ${kitFiles.length} offline kit URLs verified`);

const node = new URL('../node/host/', browser);
const runner = JSON.parse(readFileSync(new URL('HOST.json', node)));
for (const key of ['origin', 'commit', 'hostContract']) assert.equal(runner[key], snapshot[key]);
const shared = new Set();
for (const [file, digest] of Object.entries(runner.files)) {
  const bytes = readFileSync(new URL(file, node));
  assert.equal(hash(bytes), digest, file);
  if (values.from) assert.deepEqual(bytes, execFileSync('git', ['-C', values.from, 'show', `${runner.commit}:${file}`]), file);
  for (const [, name] of bytes.toString().matchAll(/from '\.\/([a-z-]+\.mjs)'/g)) {
    if (!Object.hasOwn(runner.files, name)) {
      assert(Object.hasOwn(snapshot.files, name), name);
      shared.add(name);
    }
  }
}
assert.deepEqual(readdirSync(node).sort(), ['HOST.json', ...Object.keys(runner.files), ...shared].sort());
console.log(`${Object.keys(runner.files).length} pinned Node host files and ${shared.size} shared entry points verified`);
