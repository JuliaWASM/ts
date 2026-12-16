import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { catalogue } from '../../packages/juliaw/browser/src/catalogue.mjs';

const base = 'http://127.0.0.1:9/';
const exec = promisify(execFile);

test('plan and both upload modes reject disabled releases and altered pins before reading staged files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'juliaw-approval-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'approved.json');
  const pin = catalogue['julia-repl'].pin;
  const cases = [
    ['pluto-welcome', catalogue['pluto-welcome'].pin, /not enabled/],
    ['pluto-plants', catalogue['pluto-plants'].pin, /not enabled/],
    ['julia-repl', { ...pin, url: undefined, version: '2027.1.1' }, /catalogue pin/],
    ['julia-repl', { ...pin, url: undefined, sha256: '0'.repeat(64) }, /catalogue pin/],
    ['julia-repl', { ...pin, size: pin.size + 1 }, /catalogue pin/],
  ];
  for (const [command, ...args] of [['plan'], ['upload', '--mode', 's3'], ['upload', '--mode', 'wrangler']]) {
    for (const [index, [name, candidate, error]] of cases.entries()) {
      await t.test([command, ...args, name, index + 1].join(' '), async () => {
        await writeFile(file, JSON.stringify({ [name]: candidate }));
        await assert.rejects(exec(process.execPath, ['tools/edge/index.mjs', command, ...args,
          '--stage', dir, '--approved', file, '--base', base, '--bucket', 'fixture-bucket']), { stderr: error });
      });
    }
  }
});
