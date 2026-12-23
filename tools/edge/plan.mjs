import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { readFile, realpath, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { validateDescriptor, checkPackaging } from '../../packages/juliaw/browser/src/descriptor.mjs';
import { catalogue as defaults } from '../../packages/juliaw/browser/src/catalogue.mjs';
import { DESCRIPTOR_LIMIT } from '../../packages/juliaw/browser/src/assets.mjs';
import { descriptorKey, edgeBase, immutable, mutable, objectKey, validSHA, validVersion } from '../../packages/juliaw/browser/src/edge-layout.mjs';

export const defaultBucket = 'wasm-dist';
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function identity(path) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += chunk.length;
    hash.update(chunk);
  }
  return { size, sha256: hash.digest('hex') };
}

export async function checkFile(path, record) {
  if (/[\t\r\n]/.test(path) || await realpath(path) !== path) throw Error(`Unsafe input path: ${path}`);
  const info = await stat(path);
  if (!info.isFile() || info.size !== record.size) throw Error(`Unexpected file size: ${path}`);
  const actual = await identity(path);
  if (record.size !== actual.size || record.sha256 !== actual.sha256) throw Error(`SHA-256 mismatch: ${path}`);
}

export async function planRelease({ stage, approved, base, catalogue: path, bucket = defaultBucket }) {
  base = edgeBase(base);
  const catalogue = path ? JSON.parse(await readFile(path, 'utf8')) : defaults;
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket ?? '')) throw Error('Provide a valid R2 bucket name.');
  const review = JSON.parse(await readFile(approved, 'utf8'));
  if (!review || typeof review !== 'object' || Array.isArray(review)) throw Error('Expected an approved release map.');
  const entries = Object.entries(review);
  if (!entries.length || entries.some(([name]) => !Object.hasOwn(catalogue, name))) throw Error('Release name is outside the public allowlist.');
  for (const [name, pin] of entries) {
    const release = catalogue[name];
    if (release.status !== 'available') throw Error(`Release is not enabled in the public catalogue: ${name}`);
    if (!pin || !validVersion(pin.version) || !validSHA(pin.sha256) || !Number.isSafeInteger(pin.size) ||
        pin.size < 1 || pin.size > DESCRIPTOR_LIMIT) throw Error(`Invalid approved pin: ${name}`);
    const expected = release.pin;
    if (expected.url !== descriptorKey({ ...expected, name }) || pin.version !== expected.version ||
        pin.sha256 !== expected.sha256 || pin.size !== expected.size ||
        pin.url !== undefined && pin.url !== expected.url) throw Error(`Approval does not match the enabled catalogue pin: ${name}`);
  }
  const root = await realpath(stage);
  const objects = new Map(), descriptors = [], channels = [];
  for (const [name, pin] of entries) {
    const url = descriptorKey({ ...pin, name });
    const dir = join(root, name);
    const file = join(dir, 'distribution.json');
    await checkFile(file, pin);
    const d = validateDescriptor(JSON.parse(await readFile(file, 'utf8')));
    if (d.name !== name || d.version !== pin.version || !d.notices?.length) throw Error(`Release identity or notices mismatch: ${name}`);
    for (const record of d.files) {
      const { key, type } = objectKey(record);
      const file = join(dir, record.path);
      if (record.size > 1 << 30) throw Error(`File exceeds the browser kit's limit: ${record.path}`);
      await checkFile(file, record);
      objects.set(key, { key, type, sha256: record.sha256, size: record.size, file, cache: immutable });
    }
    checkPackaging(d, JSON.parse(await readFile(join(dir, d.image.packaging), 'utf8')));
    descriptors.push({ key: url, type: 'application/json', sha256: pin.sha256, size: pin.size, file, cache: immutable });
    const body = JSON.stringify({ name, version: pin.version, url, size: pin.size, sha256: pin.sha256 }) + '\n';
    channels.push({ key: `v1/channels/${name}/stable.json`, type: 'application/json', sha256: digest(body),
      size: Buffer.byteLength(body), body, cache: mutable });
  }
  return { base, bucket, objects: [...objects.values()], descriptors, channels };
}

export async function planVariants(plan, directory) {
  const variants = [];
  let decoded = 0, saved = 0;
  for (const row of plan.objects) {
    decoded += row.size;
    if (row.type === 'application/gzip') continue;
    const key = row.key + '.gz';
    const file = join(directory, key.split('/').at(-1));
    await pipeline(createReadStream(row.file), createGzip({ level: 6 }), createWriteStream(file, { flags: 'wx' }));
    const encoded = await identity(file);
    if (encoded.size * 100 > row.size * 95) {
      await rm(file);
      continue;
    }
    const hash = createHash('sha256');
    let size = 0;
    await pipeline(createReadStream(file), createGunzip(), async (chunks) => {
      for await (const chunk of chunks) {
        size += chunk.length;
        hash.update(chunk);
      }
    });
    if (size !== row.size || hash.digest('hex') !== row.sha256) throw Error(`Invalid compressed variant: ${key}`);
    variants.push({ key, file, ...encoded, type: row.type, cache: row.cache, original: row });
    saved += row.size - encoded.size;
  }
  return { variants, decoded, wire: decoded - saved, saved };
}
