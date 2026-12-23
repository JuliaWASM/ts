import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isatty } from 'node:tty';
import { checkPackaging, launchConfig } from '../browser/src/descriptor.mjs';
import { imageManifest } from '../browser/host/image-data.mjs';
import { cacheDirectory } from './cache.mjs';

const host = fileURLToPath(new URL('./host/', import.meta.url));

function unpack({ descriptor, files }, config, run) {
  const root = join(run, 'root');
  const p = checkPackaging(descriptor, JSON.parse(files.get(descriptor.image.packaging)));
  const manifest = imageManifest(files.get(p.manifest).toString('utf8'), p.manifest);
  const module = join(run, p.module);
  mkdirSync(dirname(module), { recursive: true, mode: 0o700 });
  const slice = ({ file, offset, length }) => files.get(file).subarray(offset, offset + length);
  for (const piece of p.code.pieces) appendFileSync(module, slice(piece));
  writeFileSync(module + '.data.json', files.get(p.manifest));
  for (const { file } of Object.values(p.libraries ?? {})) writeFileSync(join(run, file), files.get(file));
  for (const { name } of manifest.chunks) writeFileSync(join(dirname(module), name), slice(p.chunks[name]));

  for (const dir of [...config.dirs, '/work']) mkdirSync(join(root, dir), { recursive: true, mode: 0o700 });
  function write(path, data) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, data);
  }
  const parts = p.fs.parts.map(slice);
  for (const [path, part, offset, length] of p.fs.files) write(path, parts[part].subarray(offset, offset + length));
  for (const file of config.files) write(file.path, file.dist ? files.get(file.dist) : file.text);
  files.clear();
  return { module, root };
}

function send(pid, name) {
  try { return process.kill(pid, name); }
  catch (error) {
    if (error.code !== 'ESRCH') throw error;
    return false;
  }
}

async function runGuest(args, signal) {
  signal.throwIfAborted();
  // Job control keeps terminal interrupts out of npm's group. The foreground
  // job reports its PID before exec so the supervising shell can wait for it.
  const tty = isatty(0);
  const job = `trap : HUP INT TERM
    /bin/sh -c 'echo "$$" >&3; exec /bin/sh "$@" 3>&-' juliaw "$@"
    exit $?`;
  const child = tty
    ? spawn('/bin/sh', ['-mc', job, 'juliaw', ...args], { stdio: ['inherit', 'inherit', 'inherit', 'pipe'] })
    : spawn('/bin/sh', args, { stdio: 'inherit', detached: true });
  let pid = tty ? undefined : child.pid;
  let timer;
  function signalJob(name) {
    // Without job control the runner can share its parent's process group.
    if (!send(-pid, name)) send(pid, name);
  }
  function stop() {
    if (!pid) return;
    signalJob(signal.reason);
    timer = setTimeout(() => signalJob('SIGKILL'), 750);
  }
  signal.addEventListener('abort', stop);
  if (tty) {
    createInterface({ input: child.stdio[3] }).once('line', (line) => {
      pid = Number(line);
      if (signal.aborted) stop();
    });
  }
  try {
    const [code, reason] = await once(child, 'close');
    return code ?? 128 + constants.signals[reason];
  } finally {
    signal.removeEventListener('abort', stop);
    clearTimeout(timer);
    if (signal.aborted && pid) send(-pid, 'SIGKILL');
  }
}

export async function launch(image, { dir, args, server, signal }) {
  const network = server ? { mode: 'packages', proxyURL: server } : { mode: 'offline' };
  if (!isatty(1)) args = ['--color=no', ...args];
  const config = launchConfig(image.descriptor, { args, network });
  const [argv0, ...options] = config.args;
  await cacheDirectory(dir);
  const home = await cacheDirectory(join(dir, 'home'));
  const run = await cacheDirectory(mkdtempSync(join(dir, 'run-')));
  try {
    const { module, root } = unpack(image, config, run);
    return await runGuest([join(host, 'launcher.sh'), '--node', process.execPath, join(host, 'run.mjs'),
      `--dir=${process.cwd()}::/work`, `--dir=${home}::${image.descriptor.launch.home.path}`, `--dir=${root}::/`,
      ...Object.entries(config.env).map(([key, value]) => `--env=${key}=${value}`),
      `--argv0=${argv0}`, '--', module, ...options], signal);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
}
