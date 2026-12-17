#!/usr/bin/env node
import { packageImage, writeMirror } from './package.mjs';
import { descriptorKey, objectKey, validName, validVersion } from '../../packages/juliaw/browser/src/edge-layout.mjs';
import { execFileSync } from 'node:child_process';
import { checkResources } from './resources.mjs';
import { sha256, checkEnvironment, receipt } from './receipts.mjs';
import { mkdtempSync, rmSync, symlinkSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import pins from './pins.json' with { type: 'json' };
import host from '../../packages/juliaw/browser/host/HOST.json' with { type: 'json' };

const steps = { clone, toolchain, native, packages, sdk, wasm, image, pack, build, mirror, upload };
const strings = 'workdir mirrors from only native apps runtime depot precompile workload patches notices name version approved base'.split(' ');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
  ...Object.fromEntries(strings.map(k => [k, { type: 'string' }])),
  help: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }
} });
if (opt.help) {
  console.log(`node build.mjs PROJECT --workdir DIR [--from STEP | --only STEP]
Steps: ${Object.keys(steps).join(' → ')}
Optional: --only resolve writes a new Manifest.toml beside Project.toml
Reuse: --mirrors DIR --native FILE --apps DIR --runtime DIR --depot DIR
Image: --workload FILE --precompile FILE --patches DIR --notices FILE
Output: --name NAME --version VERSION
Upload: --approved FILE --base URL [--dry-run | --apply]`);
  process.exit();
}

function check(ok, message) { if (!ok) throw Error(message); }
const hash = file => sha256(readFileSync(file));
const read = path => readFileSync(path, 'utf8');
const mkdir = path => mkdirSync(path, { recursive: true });
function run(cmd, args, options = {}) {
  console.log('+', cmd, ...args);
  execFileSync(cmd, args, { stdio: 'inherit', ...options });
}
const output = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const root = resolve(import.meta.dirname, '../..');
const work = resolve(opt.workdir ?? '.distribution-build');
const sources = join(work, 'sources');
const repo = name => join(sources, name);
const src = repo('julia');
const tools = join(work, 'toolchain', 'tools');
const nativeDir = join(work, 'native');
const julia = resolve(opt.native ?? join(nativeDir, 'usr/bin/julia'));
const apps = resolve(opt.apps ?? join(work, 'apps'));
const project = resolve(positionals[0] ?? '.');
const depot = resolve(opt.depot ?? join(work, 'depot'));
const split = join(work, 'image');
const packed = join(work, 'packed');
const cli = join(root, 'packages/juliaw/bin/julia-distribution.mjs');
const name = opt.name ?? 'my-julia';
const version = opt.version ?? '1.0.0';
const stage = join(work, 'stage');
const dist = join(stage, name);
const node = process.execPath;
const { repositories } = pins;
const revision = repositories.julia.commit;

function clone() {
  check(host.commit === repositories['julia-wasi-host'].commit && host.juliaContract.commit === revision,
    'The kit host and build pins differ');
  mkdir(sources);
  let checked = false;
  for (const [name, pin] of Object.entries(repositories)) {
    const dir = repo(name);
    const bare = !['julia', 'julia-wasi-host'].includes(name);
    const url = opt.mirrors ? pathToFileURL(resolve(opt.mirrors, name)).href : pin.url;
    if (!existsSync(join(dir, bare ? 'HEAD' : '.git/HEAD')))
      run('git', ['init', '-q', ...(bare ? ['--bare'] : []), dir]);
    const git = (...args) => run('git', ['-C', dir, ...args]);
    const hasSource = output('git', '-C', dir, 'branch', '--list', 'source');
    const rev = ref => output('git', '-C', dir, 'rev-parse', ref);
    if (hasSource) check(rev('refs/heads/source') === pin.commit, 'Wrong revision in ' + dir);
    // Julia derives its prerelease build number from the last change to VERSION.
    if (!hasSource || (pin.depth && Number(output('git', '-C', dir, 'rev-list', '--count', 'source')) < pin.depth)) {
      if (!checked) checkResources('clone', work);
      checked = true;
      git('fetch', '--depth=' + (pin.depth ?? 1), '--no-tags', url, pin.commit + ':refs/heads/source');
    }
    check(rev('refs/heads/source') === pin.commit, 'Wrong revision in ' + dir);
    if (pin.versionCommit) {
      const count = output('git', '-C', dir, 'rev-list', '--count', pin.versionCommit + '..source');
      check(Number(count) === pin.buildNumber, 'Wrong Julia build number ' + count + ' in ' + dir);
    }
    if (!bare) {
      if (!existsSync(join(dir, '.git/index'))) git('checkout', '-q', '--detach', pin.commit);
      check(rev('HEAD') === pin.commit, 'Wrong checkout in ' + dir);
      git('diff', '--quiet', 'HEAD', '--');
    }
    if (pin.source) {
      const file = read(join(sources, pin.source));
      check(file.includes(pin.key + '_WASI_SHA1 := ' + pin.commit) && file.includes(pin.url),
        'Pin disagrees with ' + pin.source);
    }
    console.log('verified', name, pin.commit);
  }
}

