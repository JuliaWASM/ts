import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isatty } from 'node:tty';
import { checkPackaging, launchConfig } from '../browser/src/descriptor.mjs';
import { imageManifest } from '../browser/host/image-data.mjs';

const host = fileURLToPath(new URL('./host/', import.meta.url));

function unpack({ descriptor, files }, config, run) {
  const root = join(run, 'root');
  const p = checkPackaging(descriptor, JSON.parse(readFileSync(files.get(descriptor.image.packaging), 'utf8')));
  const manifest = imageManifest(readFileSync(files.get(p.manifest), 'utf8'), p.manifest);
  const module = join(run, p.module);
  mkdirSync(dirname(module), { recursive: true });
  const slice = ({ file, offset, length }) => readFileSync(files.get(file)).subarray(offset, offset + length);
  for (const piece of p.code.pieces) appendFileSync(module, slice(piece));
  copyFileSync(files.get(p.manifest), module + '.data.json');
  for (const { name } of manifest.chunks) writeFileSync(join(dirname(module), name), slice(p.chunks[name]));

  for (const dir of [...config.dirs, '/work']) mkdirSync(join(root, dir), { recursive: true });
  function write(path, data) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  const parts = p.fs.parts.map(slice);
  for (const [path, part, offset, length] of p.fs.files) write(path, parts[part].subarray(offset, offset + length));
  for (const file of config.files) write(file.path, file.dist ? readFileSync(files.get(file.dist)) : file.text);
  return { module, root };
}

export async function launch(image, { dir, args, server }) {
  const network = server ? { mode: 'packages', proxyURL: server } : { mode: 'offline' };
  if (!isatty(1)) args = ['--color=no', ...args];
  const config = launchConfig(image.descriptor, { args, network });
  const [argv0, ...options] = config.args;
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const run = mkdtempSync(join(dir, 'run-'));
  try {
    const { module, root } = unpack(image, config, run);
    // A separate foreground job keeps Ctrl-C out of the npm process group.
    const job = isatty(0) ? ['-mc', '/bin/sh "$@"; exit $?', 'juliaw'] : [];
    const child = spawn('/bin/sh', [...job, join(host, 'launcher.sh'), '--node', process.execPath, join(host, 'run.mjs'),
      `--dir=${process.cwd()}::/work`, `--dir=${home}::${image.descriptor.launch.home.path}`, `--dir=${root}::/`,
      ...Object.entries(config.env).map(([key, value]) => `--env=${key}=${value}`),
      `--argv0=${argv0}`, '--', module, ...options], { stdio: 'inherit' });
    // The terminal sends SIGINT to the entire foreground process group.
    const interrupt = () => { if (!isatty(0)) child.kill('SIGINT'); };
    const terminate = () => child.kill('SIGTERM');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    process.on('SIGHUP', terminate);
    try {
      const [code, signal] = await once(child, 'exit');
      return code ?? 128 + constants.signals[signal];
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      process.off('SIGHUP', terminate);
    }
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
}
