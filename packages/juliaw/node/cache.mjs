import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { catalogue } from '../browser/juliaw-site.js';
import { validateDescriptor } from '../browser/src/descriptor.mjs';
import { objectKey } from '../browser/src/edge-layout.mjs';

async function fileSize(path) {
  try { return (await stat(path)).size; }
  catch (error) { if (error.code === 'ENOENT') return -1; throw error; }
}

async function verified(path, { size, sha256 }) {
  if (await fileSize(path) !== size) return false;
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex') === sha256;
}

async function download(url, path, record, signal, retry = false) {
  const { size, sha256 } = record;
  const part = path + '.part';
  const have = retry ? 0 : await fileSize(part);
  let prefix;
  if (have > 0 && have < size) {
    try { prefix = await readFile(part); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const headers = { 'Accept-Encoding': 'identity' };
  const offset = prefix?.length ?? 0;
  if (offset) headers.Range = `bytes=${offset}-`;
  const response = await fetch(url, { headers, signal, redirect: 'error' });
  const resume = response.status === 206;
  const range = `bytes ${offset}-${size - 1}/${size}`;
  if (response.status !== 200 && !(resume && offset && response.headers.get('content-range') === range)) {
    await response.body?.cancel();
    throw Error(resume ? 'invalid Content-Range' : `HTTP ${response.status}`);
  }

  // Concurrent launches may share a prefix, but never a writable file.
  const temp = path + '.' + randomUUID();
  const hash = createHash('sha256');
  let count = 0;
  async function* bytes() {
    if (resume) yield prefix;
    yield* response.body;
  }
  async function* checked() {
    for await (const chunk of bytes()) {
      count += chunk.length;
      if (count > size) throw Error(`expected at most ${size} bytes`);
      hash.update(chunk);
      yield chunk;
    }
  }
  try {
    await pipeline(checked(), createWriteStream(temp, { flags: 'wx' }));
    if (count !== size) throw Error(`received ${count} bytes, expected ${size}`);
    if (hash.digest('hex') !== sha256) {
      await rm(part, { force: true });
      if (resume) return await download(url, path, record, signal, true);
      throw Error(`SHA-256 mismatch, expected ${sha256}`);
    }
    await rename(temp, path);
    await rm(part, { force: true });
  } catch (error) {
    if (count < size && await fileSize(temp) > offset) await rename(temp, part);
    throw error;
  } finally {
    await rm(temp, { force: true });
  }
}

export async function cacheObject(directory, url, record, { signal, progress } = {}) {
  signal?.throwIfAborted();
  const path = join(directory, record.sha256);
  if (await verified(path, record)) return path;
  progress?.(record);
  try {
    await download(url, path, record, signal);
  } catch (error) {
    throw Error(`${url}: ${error.message}${error.cause?.message ? ' (' + error.cause.message + ')' : ''}`, { cause: error });
  }
  return path;
}

export async function distribution({ dir, mirror, name, signal, progress }) {
  const directory = join(dir, 'objects');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const { pin } = catalogue[name];
  const get = (key, record) => cacheObject(directory, new URL(key, mirror), record, { signal, progress });
  const descriptor = validateDescriptor(JSON.parse(await readFile(await get(pin.url, pin), 'utf8')));
  if (descriptor.name !== name || descriptor.version !== pin.version || !descriptor.launch.terminal)
    throw Error(`Expected terminal distribution ${name} ${pin.version}`);
  const files = new Map();
  for (const file of descriptor.files) files.set(file.path, await get(objectKey(file).key, file));
  return { descriptor, files };
}
