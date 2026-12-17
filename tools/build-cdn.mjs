import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const browser = fileURLToPath(new URL('../packages/juliaw/browser/', import.meta.url));
const update = process.argv.includes('--update');
const hash = (bytes, encoding) => createHash('sha256').update(bytes).digest(encoding);

async function bundle(name, options) {
  const result = await build({ absWorkingDir: browser, bundle: true, write: false, metafile: true,
    minify: true, target: 'es2022', outfile: name, ...options });
  assert.equal(result.outputFiles.length, 1);
  assert.deepEqual(result.metafile.outputs[name].imports, []);
  const bytes = result.outputFiles[0].contents;
  if (name === 'cdn-worker.mjs') assert.doesNotMatch(result.outputFiles[0].text, /\bimport\s*\(/);
  await writeFile(browser + name, bytes);
  return bytes;
}

async function check(file, key, value) {
  const source = await readFile(browser + file, 'utf8');
  const line = `const ${key} = ${JSON.stringify(value)};`;
  if (update) await writeFile(browser + file, source.replace(new RegExp(`^const ${key} = .*;$`, 'm'), line));
  assert((await readFile(browser + file, 'utf8')).includes(line), `Stale ${key} in ${file}. Run npm run update:cdn`);
}

const worker = await bundle('cdn-worker.mjs', { format: 'esm', entryPoints: ['src/worker.mjs'] });
await check('src/kit.mjs', 'workerPin', { size: worker.length, sha256: hash(worker, 'hex') });
const loader = await bundle('cdn-loader.js', {
  format: 'iife',
  banner: { js: "((moduleURL) => {" },
  footer: { js: "})(new URL('./src/kit.mjs', document.currentScript.src).href);" },
  define: { 'import.meta.url': 'moduleURL' },
  stdin: { resolveDir: browser, contents: `
    import { loadJulia, prepareDistribution } from './src/index.mjs';
    document.currentScript.api = { loadJulia, prepareDistribution };
  ` },
});
await check('juliaw.js', 'loaderIntegrity', 'sha256-' + hash(loader, 'base64'));
if (update) console.log('juliaw.js integrity="sha256-' + hash(await readFile(browser + 'juliaw.js'), 'base64') + '"');
