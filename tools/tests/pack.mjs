import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { kitFiles } from '../../packages/juliaw/browser/src/kit-files.mjs';

const exec = promisify(execFile);
const temp = await mkdtemp(join(tmpdir(), 'juliaw-pack-'));
try {
  const { stdout } = await exec('npm', ['pack', '--json', '--pack-destination', temp,
    '--workspace', '@julialang/juliaw', '--workspace', '@julialang/repl']);
  const builds = JSON.parse(stdout);
  assert.deepEqual(builds.map(({ name }) => name), ['@julialang/juliaw', '@julialang/repl']);
  const common = ['LICENSE.md', 'README.md', 'package.json'];
  const expected = [
    [...common, 'NOTICE.md', 'PROTOCOL.md', 'bin/julia-distribution.mjs',
      'bin/juliaw.mjs', 'node/cache.mjs', 'node/launch.mjs',
      ...['HOST.json', 'LICENSE.md', 'dylibs.mjs', 'image-data-node.mjs', 'image-data.mjs', 'instance.mjs', 'julia.mjs',
        'kernel.mjs', 'launcher.sh', 'node.mjs', 'run.mjs', 'seed-inputs.mjs', 'wasi.mjs'].map((file) => 'node/host/' + file),
      'browser/cdn-loader.js', 'browser/cdn-worker.mjs',
      ...kitFiles.map((file) => 'browser/' + file),
      ...['HOST.json', 'LICENSE.md', 'wasm-host.json'].map((file) => 'browser/host/' + file),
      ...['index.d.ts', 'descriptor.d.ts', 'osc.d.ts', 'script.d.ts', 'script.mjs'].map((file) => 'browser/src/' + file),
      'schema/distribution.schema.json', 'schema/distribution-source.schema.json'],
    [...common, 'src/index.mjs', 'src/index.d.ts'],
  ];
  for (const [i, info] of builds.entries()) {
    assert.equal(info.version, '0.2.4');
    assert.deepEqual(info.files.map(({ path }) => path).sort(), expected[i].sort());
    assert(info.files.every(({ size }) => size < 1_000_000));
    const { stdout: manifest } = await exec('tar', ['-Oxf', join(temp, info.filename), 'package/package.json']);
    const pkg = JSON.parse(manifest);
    const { stdout: readme } = await exec('tar', ['-Oxf', join(temp, info.filename), 'package/README.md']);
    for (const [, target] of readme.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      const url = new URL(target, 'https://package.invalid/archive/README.md');
      if (url.origin === 'https://package.invalid') {
        assert(info.files.some(({ path }) => url.pathname === '/archive/' + path),
          `${info.name} README links outside the archive: ${target}`);
      }
    }
    assert.equal(pkg.name, info.name);
    assert.equal(pkg.license, 'MIT');
    assert.deepEqual(pkg.publishConfig, { access: 'public' });
    assert.equal(pkg.private, undefined);
    assert.equal(pkg.scripts?.postinstall, undefined);
    if (i === 0) {
      assert.deepEqual(pkg.bin, { juliaw: 'bin/juliaw.mjs', 'julia-distribution': 'bin/julia-distribution.mjs' });
      const { stdout: entry } = await exec('tar', ['-Oxf', join(temp, info.filename), 'package/browser/juliaw.js']);
      const sri = 'sha256-' + createHash('sha256').update(entry).digest('base64');
      const url = `https://cdn.jsdelivr.net/npm/@julialang/juliaw@${pkg.version}/browser/juliaw.js`;
      for (const guide of ['docs/sites.md', 'docs/security.md']) {
        const tag = (await readFile(guide, 'utf8')).match(/<script [^>]*integrity="[^"]+"[^>]*>/)?.[0];
        assert(tag?.includes(`src="${url}"`) && tag.includes(`integrity="${sri}"`) &&
          tag.includes('crossorigin="anonymous"'), `Update the SRI tag in ${guide} to ${url} with ${sri}`);
      }
      console.log('Verified both documented SRI tags against the archive:', sri);
    }
    if (i === 1) assert.equal(pkg.peerDependencies['@julialang/juliaw'], builds[0].version);
    console.log(`${info.name} ${info.version}: ${info.files.length} files, ${(await readFile(join(temp, info.filename))).length} archive bytes`);
  }
  await exec('python3', ['tools/privacy-check.py', '--archives-only', ...builds.map((build) => join(temp, build.filename))])
    .then(({ stdout }) => process.stdout.write(stdout));
} finally { await rm(temp, { recursive: true, force: true }); }
