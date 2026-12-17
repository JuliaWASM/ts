import { createHash } from 'node:crypto';
import { closeSync, lstatSync, existsSync, openSync, readFileSync, readdirSync, readlinkSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function treeHash(root) {
  const tree = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  function visit(dir) {
    for (const name of readdirSync(join(root, dir)).sort()) {
      const file = join(dir, name);
      const path = join(root, file);
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        visit(file);
      } else if (stat.isSymbolicLink()) {
        tree.update(JSON.stringify([file, 'link', readlinkSync(path)]));
      } else {
        if (!stat.isFile()) throw Error('Unexpected output type: ' + path);
        const hash = createHash('sha256');
        const fd = openSync(path, 'r');
        try {
          let n;
          while ((n = readSync(fd, buffer))) hash.update(buffer.subarray(0, n));
        } finally { closeSync(fd); }
        tree.update(JSON.stringify([file, 'file', hash.digest('hex')]));
      }
    }
  }
  visit('');
  return tree.digest('hex');
}

export function checkEnvironment(dir, files) {
  for (const name of ['Project.toml', 'Manifest.toml', 'LocalPreferences.toml']) {
    const file = join(dir, name);
    const digest = existsSync(file) ? sha256(readFileSync(file)) : undefined;
    if (files[name] !== digest)
      throw Error(`Input mismatch in ${dir}/${name}. Use the original project or a fresh --workdir.`);
  }
}

export function receipt(work, step, dir, inputs, create) {
  const path = join(work, step + '.receipt.json');
  if (!create && !existsSync(path))
    throw Error(`Missing ${step} receipt for ${dir}. Rebuild in a fresh --workdir.`);
  const data = JSON.stringify({ inputs: sha256(inputs), output: treeHash(dir) }) + '\n';
  if (create) writeFileSync(path, data, { flag: 'wx' });
  else if (readFileSync(path, 'utf8') !== data)
    throw Error(`${step} output changed or inputs mismatch. Rebuild in a fresh --workdir.`);
}
