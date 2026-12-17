import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { planRelease, planVariants } from '../edge/plan.mjs';
import { serveMirror } from '../serve.mjs';
import { serveWorkerMirrors } from './worker-fixture.mjs';

const stage = process.env.JULIAW_TEST_STAGE;
if (!stage) throw Error('Set JULIAW_TEST_STAGE to a verified stage containing julia-repl/');
const plan = await planRelease({ stage, approved: 'distributions/release-candidates.json', base: 'http://127.0.0.1/' });
const cli = resolve('packages/juliaw/bin/juliaw.mjs');
const terminal = resolve('tools/tests/node-terminal.py');
const cwd = await mkdtemp(join(tmpdir(), 'juliaw-install-'));
const cache = join(cwd, 'cache with spaces');
const exec = promisify(execFile);
const options = { cwd, timeout: 180_000 };
const npx = ['npx', '--offline', 'juliaw'];
const scoped = ['npx', '--offline', '@julialang/juliaw'];

async function pipe(command, input, expected) {
  const started = performance.now();
  const result = exec(command[0], command.slice(1), options);
  result.child.stdin.end(input);
  const { stdout } = await result;
  assert.equal(stdout, expected);
  console.log(`${command[0] === process.execPath ? 'node' : command[0]} pipe in ${Math.round(performance.now() - started)} ms, stdout ${JSON.stringify(stdout)}`);
}

async function tty(action, command) {
  const { stdout } = await exec('python3', [terminal, action, ...command], options);
  console.log(action, stdout.trim());
}

async function gzipMirror(module) {
  const { variants, wire, decoded } = await planVariants(plan, cwd);
  assert.equal(variants.length, plan.objects.length);
  const mirror = await serveWorkerMirrors({ ...plan, variants }, cwd, module);
  const dir = join(cwd, 'gzip');
  const args = ['--mirror', mirror.url, '--dir', dir];
  const total = wire + plan.descriptors[0].size;
  const bytes = () => mirror.requests.reduce((sum, entry) => sum + entry.bytes, 0);
  try {
    await pipe([...npx, ...args], '1+1\n', '2\n');
    assert.deepEqual(mirror.requests.map(r => r.key), [plan.descriptors[0].key, ...variants.map(v => v.key)]);
    assert(mirror.requests.every(r => r.method === 'GET' && r.status === 200 && !r.encoding));
    assert.equal(bytes(), total);
    console.log(`Cold: ${mirror.requests.length} GETs, ${bytes()} wire bytes, ${decoded + plan.descriptors[0].size} decoded`);

    await rm(dir, { recursive: true });
    mirror.requests.length = 0;
    const offset = 1 << 20;
    const target = variants.find(v => v.size > offset);
    mirror.stallAfter.set(target.key, offset);
    const part = join(dir, 'objects', target.original.sha256 + '.gz.part');
    const started = performance.now();
    const run = exec(process.execPath, [join(cwd, 'node_modules/.bin/juliaw'), ...args], options);
    const killed = assert.rejects(run, { signal: 'SIGKILL' });
    try {
      const deadline = performance.now() + 30000;
      while ((await stat(part).catch(() => null))?.size !== offset) {
        assert(performance.now() < deadline, 'Timed out waiting for compressed prefix');
        await delay(20);
      }
    } finally { run.child.kill('SIGKILL'); }
    await killed;
    console.log(`Killed installed CLI in ${Math.round(performance.now() - started)} ms`);
    mirror.stallAfter.clear();
    const before = bytes();
    const next = mirror.requests.length;
    await pipe([...scoped, ...args], '1+1\n', '2\n');
    const resumed = mirror.requests[next];
    assert.equal(resumed.key, target.key);
    assert.equal(resumed.range, `bytes=${offset}-`);
    assert.equal(resumed.status, 206);
    assert.equal(resumed.bytes, target.size - offset);
    assert.equal(bytes(), total);
    console.log(`SIGKILL after ${before} bytes, ${resumed.range} returned 206, ${bytes() - before} bytes on restart`);
  } finally { await mirror.close(); }
  await pipe([...npx, ...args], '1+1\n', '2\n');
  console.log('Offline with Worker stopped');
  await rm(dir, { recursive: true });
}

try {
  const packed = await exec('npm', ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', cwd,
    '--workspace', '@julialang/juliaw']);
  const [build] = JSON.parse(packed.stdout);
  await writeFile(join(cwd, 'package.json'), '{"private":true}');
  await exec('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', './' + build.filename], options);
  assert.match((await exec('npx', ['--offline', '@julialang/juliaw', '--help'], options)).stdout, /Usage: juliaw/);
  const descriptor = resolve('distributions/julia-repl/distribution.json');
  const pin = await exec('npx', ['--offline', 'julia-distribution', 'pin', descriptor], options);
  assert.equal(JSON.parse(pin.stdout).sha256, plan.descriptors[0].sha256);
  console.log(`Installed ${build.filename}, checked both bins`);
  if (process.env.JULIAW_MINIFLARE) await gzipMirror(process.env.JULIAW_MINIFLARE);

  const mirror = await serveMirror(plan);
  const args = ['--mirror', mirror.url, '--dir', cache];
  const count = plan.objects.length + 1;
  try {
    await pipe([process.execPath, cli, '--distribution', 'julia-repl', ...args], '1+1\n', '2\n');
    assert.equal(mirror.requests.length, count);
    await pipe([...npx, ...args], '1+1\n', '2\n');
    assert.equal(mirror.requests.length, count);
    await tty('interrupt', [...scoped, '--mirror', mirror.url, '--dir', join(cwd, 'cold')]);
    assert.equal(mirror.requests.length, 2 * count);
  } finally { await mirror.close(); }
  await tty('exit', [...npx, ...args]);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'])
    await tty(signal, [process.execPath, join(cwd, 'node_modules/.bin/juliaw'), ...args]);
  const source = `@assert pwd() == "/work" && isfile("package.json")
    @assert ENV["JULIA_PKG_OFFLINE"] == "true"
    write(joinpath(homedir(), "saved"), "persisted")
    exit(17)`;
  await assert.rejects(exec('npx', ['--offline', 'juliaw', ...args, '--', '-e', source], options), { code: 17 });
  assert.equal(await readFile(join(cache, 'home', 'saved'), 'utf8'), 'persisted');
  await pipe([...scoped, ...args], 'println(read(joinpath(homedir(), "saved"), String))\n', 'persisted\n');
  console.log('Offline launch, /work, home persistence and exit status verified');
} finally { await rm(cwd, { recursive: true, force: true }); }
