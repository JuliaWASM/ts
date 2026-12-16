import { catalogue, defaultDistribution, defaultMirror, mirrors, shell, shellRevision } from '../juliaw-site.js';
import { edgeBase, descriptorKey } from './edge-layout.mjs';
import { JuliaError, isRelativePath } from './descriptor.mjs';
import { DESCRIPTOR_LIMIT } from './assets.mjs';

export const protocol = 1;
export const namespace = '_juliaw/';
export const policies = ['online', 'cache-only'];
export const mirrorList = [...new Set(mirrors.map(edgeBase))];
export const revision = JSON.stringify([shellRevision, shell, defaultDistribution, defaultMirror, mirrorList, catalogue]);

export function loadError(code, message) {
  return new JuliaError(code, message, { stage: 'load' });
}

export function selection({ distribution = defaultDistribution, mirror = defaultMirror, assets = 'online' } = {}) {
  const release = Object.hasOwn(catalogue, distribution) ? catalogue[distribution] : null;
  if (!release) throw loadError('contract', `Unknown distribution: ${distribution}`);
  if (release.status !== 'available') throw loadError('contract', `${distribution} is not yet served from the mirror.`);
  const pin = { ...release.pin, name: distribution };
  if (pin.url !== descriptorKey(pin) || !Number.isSafeInteger(pin.size) || pin.size < 1 || pin.size > DESCRIPTOR_LIMIT) {
    throw loadError('contract', `Invalid installed pin for ${distribution}`);
  }
  const mirrorID = mirrorList.indexOf(edgeBase(mirror));
  if (mirrorID < 0) throw loadError('contract', 'The mirror is not in this kit’s allowlist.');
  if (!policies.includes(assets)) throw loadError('contract', `Invalid asset policy: ${assets}`);
  return { pin, mirrorID, assets };
}

export function assetBase(scope, { pin, mirrorID, assets }) {
  return new URL(`${namespace}assets/${pin.sha256}/${mirrorID}/${assets}/`, scope);
}

export function route(path) {
  const match = /^_juliaw\/assets\/([0-9a-f]{64})\/(0|[1-9][0-9]*)\/(online|cache-only)\/(.+)$/.exec(path);
  if (!match || !isRelativePath(match[4])) return null;
  const [ , sha, id, assets, file ] = match;
  const mirror = mirrorList[Number(id)];
  const entry = Object.entries(catalogue).find(([, release]) => release.status === 'available' && release.pin.sha256 === sha);
  if (!mirror || !entry) return null;
  const { pin } = selection({ distribution: entry[0], mirror, assets });
  return { pin, mirror, assets, file };
}

export function shellURLs(scope) {
  const urls = shell.map((path) => {
    if (path !== '' && (!isRelativePath(path) || path.startsWith(namespace))) {
      throw loadError('contract', `Invalid offline shell path: ${path}`);
    }
    return new URL(path, scope).href;
  });
  return [...new Set(urls)];
}
