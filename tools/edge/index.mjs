#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseArgs, promisify } from 'node:util';
import { readBounded } from '../../packages/juliaw/browser/src/assets.mjs';
import { edgeBase } from '../../packages/juliaw/browser/src/edge-layout.mjs';
import { checkFile, planRelease, planVariants } from './plan.mjs';

const exec = promisify(execFile);
const origin = 'https://reader.example';
const usage = `node tools/edge/index.mjs <plan|upload|verify> --stage DIR --approved FILE --base URL [--bucket NAME] [--catalogue FILE]
Use --variants-only to plan, upload (Wrangler) or verify gzip copies of published objects.
Upload defaults to --mode wrangler and dry run. Use --apply to write, or --dry-run to print explicitly.
S3 uses --mode s3 --endpoint URL --profile NAME. Wrangler accepts an optional --jurisdiction NAME.
Upload --promote --apply also takes --previous-dir DIR. Verify --promote includes the channel.`;
const rowGroups = (plan) => ['objects', 'descriptors', 'channels'].map((group) => [group, plan[group]]);
function cacheMatches(expected, value) {
  const tokens = (header) => header.toLowerCase().split(',').map((token) => token.trim().replace(/\s*=\s*/g, '=')).sort();
  const actual = tokens(value ?? '');
  const required = tokens(expected);
  return actual.length === required.length && actual.every((token, index) => token === required[index]);
}

function metadataMatches(row, headers) {
  return headers.get('Content-Type')?.split(';')[0].trim() === row.type &&
    headers.get('Content-Length') === String(row.size) &&
    (row.original ? headers.get('Content-Encoding') === 'gzip' && variesByEncoding(headers) : !headers.has('Content-Encoding')) &&
    headers.get('Access-Control-Allow-Origin') === '*' && headers.has('ETag') &&
    cacheMatches(row.cache, headers.get('Cache-Control'));
}

function variesByEncoding(headers) {
  return headers.get('Vary')?.toLowerCase().split(',').some((token) => token.trim() === 'accept-encoding');
}

function readPublic(base, key, method = 'GET', encoding = 'identity') {
  return fetch(new URL(key, base), { method, headers: { Origin: origin, 'Accept-Encoding': encoding },
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(120000) });
}

async function verifyRow(base, row, expectedETag) {
  const decoded = row.original ?? row;
  const response = await readPublic(base, decoded.key, 'GET', row.original ? 'gzip' : 'identity');
  if (response.status !== 200 || !metadataMatches(row, response.headers) ||
      expectedETag && response.headers.get('ETag') !== expectedETag) {
    await response.body?.cancel();
    throw Error(`Unexpected HTTP status or metadata for ${row.key}: ${response.status}`);
  }
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > decoded.size) throw Error(`Response exceeded the approved size for ${row.key}`);
    hash.update(chunk);
  }
  if (size !== decoded.size || hash.digest('hex') !== decoded.sha256) throw Error(`Public bytes differ for ${row.key}`);
}

async function verifyRange(base, row) {
  if (!row) return;
  const url = new URL(row.key, base);
  const headers = { Origin: origin, 'Accept-Encoding': 'identity' };
  const options = { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(120000) };
  const head = await fetch(url, { ...options, method: 'HEAD', headers });
  if (head.status !== 200 || !metadataMatches(row, head.headers)) throw Error('Unexpected public HEAD response.');
  const prefix = await fetch(url, { ...options, headers: { ...headers, Range: 'bytes=0-3' } });
  if (prefix.status !== 206 || prefix.headers.get('Content-Range') !== `bytes 0-3/${row.size}` ||
      prefix.headers.get('Content-Length') !== '4') {
    await prefix.body?.cancel();
    throw Error('Unexpected public partial response.');
  }
  if (Buffer.from(await prefix.arrayBuffer()).toString('hex') !== '0061736d') throw Error('The public carrier has the wrong magic bytes.');
  const beyond = await fetch(url, { ...options, headers: { ...headers, Range: `bytes=${row.size}-` } });
  await beyond.body?.cancel();
  if (beyond.status !== 416 || beyond.headers.get('Content-Range') !== 'bytes */' + row.size) {
    throw Error('Unexpected public unsatisfiable range response.');
  }
}

async function verify(plan, promote) {
  const groups = promote ? rowGroups(plan) : rowGroups(plan).slice(0, 2);
  for (const [name, rows] of groups) {
    for (const row of rows) await verifyRow(plan.base, row);
    console.log(`Verified ${name}: ${rows.length}`);
  }
  await verifyRange(plan.base, plan.objects.find((row) => row.type === 'application/wasm'));
}

