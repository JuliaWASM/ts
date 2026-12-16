import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { catalogue } from '../packages/juliaw/browser/src/catalogue.mjs';
import { SOURCE_SCHEMA, validateDescriptor } from '../packages/juliaw/browser/src/descriptor.mjs';
import { descriptorKey, objectKey } from '../packages/juliaw/browser/src/edge-layout.mjs';

const root = new URL('../distributions/', import.meta.url);
const candidates = JSON.parse(readFileSync(new URL('release-candidates.json', root)));
for (const [name, { status, pin }] of Object.entries(catalogue)) {
  const dir = new URL(name + '/', root);
  const bytes = readFileSync(new URL('distribution.json', dir));
  const descriptor = validateDescriptor(JSON.parse(bytes));
  for (const file of descriptor.files) objectKey(file);
  const recipe = readFileSync(new URL('source.json', dir));
  const source = JSON.parse(recipe);
  const producer = '0.1.0';
  const sha256 = (data) => createHash('sha256').update(data).digest('hex');
  assert.equal(source.schema, SOURCE_SCHEMA);
  assert.equal(source.name, name);
  assert.equal(source.version, pin.version);
  assert.equal(descriptor.name, name);
  assert.equal(descriptor.version, pin.version);
  assert.equal(descriptor.producer.source, sha256(recipe));
  assert.equal(descriptor.producer.tool, '@julialang/juliaw/bin/julia-distribution ' + producer);
  assert.equal(bytes.length, pin.size);
  assert.equal(sha256(bytes), pin.sha256);
  assert.equal(pin.url, descriptorKey({ name, ...pin }));
  assert.deepEqual(pin, JSON.parse(readFileSync(new URL('pin.json', dir))));
  if (status === 'available') assert.deepEqual(pin, candidates[name]);
  else assert(!Object.hasOwn(candidates, name));
}
assert.deepEqual(Object.keys(candidates), Object.entries(catalogue).filter(([, release]) =>
  release.status === 'available').map(([name]) => name));
console.log('3 source identities, descriptors, pins, and catalogue statuses verified');
