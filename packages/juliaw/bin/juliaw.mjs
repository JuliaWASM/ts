#!/usr/bin/env node
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { catalogue, defaultMirror, defaultDistribution } from '../browser/juliaw-site.js';
import { edgeBase } from '../browser/src/edge-layout.mjs';
import { distribution } from '../node/cache.mjs';
import { launch } from '../node/launch.mjs';

const usage = `Usage: juliaw [--distribution julia-repl] [--mirror URL] [--dir DIR] [--pkg-server URL] [-- Julia arguments]

  --distribution NAME   Pinned terminal distribution (default: ${defaultDistribution})
  --mirror URL          Distribution mirror (default: ${defaultMirror})
  --dir DIR             Cache and guest home (default: $XDG_CACHE_HOME/juliaw or ~/.cache/juliaw)
  --pkg-server URL      Enable guest GET and HEAD requests to this package server only
  -h, --help            Show this help

Julia can read and write the current directory at /work. Use Ctrl-D or exit() to quit.`;

async function main(argv) {
  const end = argv.indexOf('--');
  const { values } = parseArgs({ args: end < 0 ? argv : argv.slice(0, end), options: {
    distribution: { type: 'string', default: defaultDistribution },
    mirror: { type: 'string', default: defaultMirror },
    dir: { type: 'string', default: join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'juliaw') },
    'pkg-server': { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) { console.log(usage); return 0; }
  if (Number(process.versions.node.split('.')[0]) < 24 || typeof WebAssembly.promising !== 'function' ||
      typeof WebAssembly.Suspending !== 'function') throw Error(`Node 24 or later with WebAssembly JSPI is required (found ${process.version})`);
  if (process.platform === 'win32') throw Error('The Node host requires a POSIX system with /bin/sh');
  const name = values.distribution;
  if (!Object.hasOwn(catalogue, name) || catalogue[name].status !== 'available') throw Error(`Unknown distribution: ${name}`);
  if (!values.dir) throw Error('--dir requires a directory');
  const dir = resolve(values.dir);
  if (dir.includes('::') || process.cwd().includes('::')) throw Error('Host directory names cannot contain ::');
  const mirror = edgeBase(values.mirror);
  const server = values['pkg-server'] === undefined ? null : edgeBase(values['pkg-server']);
  const args = end < 0 ? [] : argv.slice(end + 1);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  let image;
  try {
    image = await distribution({ name, dir, mirror, signal: controller.signal,
      progress: (file) => console.error(`juliaw: downloading ${file.path ?? 'distribution.json'} (${file.size} bytes)`) });
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
  controller.signal.throwIfAborted();
  return launch(image, { dir, args, server });
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(`juliaw: ${error.message}`);
  process.exitCode = (error.cause ?? error).name === 'AbortError' ? 130 : 1;
}
