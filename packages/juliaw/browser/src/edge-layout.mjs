import { validateDescriptor, mirrorBase, isRelativePath, JuliaError } from './descriptor.mjs';

const formats = {
  library: 'wasm', 'library-source': 'tgz', code: 'wasm', data: 'wasm', files: 'wasm', packaging: 'json', manifest: 'json', startup: 'jl', notice: 'html',
};

export const objectTypes = Object.freeze({ tgz: 'application/gzip', wasm: 'application/wasm', json: 'application/json',
  jl: 'text/plain', html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css',
  png: 'image/png', woff: 'font/woff', woff2: 'font/woff2' });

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

export function validateRelease(value, pin) {
  const descriptor = validateDescriptor(value);
  if (descriptor.name !== pin.name || descriptor.version !== pin.version || descriptor.files.some(file => file.size > 1 << 30)) {
    throw new JuliaError('contract', 'The descriptor does not match the installed release or exceeds the file limit.', { stage: 'load' });
  }
  return descriptor;
}

export function objectKey(file) {
  const format = file.role === 'frontend' ? file.path?.split('.').at(-1) : Object.hasOwn(formats, file.role) && formats[file.role];
  if (!Object.hasOwn(objectTypes, format) || !validSHA(file.sha256) || !isRelativePath(file.path) ||
      !file.path.split('/').every((part) => /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(part)) ||
      !file.path.endsWith('.' + format)) {
    throw new JuliaError('contract', `File cannot be mapped to the mirror: ${file.path}`, { stage: 'verify' });
  }
  return { key: `v1/sha256/${file.sha256}.${format}`, type: objectTypes[format] };
}
