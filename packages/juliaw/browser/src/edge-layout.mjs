import { mirrorBase, isRelativePath, JuliaError } from './descriptor.mjs';

const formats = {
  code: ['wasm', 'application/wasm'],
  data: ['wasm', 'application/wasm'],
  files: ['wasm', 'application/wasm'],
  packaging: ['json', 'application/json'],
  manifest: ['json', 'application/json'],
  startup: ['jl', 'text/plain'],
  notice: ['html', 'text/html'],
};

export const validSHA = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const validVersion = (value) => typeof value === 'string' && /^[0-9][A-Za-z0-9.-]{0,62}$/.test(value);
export const validName = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value);
export const immutable = 'public, max-age=31536000, immutable, no-transform';
export const mutable = 'no-cache, max-age=0, must-revalidate';

export function edgeBase(value) {
  const base = mirrorBase(value);
  const url = new URL(base);
  if (/[?#]/.test(String(value)) || (url.protocol !== 'https:' &&
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) {
    throw new JuliaError('contract', 'The mirror must be an HTTPS directory or an HTTP loopback directory.', { stage: 'load' });
  }
  return base;
}

export function descriptorKey(pin) {
  if (!validName(pin.name) || !validVersion(pin.version) || !validSHA(pin.sha256)) {
    throw new JuliaError('contract', 'Invalid release identity.', { stage: 'verify' });
  }
  return `v1/releases/${pin.name}/${pin.version}/${pin.sha256}/distribution.json`;
}

export function objectKey(file) {
  const format = Object.hasOwn(formats, file.role) && formats[file.role];
  if (!format || !validSHA(file.sha256) || !isRelativePath(file.path) ||
      !file.path.split('/').every((part) => /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(part)) ||
      !file.path.endsWith('.' + format[0])) {
    throw new JuliaError('contract', `File cannot be mapped to the mirror: ${file.path}`, { stage: 'verify' });
  }
  return { key: `v1/sha256/${file.sha256}.${format[0]}`, type: format[1] };
}
