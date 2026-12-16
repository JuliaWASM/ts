import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { validateDescriptor, checkPackaging } from '../../packages/juliaw/browser/src/descriptor.mjs';
import { DESCRIPTOR_LIMIT } from '../../packages/juliaw/browser/src/assets.mjs';
import { descriptorKey, edgeBase, immutable, mutable, objectKey, validSHA, validVersion } from '../../packages/juliaw/browser/src/edge-layout.mjs';

export const publicNames = ['julia-repl', 'pluto-welcome', 'pluto-plants'];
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

export async function planRelease({ stage, approved, base, bucket }) {
  base = edgeBase(base);
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket ?? '')) throw Error('Provide a valid R2 bucket name.');
  const root = await realpath(stage);
  const review = JSON.parse(await readFile(approved, 'utf8'));
  if (!review || typeof review !== 'object' || Array.isArray(review)) throw Error('Expected an approved release map.');
  const entries = Object.entries(review);
  if (!entries.length || entries.some(([name]) => !publicNames.includes(name))) throw Error('Release name is outside the public allowlist.');
  const objects = new Map(), descriptors = [], channels = [];
  for (const [name, pin] of entries) {
    if (!pin || !validVersion(pin.version) || !validSHA(pin.sha256) || !Number.isSafeInteger(pin.size) ||
        pin.size < 1 || pin.size > DESCRIPTOR_LIMIT) throw Error(`Invalid approved pin: ${name}`);
    const url = descriptorKey({ ...pin, name });
    if (pin.url !== undefined && pin.url !== url) throw Error(`Unexpected release URL: ${name}`);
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
