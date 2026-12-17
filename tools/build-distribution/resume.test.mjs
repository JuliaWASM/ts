import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import pins from './pins.json' with { type: 'json' };

const driver = join(import.meta.dirname, 'build.mjs');
const revision = pins.repositories.julia.commit;
const sha = data => createHash('sha256').update(data).digest('hex');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'resume-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'example');
  const work = join(root, 'work');
  const put = (file, content, mode) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, { mode });
    return path;
  };
  cpSync(join(import.meta.dirname, 'example'), project, { recursive: true });
  const notices = put('notice', 'example');
  const git = 'GitVersionInfo("' + revision + '")';
  put('work/sources/julia/VERSION', '1.14.0-beta2');
  put('work/apps/share/julia/base/version_git.jl', git);
  const native = put('julia', '#!/bin/sh\necho ' + revision, 0o755);
  // Stand in for the producer so the driver sees a split image with a real environment.
  put('work/apps/bin/julia-wasm-image', `#!/bin/sh
set -eu
for arg do [ "$arg" != --check ] || exit 0; done
mkdir -p "$2/share"
cp -R "$(dirname "$0")/../share/julia" "$2/share/"
cp -R "$(dirname "$0")/../share/bin" "$2/"
mkdir -p "$2/share/julia/environments"
cp -R "$1" "$2/share/julia/environments/image"
`, 0o755);
  put('work/apps/share/bin/julia.wasm', 'code');
  put('work/apps/share/bin/julia.wasm.data.json', JSON.stringify({
    code: { size: 4, sha256: sha('code') }, chunks: []
  }));
  const options = ['--native', native, '--notices', notices];
  const run = (...args) => spawnSync(process.execPath, [driver, project, '--workdir', work, ...options, ...args],
    { encoding: 'utf8' });
  return { put, work, project, run, options };
}
function pass(result) { assert.equal(result.status, 0, result.stderr); }
function reject(result, pattern) {
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, pattern);
}

test('from pack rejects an unrelated split image before creating any input record', t => {
  const { run, project, work, put } = fixture(t);
  cpSync(join(work, 'apps/share'), join(work, 'image/share'), { recursive: true });
  cpSync(join(work, 'apps/share/bin'), join(work, 'image/bin'), { recursive: true });
  cpSync(project, join(work, 'image/share/julia/environments/image'), { recursive: true });
  put('example/Manifest.toml', '# another manifest');
  reject(run('--only', 'pack'), /image.*Manifest.toml/i);
  reject(run('--from', 'pack'), /image.*Manifest.toml/i);
  for (const path of ['inputs.json', 'project', 'packed']) assert.ok(!existsSync(join(work, path)));
});

test('resume verifies embedded TOMLs even with a matching workdir lock', t => {
  const { run, put } = fixture(t);
  pass(run('--only', 'image'));
  pass(run('--only', 'pack'));
  for (const file of ['Manifest.toml', 'Project.toml', 'LocalPreferences.toml']) {
    const path = 'work/image/share/julia/environments/image/' + file;
    put(path, '# changed');
    reject(run('--from', 'pack'), new RegExp('image.*' + file, 'i'));
    cpSync(join(import.meta.dirname, 'example', file), put(path, ''));
  }
  put('work/packed/source.json', '{}');
  reject(run('--only', 'build'), /pack.*(changed|mismatch)/i);
});

test('receipts pin patches, workload and precompile even after losing the lock', t => {
  const { run, put, options, work } = fixture(t);
  put('work/depot/packages/Example/file', 'before\n');
  const files = {
    'patches/1.patch': '--- a/packages/Example/file\n+++ b/packages/Example/file\n@@ -1 +1 @@\n-before\n+after\n',
    'workload.jl': '# workload', 'precompile.jl': '# hints'
  };
  for (const [file, text] of Object.entries(files)) put(file, text);
  put('work/apps/share/julia/wasi/wasm-image/project.jl', '');
  options.push('--patches', join(work, '../patches'), '--workload', join(work, '../workload.jl'),
    '--precompile', join(work, '../precompile.jl'));
  pass(run('--only', 'image'));
  pass(run('--only', 'pack'));
  for (const file of Object.keys(files)) {
    put(file, '# changed');
    reject(run('--only', 'pack'), /changed inputs|mismatch/i);
    put(file, files[file]);
  }
  rmSync(join(work, 'inputs.json'));
  put('workload.jl', '# changed');
  reject(run('--only', 'pack'), /missing|mismatch|changed/i);
  assert.ok(!existsSync(join(work, 'inputs.json')));
});

test('every resume point checks the current manifest and requires the image receipt', t => {
  const { run, put, work, project } = fixture(t);
  pass(run('--only', 'image'));
  pass(run('--only', 'pack'));
  put('example/Manifest.toml', '# another manifest');
  for (const step of ['image', 'pack', 'build', 'mirror', 'upload'])
    reject(run('--from', step, '--dry-run'), /image.*Manifest.toml/i);
  cpSync(join(import.meta.dirname, 'example/Manifest.toml'), join(project, 'Manifest.toml'));
  pass(run('--only', 'pack'));
  rmSync(join(work, 'image.receipt.json'));
  reject(run('--only', 'pack'), /missing image receipt/i);
});
