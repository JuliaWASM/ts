import { createHash, randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { catalogue } from '../browser/juliaw-site.js';
import { validateDescriptor } from '../browser/src/descriptor.mjs';
import { objectKey } from '../browser/src/edge-layout.mjs';

export async function cacheDirectory(path) {
  try { await mkdir(path, { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'ENOENT') {
      await cacheDirectory(dirname(path));
      return cacheDirectory(path);
    }
    if (error.code !== 'EEXIST') throw error;
  }
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== process.geteuid() || (info.mode & 0o022))
    throw Error(`Unsafe cache directory: ${path} (use an owned, non-symlink directory with mode 0700)`);
  return path;
}

async function cachedBytes(path, size, partial = false) {
  let file;
  try {
    if (!(await lstat(path)).isFile()) throw Error(`Unsafe cache file: ${path}`);
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile()) throw Error(`Unsafe cache file: ${path}`);
    if (partial ? info.size >= size : info.size !== size) return;
    return await file.readFile();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  } finally { await file?.close(); }
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function download(url, path, record, signal, retry = false) {
  const { size, sha256 } = record;
  const part = path + '.part';
  const prefix = retry ? undefined : await cachedBytes(part, size, true);
  const headers = { 'Accept-Encoding': 'identity' };
  const offset = prefix?.length ?? 0;
  if (offset) headers.Range = `bytes=${offset}-`;
  const response = await fetch(url, { headers, signal, redirect: 'error' });
  const resume = response.status === 206;
  const range = `bytes ${offset}-${size - 1}/${size}`;
  if (response.status !== 200 && !(resume && offset && response.headers.get('content-range') === range)) {
    await response.body?.cancel();
    if (offset && (response.status === 416 || resume)) {
      await rm(part, { force: true });
      return download(url, path, record, signal, true);
    }
    throw Error(resume ? 'invalid Content-Range' : `HTTP ${response.status}`);
  }

  // Concurrent launches may share a prefix, but never a writable file.
  const temp = path + '.' + randomUUID();
  const result = Buffer.allocUnsafe(size);
  let count = 0;
  async function* bytes() {
    if (resume) yield prefix;
    yield* response.body;
  }
  async function* checked() {
    for await (const chunk of bytes()) {
      count += chunk.length;
      if (count > size) throw Error(`expected at most ${size} bytes`);
      result.set(chunk, count - chunk.length);
      yield chunk;
    }
  }
  try {
    await pipeline(checked(), createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
    if (count !== size) throw Error(`received ${count} bytes, expected ${size}`);
    if (digest(result) !== sha256) {
      await rm(part, { force: true });
      if (resume) return await download(url, path, record, signal, true);
      throw Error(`SHA-256 mismatch, expected ${sha256}`);
    }
    await rename(temp, path);
    await rm(part, { force: true });
    return result;
  } catch (error) {
    if (count < size && (await lstat(temp).catch(() => null))?.size > offset) await rename(temp, part);
    throw error;
  } finally {
    await rm(temp, { force: true });
  }
}

async function downloadGzip(url, path, { size, sha256 }, signal, prefix) {
  const part = path + '.gz.part';
  const offset = prefix?.length ?? 0;
  const headers = { 'Accept-Encoding': 'identity' };
  if (offset) headers.Range = `bytes=${offset}-`;
  const response = await fetch(url + '.gz', { headers, signal, redirect: 'error' });
  const resume = response.status === 206;
  const length = Number(response.headers.get('Content-Length'));
  const total = length + (resume ? offset : 0);
  const range = `bytes ${offset}-${total - 1}/${total}`;
  const complete = offset > 0 && response.status === 416 && response.headers.get('Content-Range') === `bytes */${offset}`;
  if (complete) await response.body?.cancel();
  else if (response.headers.has('Content-Encoding') || !Number.isSafeInteger(length) || length <= 0 || total > size ||
      response.status !== 200 && !(resume && offset && response.headers.get('Content-Range') === range)) {
    await response.body?.cancel();
    return;
  }

  const temp = path + '.' + randomUUID();
  const result = Buffer.allocUnsafe(size);
  let received = 0, decoded = 0;
  async function* compressed(body) {
    const file = await open(temp, 'wx', 0o600);
    try {
      if (resume) await file.writeFile(prefix);
      // Expose the prefix even across SIGKILL. Each writer keeps its own open inode.
      await rename(temp, part);
      if (resume) yield prefix;
      for await (const chunk of body) {
        received += chunk.length;
        if (received > length) throw Error('Oversized gzip response');
        await file.writeFile(chunk);
        yield chunk;
      }
      if (received !== length) throw Error('Incomplete gzip response');
    } finally { await file.close(); }
  }
  try {
    const sources = complete ? [Readable.from([prefix])] : [Readable.fromWeb(response.body), compressed];
    await pipeline(...sources, createGunzip(), async (chunks) => {
      for await (const chunk of chunks) {
        if (decoded + chunk.length > size) throw Error('Oversized decoded object');
        result.set(chunk, decoded);
        decoded += chunk.length;
      }
    }, { signal });
    if (decoded !== size || digest(result) !== sha256) throw Error('Invalid decoded object');
    await writeFile(temp, result, { flag: 'wx', mode: 0o600 });
    await rename(temp, path);
    await rm(path + '.part', { force: true });
    return result;
  } finally { await rm(temp, { force: true }); }
}

export async function cacheObject(directory, url, record, { signal, progress, gzip = false } = {}) {
  signal?.throwIfAborted();
  const path = join(directory, record.sha256);
  const bytes = await cachedBytes(path, record.size);
  if (bytes?.length === record.size && digest(bytes) === record.sha256) return bytes;
  progress?.(record);
  try {
    let result;
    if (gzip) {
      const prefix = await cachedBytes(path + '.gz.part', record.size, true);
      try { result = await downloadGzip(url, path, record, signal, prefix); }
      catch { signal?.throwIfAborted(); }
    }
    result ??= await download(url, path, record, signal);
    if (gzip) await rm(path + '.gz.part', { force: true });
    return result;
  } catch (error) {
    throw Error(`${url}: ${error.message}${error.cause?.message ? ' (' + error.cause.message + ')' : ''}`, { cause: error });
  }
}

export async function distribution({ dir, mirror, name, signal, progress, includeLibrarySources = false }) {
  await cacheDirectory(dir);
  const directory = await cacheDirectory(join(dir, 'objects'));
  await cacheDirectory(join(dir, 'home'));
  const { pin } = catalogue[name];
  const get = (key, record, gzip) => cacheObject(directory, new URL(key, mirror), record, { signal, progress, gzip });
  const descriptor = validateDescriptor(JSON.parse(await get(pin.url, pin)));
  if (descriptor.name !== name || descriptor.version !== pin.version || !descriptor.launch.terminal)
    throw Error(`Expected terminal distribution ${name} ${pin.version}`);
  const files = new Map();
  for (const file of descriptor.files) {
    if (file.role !== 'library-source' || includeLibrarySources) {
      files.set(file.path, await get(objectKey(file).key, file, true));
    }
  }
  return { descriptor, files };
}
