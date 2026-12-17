// Guest file operations a page requests while Julia runs (the `store` ops other than the home's).
// The worker applies each between Julia's waits, so Julia never sees a half-finished change.

export const MAX_FILE = 64 * 2 ** 20;

const isGuestPath = (p) => typeof p === 'string' && p.startsWith('/') && p.length <= 4096 && !p.includes('\0') &&
  !p.split('/').some((part) => part === '.' || part === '..');
const isData = (d) => (typeof d === 'string' || d instanceof Uint8Array) && d.length <= MAX_FILE;

export const FILE_OPS = {
  write: (m) => isGuestPath(m.path) && isData(m.data),
  remove: (m) => isGuestPath(m.path),
  mkdir: (m) => isGuestPath(m.path),
  rename: (m) => isGuestPath(m.path) && isGuestPath(m.to),
  stat: (m) => isGuestPath(m.path),
  readdir: (m) => isGuestPath(m.path),
  read: (m) => isGuestPath(m.path),
};

const fail = (code, message) => Object.assign(new Error(`${code}: ${message}`), { code });
const missing = (e) => e?.code === 'ENOENT' || e?.code === 'ENOTDIR';
const kind = (s) => s.isDirectory() ? 'directory' : s.isFile() ? 'file' : s.isSymbolicLink() ? 'symlink' : 'other';
const trim = (p) => p.replace(/\/+$/, '');
const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';

export function guestFile(fs, m) {
  switch (m.op) {
    case 'stat': case 'readdir': case 'read':
      try { return read(fs, m); } catch (e) { if (missing(e)) return null; throw e; }
    case 'write': return write(fs, trim(m.path), m.data, m.id);
    case 'remove': return remove(fs, trim(m.path));
    case 'mkdir': fs.mkdirSync(m.path, { recursive: true }); return undefined;
    case 'rename': fs.renameSync(m.path, m.to); return undefined;
  }
  throw fail('EINVAL', `unknown guest file operation ${m.op}`);
}

function read(fs, { op, path }) {
  if (op === 'readdir') return fs.readdirSync(path, { withFileTypes: true }).map((d) => [d.name, kind(d)]);
  const s = fs.statSync(path);
  if (op === 'stat') return { type: kind(s), size: s.size, mtimeMs: s.mtimeMs };
  if (!s.isFile()) throw fail('EISDIR', path);
  if (s.size > MAX_FILE) throw fail('EFBIG', `${path} is larger than ${MAX_FILE} bytes`);
  const bytes = new Uint8Array(s.size);
  const fd = fs.openSync(path, fs.constants.O_RDONLY);
  try { if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw fail('EIO', `short read of ${path}`); }
  finally { fs.closeSync(fd); }
  return bytes;
}

// The new contents go to a sibling first and replace the old entry only once complete.
function write(fs, path, data, id) {
  if (!path) throw fail('EISDIR', '/');
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (bytes.length > MAX_FILE) throw fail('EFBIG', `${path} would be larger than ${MAX_FILE} bytes`);
  fs.mkdirSync(parent(path), { recursive: true });
  const C = fs.constants;
  const temp = `${path}.juliaw-${id}`;
  const fd = fs.openSync(temp, C.O_WRONLY | C.O_CREAT | C.O_EXCL, 0o644);
  try {
    try { fs.writeSync(fd, bytes, 0, bytes.length, 0); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, path);
  } catch (e) {
    try { fs.unlinkSync(temp); } catch {}
    throw e;
  }
}

// Removes nothing unless the whole tree can go: no mount point and no protected entry inside it.
function remove(fs, path) {
  if (!path) throw fail('EBUSY', '/');
  let top;
  try { top = fs.lstatSync(path); } catch (e) { if (missing(e)) return; throw e; }
  if (top.isDirectory() && fs.statSync(parent(path)).dev !== top.dev) throw fail('EBUSY', `${path} is a mount point`);
  const order = [];
  const visit = (p, s) => {
    if (s.dev !== top.dev) throw fail('EBUSY', `${p} is a mount point`);
    if (!s.isSymbolicLink()) {
      try { fs.accessSync(p, fs.constants.W_OK); } catch (e) { if (e.code === 'EROFS') throw e; }
    }
    if (s.isDirectory()) for (const name of fs.readdirSync(p)) visit(`${p}/${name}`, fs.lstatSync(`${p}/${name}`));
    order.push([p, s.isDirectory()]);
  };
  visit(path, top);
  for (const [p, dir] of order) dir ? fs.rmdirSync(p) : fs.unlinkSync(p);
}