function s3Client(endpoint, profile, bucket) {
  const url = new URL(edgeBase(endpoint));
  if (url.pathname !== '/') throw Error('The S3 endpoint must be an origin.');
  return async (op, row, args = []) => {
    try {
      const result = await exec('aws', ['--no-cli-pager', '--output', 'json', '--profile', profile, '--region', 'auto',
        '--endpoint-url', url.origin, 's3api', op, '--bucket', bucket, '--key', row.key, ...args], {
        env: { ...process.env, AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required', AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required' },
      });
      return JSON.parse(result.stdout || '{}');
    } catch (error) {
      const status = /An error occurred \(([A-Za-z0-9]+)\)/.exec(error.stderr ?? '')?.[1];
      if (op === 'head-object' && ['404', 'NotFound', 'NoSuchKey'].includes(status)) return null;
      throw Error(`S3 ${op} failed for ${row.key} (${status ?? error.code ?? 'unknown error'})`);
    }
  };
}

async function put(s3, row, scratch, previousDir) {
  const prior = await s3('head-object', row);
  let file = row.file;
  let condition = ['--if-none-match', '*'];
  if (prior && !prior.ETag) throw Error(`S3 response is missing an ETag for ${row.key}`);
  if (row.body) {
    file = join(scratch, 'pointer.json');
    await writeFile(file, row.body);
    if (prior) {
      const label = row.key.split('/')[2];
      if (prior.ContentLength > 4096) throw Error(`Previous channel is larger than expected: ${row.key}`);
      const snapshot = join(previousDir, label + '.json');
      await writeFile(snapshot, '', { flag: 'wx' });
      await s3('get-object', row, ['--if-match', prior.ETag, snapshot]);
      condition = ['--if-match', prior.ETag];
    }
  } else if (prior) {
    if (prior.ContentLength !== row.size || prior.ContentType !== row.type || prior.CacheControl !== row.cache ||
        prior.ContentEncoding !== undefined) throw Error(`Existing immutable object metadata differs: ${row.key}`);
    const existing = join(scratch, 'existing');
    await s3('get-object', row, ['--if-match', prior.ETag, existing]);
    await checkFile(existing, row);
    await rm(existing);
    return;
  }
  await s3('put-object', row, ['--body', file, '--content-type', row.type, '--cache-control', row.cache,
    '--metadata', 'sha256=' + row.sha256, ...condition]);
}

function wranglerArgs(plan, row, file, jurisdiction) {
  const args = ['r2', 'object', 'put', plan.bucket + '/' + row.key, '--file', file,
    '--content-type', row.type, '--cache-control', row.cache, '--remote'];
  if (jurisdiction) args.push('--jurisdiction', jurisdiction);
  return args;
}

async function putWithWrangler(plan, row, scratch, values) {
  let file = row.file;
  if (row.body) {
    const previous = await readPublic(plan.base, row.key);
    if (previous.status === 200) {
      const file = join(values['previous-dir'], row.key.split('/')[2] + '.json');
      await writeFile(file, await readBounded(previous, { max: 4096 }), { flag: 'wx' });
    } else {
      await previous.body?.cancel();
      if (previous.status !== 404) throw Error(`Could not snapshot the previous channel: ${row.key} (${previous.status})`);
    }
    file = join(scratch, 'pointer.json');
    await writeFile(file, row.body);
  } else if (row.original) {
    const identity = await readPublic(plan.base, row.original.key, 'HEAD');
    if (identity.status !== 200 || !metadataMatches(row.original, identity.headers) || !variesByEncoding(identity.headers)) {
      throw Error(`Publish identity bytes and deploy the negotiating Worker first: ${row.original.key}`);
    }
    const current = await readPublic(plan.base, row.original.key, 'HEAD', 'gzip');
    if (current.status !== 200) throw Error(`Could not check the variant: ${row.key} (${current.status})`);
    const etag = current.headers.get('ETag');
    if (current.headers.has('Content-Encoding')) {
      if (!metadataMatches(row, current.headers) || etag === identity.headers.get('ETag')) {
        throw Error(`Existing variant metadata differs: ${row.key}`);
      }
      await verifyRow(plan.base, row, etag);
      return;
    }
    if (!metadataMatches(row.original, current.headers) || !variesByEncoding(current.headers) ||
        etag !== identity.headers.get('ETag')) {
      throw Error(`Identity fallback metadata differs: ${row.original.key}`);
    }
  } else {
    const current = await readPublic(plan.base, row.key, 'HEAD');
    if (current.status === 200) {
      if (!metadataMatches(row, current.headers)) throw Error(`Existing immutable object metadata differs: ${row.key}`);
      await verifyRow(plan.base, row, current.headers.get('ETag'));
      return;
    }
    if (current.status !== 404) throw Error(`Could not check the immutable object: ${row.key} (${current.status})`);
  }

  try {
    await exec('wrangler', wranglerArgs(plan, row, file, values.jurisdiction), {
      env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
    });
  } catch (error) {
    throw Error(`Wrangler upload failed for ${row.key} (${error.code ?? 'unknown error'})`);
  }
}

