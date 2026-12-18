import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { get } from 'node:http';
import { Transform, pipeline } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listen } from '../serve.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

export async function localWorker(plan, scratch, module) {
  const { Miniflare } = await import(pathToFileURL(module).href);
  const mainModule = 'tools/edge/worker/index.mjs';
  const config = await readFile(join(root, 'tools/edge/worker/wrangler.toml'), 'utf8');
  const [, releases] = config.match(/^\[vars\]\s+ADDITIONAL_RELEASES = "([^"]+)"$/m) ?? [];
  if (!releases) throw Error('Missing Worker release allowlist');
  const dependencies = ['catalogue', 'descriptor', 'edge-layout', 'range']
    .map((name) => 'packages/juliaw/browser/src/' + name + '.mjs');
  const modules = Object.fromEntries(await Promise.all([mainModule, ...dependencies].map(async (name) =>
    [name, { type: 'esm', contents: await readFile(join(root, name), 'utf8') }])));
  const worker = new Miniflare({
    host: '127.0.0.1', port: 0, cf: false, resourcePersistencePath: join(scratch, 'worker-storage'),
    enableDevRegistry: false, logRequests: false,
    workers: [{
      config: { name: 'mirror', compatibilityDate: '2026-04-01',
        manifest: { mainModule, modulesRoot: root, modules },
        env: { DIST: { type: 'r2', name: plan.bucket }, ADDITIONAL_RELEASES: { type: 'text', value: releases } } },
      dev: { unsafeDirectSockets: [{ host: '127.0.0.1', port: 0 }],
        outboundService: { type: 'node-handler', handler: () => new Response(null, { status: 403 }) } },
    }],
  });
  const put = async (row, bucket) => bucket.put(row.key, row.body ?? await readFile(row.file), {
    httpMetadata: { contentType: row.type, cacheControl: row.cache },
  });
  try {
    const url = await worker.unsafeGetDirectURL();
    const bucket = await worker.getR2Bucket('DIST');
    for (const row of [...plan.objects, ...(plan.variants ?? []), ...plan.descriptors, ...plan.channels]) await put(row, bucket);
    return { url: url.href, bucket, caches: () => worker.getCaches(),
      restore: (row) => put(row, bucket), close: () => worker.dispose() };
  } catch (error) {
    await worker.dispose();
    throw error;
  }
}

export async function serveWorkerMirrors(plan, scratch, module) {
  const worker = await localWorker(plan, scratch, module);
  const requests = [];
  const corrupt = new Set();
  const stallAfter = new Map();

  function proxy(prefix) {
    return listen(async (req, res) => {
      const key = req.url.slice(1);
      const entry = { prefix, key, method: req.method, origin: req.headers.origin ?? null, bytes: 0 };
      requests.push(entry);
      // Forward the encoded body unchanged. Fetch would decode it before the browser sees it.
      const body = await new Promise((resolve, reject) => {
        get(new URL(req.url, worker.url), { method: req.method,
          headers: { ...req.headers, host: new URL(worker.url).host } }, resolve).on('error', reject);
      });
      entry.encoding = body.headers['content-encoding'];
      entry.range = req.headers.range;
      entry.status = body.statusCode;
      res.writeHead(body.statusCode, body.headers);
      const limit = stallAfter.get(key);
      if (limit) {
        for await (const chunk of body) {
          const bytes = chunk.subarray(0, limit - entry.bytes);
          entry.bytes += bytes.length;
          res.write(bytes);
          if (entry.bytes === limit) {
            await once(res, 'close');
            break;
          }
        }
        return res.end();
      }
      body.on('data', chunk => { entry.bytes += chunk.length; });
      if (!corrupt.has(key) || !prefix) return pipeline(body, res, () => {});
      let first = true;
      const damage = new Transform({
        transform(chunk, _encoding, callback) {
          if (first && chunk.length) { chunk[0] ^= 0xff; first = false; }
          callback(null, chunk);
        },
      });
      pipeline(body, damage, res, () => {});
    });
  }

  let primary, replica;
  try {
    primary = await proxy('');
    replica = await proxy('replica/');
    return { url: primary.url, replica: replica.url, requests, corrupt, stallAfter, async close() {
      await Promise.all([primary.close(), replica.close()]);
      await worker.close();
    } };
  } catch (error) {
    await Promise.all([primary?.close(), replica?.close()]);
    await worker.close();
    throw error;
  }
}
