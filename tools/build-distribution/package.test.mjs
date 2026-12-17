import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packageImage } from './package.mjs';

const record = bytes => ({ size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });

test('preserves split identities, maps the depot and rejects damaged inputs', t => {
  const root = mkdtempSync(join(tmpdir(), 'split-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const bin = join(root, 'bin');
  const out = join(root, 'packed');
  const code = Buffer.from([0,97,115,109,1,0,0,0]);
  const data = Buffer.alloc(250, 17);
  const chunk = { ...record(data), name: 'julia.wasm.data.000000.' + record(data).sha256 + '.bin' };
  const manifest = { code: record(code), chunks: [chunk] };
  mkdirSync(bin);
  writeFileSync(join(bin, 'julia.wasm'), code);
  writeFileSync(join(bin, chunk.name), data);
  writeFileSync(join(bin, 'julia.wasm.data.json'), JSON.stringify(manifest));
  for (const dir of ['base', 'environments/image', 'packages/Example/slug', 'artifacts/hash', 'wasi']) {
    const path = join(root, 'share/julia', dir);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'test'), dir);
  }
  packageImage(root, out);
  const table = JSON.parse(readFileSync(join(out, 'packaging.json')));
  function payload(range) {
    const file = readFileSync(join(out, range.file));
    assert.deepEqual(record(file), table.carriers[range.file]);
    assert.ok(WebAssembly.validate(file));
    return file.subarray(range.offset, range.offset + range.length);
  }
  assert.deepEqual(payload(table.code.pieces[0]), code);
  assert.deepEqual(payload(table.chunks[chunk.name]), data);
  assert.equal(table.fs.files.length, 4);
  for (const [path, part, offset, length] of table.fs.files) {
    const dir = payload(table.fs.parts[part]).subarray(offset, offset + length).toString();
    assert.equal(path, join(dir === 'base' ? '/julia/share/julia' : '/depot', dir, 'test'));
  }
  writeFileSync(join(bin, chunk.name), Buffer.alloc(data.length));
  assert.throws(() => packageImage(root, join(root, 'bad')), /SHA-256 mismatch/);
});