const make = (dir, ...args) => run('make', ['-j4', '-C', dir, 'PYTHON=python3', ...args]);
function configure(dir, config) {
  if (!existsSync(join(dir, 'Makefile'))) make(src, 'O=' + dir, 'configure');
  if (config) writeOnce(join(dir, 'Make.user'), config);
}
function writeOnce(path, text) {
  if (!existsSync(path)) writeFileSync(path, text);
  check(read(path) === text, 'Changed inputs in ' + path + '. Use a fresh workdir.');
}

function toolchain() {
  const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch];
  check(arch && process.platform === 'linux', 'Use GNU/Linux on aarch64 or x86_64');
  const cache = join(work, 'downloads');
  mkdir(cache);
  if (!existsSync(join(work, 'toolchain'))) {
    checkResources('toolchain', work);
    publish(join(work, 'toolchain'), dest => {
      for (const pin of pins.hostTools.filter(p => p.arch === arch)) {
        const archive = join(cache, pin.url.split('/').pop());
        if (!existsSync(archive)) {
          run('curl', ['-fL', '--retry', '3', '-o', archive + '.part', pin.url]);
          renameSync(archive + '.part', archive);
        }
        check(output('sha512sum', archive).split(' ')[0] === pin.sha512, 'Bad SHA-512. Remove ' + archive);
        run('tar', ['-xzf', archive, '-C', dest, '--exclude=lib/clang/*/lib/wasm*']);
      }
    });
  }
  for (const cmd of ['clang', 'llvm-tblgen', 'wasm-ld'])
    check(output(join(tools, cmd), '--version').includes('23.1.4'), 'Expected 23.1.4 ' + cmd);
  run('unshare', ['--user', '--map-current-user', '--net', 'true']);
}

