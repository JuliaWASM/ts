import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GiB = 2 ** 30;
const driver = join(import.meta.dirname, 'build.mjs');

test('native checks workdir space before starting make', t => {
  const work = mkdtempSync(join(tmpdir(), 'preflight-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const preload = `import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    fs.statfsSync = () => ({ bsize: 4096, bavail: 0 });
    syncBuiltinESMExports();`;
  const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload),
    driver, '--only', 'native', '--workdir', work], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /\+ make /);
  assert.match(result.stderr, /native.*disk.*required.*0\.00 GiB available.*--workdir/i);
});

test('insufficient effective RAM reports the step, requirement and a remedy', async () => {
  const { checkResources } = await import('./resources.mjs');
  assert.throws(() => checkResources('image', '/work', { disk: 40 * GiB, memory: 2 * GiB }),
    /image.*RAM.*required.*2\.00 GiB available.*(limit|memory)/i);
  assert.throws(() => checkResources('wasm', '/work', { disk: GiB, memory: 40 * GiB }),
    /wasm.*disk.*required.*1\.00 GiB available.*--workdir/i);
  assert.doesNotThrow(() => checkResources('pack', '/work', { disk: 2 * GiB, memory: 3 * GiB }));
});

test('memory accounts for the tightest ancestor, cache and host availability', async () => {
  const { cgroupAvailable } = await import('./resources.mjs');
  const files = {
    '/sys/fs/cgroup/parent/child/memory.max': 'max',
    '/sys/fs/cgroup/parent/memory.max': '1000',
    '/sys/fs/cgroup/parent/memory.current': '850',
    '/sys/fs/cgroup/parent/memory.stat': 'file 200\ninactive_file 100\n'
  };
  const read = path => files[path];
  assert.equal(cgroupAvailable('/parent/child', 500, read), 250);
  assert.equal(cgroupAvailable('/parent/child', 200, read), 200);
  files['/sys/fs/cgroup/parent/child/memory.max'] = '100';
  files['/sys/fs/cgroup/parent/child/memory.current'] = '120';
  assert.equal(cgroupAvailable('/parent/child', 500, read), 0);
});
