import { readFileSync, statfsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const GiB = 2 ** 30;
const format = bytes => (bytes / GiB).toFixed(2) + ' GiB';

// Additional free disk and available RAM in GiB, sized for the example.
const budgets = {
  clone: [1, 0.5], toolchain: [4, 1], native: [6, 8],
  packages: [0.5, 1], resolve: [0.5, 1], sdk: [3, 2], wasm: [28, 16],
  image: [10, 14], source: [2, 2], pack: [1, 2],
  build: [0.1, 1], mirror: [0.1, 1], verify: [0, 1], upload: [0, 1]
};

function read(path) {
  try { return readFileSync(path, 'utf8').trim(); }
  catch (error) {
    if (!['ENOENT', 'EACCES'].includes(error.code)) throw error;
  }
}

export function cgroupAvailable(group, available, get = read) {
  const root = '/sys/fs/cgroup';
  for (let dir = join(root, group); dir.startsWith(root); dir = dirname(dir)) {
    const limit = Number(get(join(dir, 'memory.max')));
    const used = Number(get(join(dir, 'memory.current')));
    if (!Number.isFinite(limit + used)) continue;
    // Inactive file cache from the previous build step can be reclaimed.
    const cache = /^inactive_file (\d+)$/m.exec(get(join(dir, 'memory.stat')))?.[1] ?? 0;
    available = Math.min(available, Math.max(0, limit - used + Number(cache)));
  }
  return available;
}

function availableMemory() {
  const host = /^MemAvailable:\s+(\d+) kB/m.exec(read('/proc/meminfo'))?.[1];
  const group = /^0::(\/.*)$/m.exec(read('/proc/self/cgroup'))?.[1];
  if (!host || !group) return process.availableMemory();
  const limit = process.constrainedMemory() || Infinity;
  return cgroupAvailable(group, Math.min(Number(host) * 1024, limit));
}

function freeDisk(path) {
  const { bsize, bavail } = statfsSync(path);
  return bsize * bavail;
}

export function checkResources(step, dir, { disk = freeDisk(dir), memory = availableMemory(),
  extraDisk = 0, location = '--workdir' } = {}) {
  const [storage, ram] = budgets[step];
  const needed = storage * GiB + extraDisk;
  const report = `${step} at ${dir}: disk ${format(needed)} required, ${format(disk)} available, ` +
    `RAM ${format(ram * GiB)} required, ${format(memory)} available`;
  const errors = [];
  if (disk < needed) errors.push(`Free ${format(needed - disk)} of disk space or use ${location} on another disk.`);
  if (memory < ram * GiB) errors.push('Free memory or raise the container or job memory limit.');
  if (errors.length) throw Error(report + '. ' + errors.join(' '));
  console.log(report);
}