function native() {
  if (!opt.native) {
    checkResources('native', work);
    configure(nativeDir);
    make(nativeDir);
    make(nativeDir, 'julia-image');
  }
  verifyNative();
}
function verifyNative() {
  const commit = output(julia, '--startup-file=no', '-e', 'print(Base.GIT_VERSION_INFO.commit)');
  console.log('native Julia', commit);
  check(commit === revision, `Expected native Julia ${revision}, got ${commit}. ` +
    'Run --only native without --native and resolve the project with that build.');
}
function verifyPrefix(prefix) {
  const info = read(join(prefix, 'share/julia/base/version_git.jl'));
  check(/GitVersionInfo\(\s*"([0-9a-f]{40})"/.exec(info)?.[1] === revision, 'Expected installed Julia ' + revision + ' in ' + prefix);
}
const jit = join(work, 'jit');
const lean = join(work, 'lean');
const producer = join(jit, 'wasm-bootstrap/wasm64/release/producer');

function sdk() {
  checkResources('sdk', work);
  const overrides = Object.entries(repositories).filter(([,p]) => p.key).map(([name,p]) => {
    const key = ['HOST','NOTICES'].includes(p.key) ? 'WASI_' + p.key : p.key + '_WASI';
    return `override ${key}_GIT_URL := ${pathToFileURL(repo(name)).href}`;
  }).join('\n');
  const common = `XC_HOST := wasm64-wasip1
WASI_TOOLCHAIN_BINDIR := ${tools}
LLVM_HOST_TABLEGEN := ${tools}/llvm-tblgen
WASI_NODE := ${node}
WASI_PYTHON := python3
WASI_JULIA_IMAGE := ${resolve(julia, '../julia-image')}
WASI_JULIA_SOURCE_URL := ${repositories.julia.url}
USE_BINARYBUILDER := 0
USE_SYSTEM_WASI_SDK := 0
${overrides}
`;
  configure(jit, common + 'WASM_RUNTIME_CODEGEN := 1\n');
  mkdir(producer);
  writeOnce(join(producer, 'Make.wasi-image-producer.user'),
    `WASI_LLVM_PREFIX := ${jit}/usr\noverride WASI_STACK_SIZE := 33554432\noverride WASI_MAX_MEMORY := 0\n${overrides}\n`);
  configure(lean, common + `JULIACODEGEN := none\nWASI_IMAGE_PRODUCER := ${producer}\n`);
  make(join(jit, 'deps'), 'install-wasi-sdk');
  make(join(jit, 'deps'), 'extract-wasi-jll-recipes', 'check-wasi-host');
  make(join(jit, 'stdlib'), 'install-wasi-stdlibs');
}

function wasm() {
  if (opt.runtime || opt.apps) {
    console.log('Reusing', resolve(opt.runtime ?? apps));
    return verifyPrefix(resolve(opt.runtime ?? apps));
  }
  check(existsSync(resolve(julia, '../julia-image')), 'Need the matching native julia-image next to julia');
  checkResources('wasm', work);
  make(join(jit, 'deps'), 'install-llvm');
  make(jit, 'julia-src-release');
  make(jit);
  const prefix = join(work, 'runtime');
  make(jit, 'install', 'prefix=' + prefix);
  make(repo('julia-wasi-host'), 'distribution', 'JULIA_SOURCE=' + src, 'prefix=' + prefix,
    'WASI_NOTICES_GIT_URL=' + pathToFileURL(repo('julia-wasi-notices')).href);
  make(lean, 'install-wasm-app-tools', 'prefix=' + apps, 'WASI_IMAGE_COMPILER_BUILD=' + jit);
  verifyPrefix(apps);
}

function publish(path, create) {
  check(!existsSync(path), 'Output exists: ' + path);
  const tmp = mkdtempSync(path + '.partial-');
  try {
    create(tmp);
    renameSync(tmp, path);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
const input = join(work, 'project');
function runPkg(dir, ...args) {
  verifyNative();
  mkdir(depot);
  const step = opt.only === 'resolve' ? 'resolve' : 'packages';
  checkResources(step, work);
  if (opt.depot) checkResources(step, depot, { location: '--depot' });
  run(julia, ['--startup-file=no', '--project=' + dir, ...args],
    { env: { ...process.env, JULIA_DEPOT_PATH: depot + ':', JULIA_LOAD_PATH: '@:@stdlib', JULIA_PKG_PRECOMPILE_AUTO: '0' } });
}

function resolveProject() {
  check(positionals.length === 1 && existsSync(join(project, 'Project.toml')), 'Expected a directory containing Project.toml');
  check(!readdirSync(project).some(f => /^(Julia)?Manifest(-v.*)?\.toml$|^JuliaProject\.toml$/.test(f)),
    'Resolve needs a fresh directory with Project.toml and no lockfile. Keep the original Manifest.toml for comparison.');
  runPkg(project, '-e', `using Pkg
    Pkg.Registry.download_default_registries(stderr)
    Pkg.resolve(; skip_writing_project=true)`);
}

function packages() {
  const tmp = mkdtempSync(join(work, 'instantiate-'));
  try {
    copyProject(tmp);
    runPkg(tmp, join(import.meta.dirname, 'instantiate.jl'));
    for (const file of projectFiles)
      check(hash(join(tmp, file)) === hash(join(project, file)), 'Instantiation changed ' + file + '. Resolve the project first.');
    stageInputs();
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

function image() {
  verifyNative();
  const base = resolve(opt.runtime ?? apps);
  verifyPrefix(base);
  if (existsSync(split)) return verifyPrefix(split);
  const copySize = path => Number(output('du', '-sb', path).split('\t')[0]);
  const extraDisk = (patches.length ? copySize(join(depot, 'packages')) : 0) +
    (opt.workload ? copySize(apps) : 0);
  checkResources(opt.runtime ? 'source' : 'image', work, { extraDisk });
  const tmp = mkdtempSync(join(work, 'prepare-'));
  try {
    let source = depot;
    if (patches.length) {
      source = join(tmp, 'patched');
      cpSync(join(depot, 'packages'), join(source, 'packages'), { recursive: true });
      for (const patch of patches) run('git', ['apply', '--no-index', patch], {
        cwd: source, env: { ...process.env, GIT_CEILING_DIRECTORIES: tmp }
      });
      console.warn('Adapted sources. Review every tree and artifact diagnostic before redistribution.');
    }
    const lookup = source === depot ? depot : source + ':' + depot;
    if (opt.runtime) {
      const data = join(tmp, 'data');
      mkdir(data);
      cpSync(join(src, 'VERSION'), join(data, 'VERSION'));
      symlinkSync(join(base, 'share/julia/stdlib'), join(data, 'stdlib'));
      publish(split, out => {
        const share = join(out, 'share/julia');
        run('unshare', ['--user', '--map-current-user', '--net', julia, '--startup-file=no', '--project=@stdlib',
          join(src, 'contrib/wasm-image/prepare-project.jl'), input, data, share, lookup, 'wasm64',
          patches.length ? 'yes' : 'no'], { env: { ...process.env, JULIA_DEPOT_PATH: depot + ':' } });
        for (const part of ['base','stdlib','Compiler','JuliaLowering','JuliaSyntax','cert.pem','terminfo'])
          cpSync(join(base, 'share/julia', part), join(share, part), { recursive: true });
        mkdir(join(out, 'bin'));
        const wasm = join(base, 'bin/julia.wasm');
        if (existsSync(wasm + '.data.json')) {
          for (const f of readdirSync(join(base, 'bin')).filter(f => f.startsWith('julia.wasm')))
            cpSync(join(base, 'bin', f), join(out, 'bin', f));
        } else run('python3', [join(src, 'contrib/wasm-split-data.py'), wasm, join(out, 'bin/julia.wasm'), '--chunk-size', '24000000']);
      });
    } else {
      const args = [input, split, '--compiler=yes', '--browser'];
      if (opt.precompile) args.push('--precompile', resolve(opt.precompile));
      if (patches.length) args.push('--allow-adapted');
      let prefix = apps;
      if (opt.workload) {
        prefix = join(tmp, 'apps');
        cpSync(apps, prefix, { recursive: true, verbatimSymlinks: true });
        const program = join(prefix, 'share/julia/wasi/wasm-image/project.jl');
        cpSync(opt.workload, join(program, '../workload.jl'));
        writeFileSync(program, read(program) + '\nBase.include(Main, joinpath(@__DIR__, "workload.jl"))\n');
      }
      const env = { ...process.env, JULIA: julia, JULIA_DEPOT_PATH: lookup, NODE: node, TMPDIR: work };
      run(join(prefix, 'bin/julia-wasm-image'), [...args, '--check'], { env });
      run(join(prefix, 'bin/julia-wasm-image'), args, { env });
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  verifyPrefix(split);
}

function pack() {
  verifyPrefix(split);
  if (existsSync(packed)) return;
  checkResources('pack', work);
  publish(packed, out => {
    packageImage(split, out);
    const notice = 'THIRD-PARTY-NOTICES.html';
    const notices = opt.notices ?? join(opt.runtime ?? join(work, 'runtime'), 'share/julia', notice);
    if (!opt.notices) console.warn('Runtime notices only. Review package licences and supply --notices before publishing.');
    cpSync(notices, join(out, notice));
    const recipe = JSON.parse(read(join(root, 'distributions/julia-repl/source.json')));
    const path = '/depot/environments/image';
    const launch = recipe.launch;
    launch.env.JULIA_PROJECT = path;
    launch.env.JULIA_LOAD_PATH = '@:@stdlib';
    const source = { schema: recipe.schema, name, version, julia: { version: read(join(src, 'VERSION')).trim() },
      requires: recipe.requires, image: recipe.image, launch, environments: [{ path, role: 'project' }],
      notices: [notice], protocols: recipe.protocols };
    writeFileSync(join(out, 'source.json'), JSON.stringify(source, null, 2) + '\n');
  });
}
function build() {
  checkResources(existsSync(dist) ? 'verify' : 'build', work);
  mkdir(stage);
  if (!existsSync(dist)) publish(dist, out => run(node, [cli, 'build', join(packed, 'source.json'),
    '--image', packed, '--out', out, '--link']));
  run(node, [cli, 'verify', dist]);
}
function mirror() {
  const site = join(work, 'site');
  checkResources(existsSync(site) ? 'verify' : 'mirror', work);
  run(node, [cli, 'verify', dist]);
  if (!existsSync(site)) publish(site, out => writeMirror(dist, join(root, 'packages/juliaw/browser'), out));
  console.log('Serve', site, 'and open /app/');
}
function upload() {
  checkResources('upload', work);
  if (!opt.approved && !opt.apply && opt['dry-run']) {
    run(node, [cli, 'verify', dist]);
    const d = JSON.parse(read(join(dist, 'distribution.json')));
    for (const f of d.files) console.log(f.size, objectKey(f).key);
    console.log(descriptorKey({ name: d.name, version: d.version, sha256: hash(join(dist, 'distribution.json')) }));
    return;
  }
  check(opt.approved && opt.base, 'Edge upload needs --approved FILE --base URL and a matching public catalogue pin');
  run(node, [join(root, 'tools/edge/index.mjs'), 'upload', '--mode', 'wrangler', opt.apply ? '--apply' : '--dry-run',
    '--stage', stage, '--approved', resolve(opt.approved), '--base', opt.base]);
}

const patches = opt.patches ? readdirSync(opt.patches).filter(f => f.endsWith('.patch')).sort()
  .map(f => resolve(opt.patches, f)) : [];
const projectFiles = ['Project.toml', 'Manifest.toml'];
if (existsSync(join(project, 'LocalPreferences.toml'))) projectFiles.push('LocalPreferences.toml');
function copyProject(dest) {
  for (const file of projectFiles) writeOnce(join(dest, file), read(join(project, file)));
}
const lock = join(work, 'inputs.json');
const outputs = { image: split, pack: packed, build: dist, mirror: join(work, 'site') };
const embedded = join(split, 'share/julia/environments/image');

function currentInputs() {
  const files = Object.fromEntries(projectFiles.map(f => [f, hash(join(project, f))]));
  return JSON.stringify({ revision, name, version, files, patches: patches.map(hash),
    precompile: opt.precompile && hash(opt.precompile), workload: opt.workload && hash(opt.workload),
    notices: opt.notices && hash(opt.notices), base: resolve(opt.runtime ?? apps),
    mode: opt.runtime ? 'source' : 'bake' }, null, 2);
}

function stageInputs() {
  const data = currentInputs();
  mkdir(input);
  copyProject(input);
  checkEnvironment(input, JSON.parse(data).files);
  writeOnce(lock, data);
}

function checkResume(selected) {
  const uploadOnly = selected[0] === 'upload' && !positionals.length;
  if (uploadOnly) {
    check(!opt.patches && !opt.precompile && !opt.workload && !opt.runtime && !opt.apps && !opt.notices,
      'Supply the project directory when repeating image options for upload.');
  } else {
    check(positionals.length === 1, 'Expected one project directory containing Project.toml and Manifest.toml');
  }
  const current = uploadOnly ? null : currentInputs();
  if (current && existsSync(split)) checkEnvironment(embedded, JSON.parse(current).files);
  let missing;
  for (const [step, dir] of Object.entries(outputs)) {
    if (!existsSync(dir)) {
      check(!existsSync(join(work, step + '.receipt.json')), 'Missing output ' + dir + '. Use a fresh --workdir.');
      missing ??= step;
    } else {
      check(!missing, 'Missing ' + missing + ' before ' + step + '. Use a fresh --workdir.');
    }
  }
  if (missing === 'image' && !existsSync(lock)) {
    if (selected.includes('packages')) return;
    if (selected.includes('image')) return stageInputs();
  }
  check(existsSync(lock), 'Missing inputs.json for retained outputs. Rebuild in a fresh --workdir.');
  const data = read(lock);
  const saved = JSON.parse(data);
  check(saved.files && saved.revision === revision && saved.name === name && saved.version === version &&
    (uploadOnly || current === data), 'Changed inputs or obsolete inputs.json. Repeat the original options or use a fresh --workdir.');
  checkEnvironment(input, saved.files);
  if (uploadOnly) checkEnvironment(embedded, saved.files);
  for (const [step, dir] of Object.entries(outputs)) {
    if (step === missing) break;
    receipt(work, step, dir, data, false);
  }
  if (missing && !selected.includes('packages') && !(missing === 'mirror' && selected.includes('upload'))) {
    const order = Object.keys(steps);
    check(order.indexOf(selected[0]) <= order.indexOf(missing), 'Run --from ' + missing + ' first.');
  }
}
function main() {
  check(process.versions.node.split('.')[0] >= 24, 'Use Node 24 or newer');
  check(validName(name) && validVersion(version), 'Invalid release name or version');
  check(/^[A-Za-z0-9_./+-]+$/.test(work), 'Choose a simple absolute workdir without spaces');
  check(!opt.only || !opt.from, 'Choose --only or --from');
  check(!opt.apply || !opt['dry-run'], 'Choose --apply or --dry-run');
  check(!opt.runtime || (!opt.workload && !opt.precompile && !opt.apps), 'A runtime loads source packages. Use --apps for precompile hints.');
  check(!opt.patches || patches.length, 'Expected *.patch in the patches directory');
  process.env.TMPDIR = work;
  if (opt.only === 'resolve') {
    mkdir(work);
    return resolveProject();
  }
  const first = opt.only ?? opt.from ?? 'clone';
  check(Object.hasOwn(steps, first), 'Unknown step: ' + first);
  const names = Object.keys(steps);
  const selected = opt.only ? [first] : names.slice(names.indexOf(first));
  mkdir(work);
  if (selected.some(k => k === 'packages' || k === 'upload' || outputs[k])) checkResume(selected);
  if (!opt.only && first !== 'upload' && !opt.approved && !opt.apply && !opt['dry-run']) selected.pop();
  for (const step of selected) {
    if (['toolchain', 'sdk'].includes(step) && !opt.only && (opt.runtime || opt.apps)) {
      console.log('Reusing installed prefix, skipping', step);
      continue;
    }
    const start = performance.now();
    console.log('==>', step);
    const dest = outputs[step];
    const creating = dest && !existsSync(dest);
    steps[step]();
    if (creating) {
      const data = read(lock);
      check(currentInputs() === data, 'Changed inputs during ' + step + '. Rebuild in a fresh --workdir.');
      if (step === 'image') checkEnvironment(embedded, JSON.parse(data).files);
      receipt(work, step, dest, data, true);
    }
    console.log(step, ((performance.now() - start) / 1000).toFixed(2), 'seconds');
  }
}
try { main(); }
catch (error) { console.error('build-distribution:', error.message); process.exitCode = 1; }