async function variantsOnly(command, plan, values) {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'juliaw-variants-')));
  try {
    const { variants, decoded, wire, saved } = await planVariants(plan, scratch);
    if (command === 'plan') {
      const rows = variants.map(({ key, size, sha256, original }) => ({ key, size, sha256, original: original.key }));
      console.log(JSON.stringify({ decoded, wire, saved, variants: rows }, null, 2));
      return;
    }
    console.log(`Gzip variants: ${variants.length}/${plan.objects.length}, ${decoded} -> ${wire} bytes, saved ${saved}`);
    if (values['dry-run'] || command === 'upload' && !values.apply) {
      console.log(`Dry run: ${command} ${plan.bucket} at ${plan.base}`);
      for (const row of variants) {
        console.log(`${row.key} ${row.size} sha256=${row.sha256} for ${row.original.key}`);
      }
      return;
    }
    for (const row of variants) {
      if (command === 'verify') await verifyRow(plan.base, row);
      else await putWithWrangler(plan, row, scratch, values);
    }
    console.log(`Verified or uploaded variants: ${variants.length}`);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

async function upload(plan, values) {
  if (values.promote && !values['previous-dir']) throw Error('Provide a fresh --previous-dir before channel promotion.');
  const s3 = values.mode === 's3' ? s3Client(values.endpoint, values.profile, plan.bucket) : null;
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'juliaw-edge-')));
  const write = s3 ? (row) => put(s3, row, scratch, values['previous-dir']) :
    (row) => putWithWrangler(plan, row, scratch, values);
  try {
    if (values.promote) {
      await verify(plan, false);
      await mkdir(values['previous-dir'], { mode: 0o700 });
      for (const row of plan.channels) await write(row);
      await verify(plan, true);
    } else {
      for (const [group, rows] of rowGroups(plan).slice(0, 2)) {
        for (const row of rows) await write(row);
        console.log(`Uploaded or verified ${group}: ${rows.length}`);
      }
    }
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

const shellQuote = (value) => "'" + value.replaceAll("'", "'\"'\"'") + "'";

function printRequests(command, plan, { promote, mode, jurisdiction }) {
  const include = command === 'upload' && promote ? ['channels'] :
    promote ? ['objects', 'descriptors', 'channels'] : ['objects', 'descriptors'];
  console.log(`Dry run: ${command}${command === 'upload' ? ' (' + mode + ')' : ''} ${plan.bucket} at ${plan.base}`);
  for (const [group, rows] of rowGroups(plan)) {
    console.log(`${group}: ${rows.length} objects, ${rows.reduce((total, row) => total + row.size, 0)} bytes`);
    if (!include.includes(group)) continue;
    for (const row of rows) {
      if (command === 'upload' && mode === 'wrangler') {
        console.log(`# ${row.body ? 'Snapshot and replace channel' : 'Verify existing object or upload'} (${row.size} bytes, sha256=${row.sha256})`);
        console.log('wrangler ' + wranglerArgs(plan, row, row.file ?? '<generated pointer file>', jurisdiction).map(shellQuote).join(' '));
        continue;
      }
      const target = command === 'upload' ? 's3://' + plan.bucket + '/' + row.key : new URL(row.key, plan.base).href;
      const operation = command === 'upload' ? (row.body ? 'conditional channel PUT' : 'conditional PUT or verify') : 'GET and verify';
      console.log(`${operation} ${target} ${row.size} sha256=${row.sha256} ${row.type} "${row.cache}"`);
    }
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === '--help') { console.log(usage); return; }
  const { values } = parseArgs({ args, options: {
    stage: { type: 'string' }, catalogue: { type: 'string' }, approved: { type: 'string' }, base: { type: 'string' }, bucket: { type: 'string' },
    mode: { type: 'string', default: 'wrangler' }, jurisdiction: { type: 'string' }, endpoint: { type: 'string' }, profile: { type: 'string' }, 'previous-dir': { type: 'string' },
    'variants-only': { type: 'boolean' }, 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, promote: { type: 'boolean' },
  } });
  if (!['plan', 'upload', 'verify'].includes(command) || ['stage', 'approved', 'base'].some((key) => !values[key])) {
    throw Error(usage);
  }
  if (values.apply && (command !== 'upload' || values['dry-run'])) throw Error('Use --apply only for a real upload.');
  if (command === 'upload') {
    if (!['wrangler', 's3'].includes(values.mode)) throw Error('Upload mode must be wrangler or s3.');
    if (values.mode === 'wrangler' && (values.endpoint || values.profile)) throw Error('Use --mode s3 with --endpoint and --profile.');
    if (values.mode === 's3' && values.jurisdiction) throw Error('Select the jurisdiction in the S3 endpoint.');
  }
  if (values['variants-only'] && (values.promote || values.mode !== 'wrangler')) {
    throw Error('Use --variants-only separately from promotion and S3 uploads.');
  }
  const plan = await planRelease(values);
  if (values['variants-only']) return variantsOnly(command, plan, values);
  if (command === 'plan') console.log(JSON.stringify(plan, null, 2));
  else if (values['dry-run'] || command === 'upload' && !values.apply) printRequests(command, plan, values);
  else if (command === 'verify') await verify(plan, values.promote);
  else {
    if (values.mode === 's3' && (!values.endpoint || !values.profile)) throw Error('S3 upload requires --endpoint and --profile.');
    await upload(plan, values);
  }
}

main().catch((error) => { console.error('edge: ' + error.message); process.exitCode = 1; });
