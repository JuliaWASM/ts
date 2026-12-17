import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { planRelease } from '../edge/plan.mjs';
import { serveMirror } from '../serve.mjs';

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
