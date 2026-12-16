// HTTP/1.1 and WebSocket clients over a byte stream to a server inside the page (a loopback
// connection to the guest, through the worker). `connect(callbacks)` must resolve to an object
// with write(u8) (returns how many bytes it took), end() and close(), and call
// callbacks.ondata(u8), ondrain() (room for more), onend(), onclose().

// Bytes for a connection, written as the guest makes room; what it has not taken yet is
// `queued` bytes. Writes to a connection that is gone are dropped.
function sender() {
  const parts = [];
  let conn = null;
  const out = {
    queued: 0,
    attach(c) { conn = c; out.pump(); },
    send(u8) { if (u8.length) { parts.push(u8); out.queued += u8.length; out.pump(); } },
    pump() {
      try {
        while (conn !== null && parts.length > 0) {
          const n = conn.write(parts[0]);
          out.queued -= n;
          if (n === parts[0].length) parts.shift();
          else { parts[0] = parts[0].subarray(n); break; }
        }
      } catch {
        parts.length = 0;
        out.queued = 0;
      }
    },
  };
  return out;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const concat = (chunks) => {
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
};
const findHeaderEnd = (u8) => {
  for (let i = 3; i < u8.length; i++) if (u8[i - 3] === 13 && u8[i - 2] === 10 && u8[i - 1] === 13 && u8[i] === 10) return i + 1;
  return -1;
};
function parseHead(text) {
  const [status, ...lines] = text.split('\r\n');
  const m = /^HTTP\/1\.[01] (\d{3}) ?(.*)$/.exec(status);
  if (!m) throw new Error(`bad HTTP status line: ${status}`);
  const headers = new Headers();
  for (const l of lines) {
    if (!l) continue;
    const i = l.indexOf(':');
    if (i > 0) headers.append(l.slice(0, i).trim(), l.slice(i + 1).trim());
  }
  return { status: Number(m[1]), statusText: m[2], headers };
}
function dechunk(u8) {
  const out = [];
  let p = 0;
  function line() {
    let e = p;
    while (e + 1 < u8.length && !(u8[e] === 13 && u8[e + 1] === 10)) e++;
    if (e + 1 >= u8.length) throw new TypeError('loopback fetch: incomplete chunk line');
    const text = dec.decode(u8.subarray(p, e));
    p = e + 2;
    return text;
  }
  for (;;) {
    const hex = line().split(';', 1)[0];
    if (!/^[0-9a-f]+$/i.test(hex)) throw new TypeError('loopback fetch: invalid chunk size');
    const size = Number.parseInt(hex, 16);
    if (!size) break;
    const end = p + size;
    if (u8[end] !== 13 || u8[end + 1] !== 10) throw new TypeError('loopback fetch: incomplete chunk');
    out.push(u8.subarray(p, end));
    p = end + 2;
  }
  while (line() !== '') { /* Consume trailers through the final empty line. */ }
  return concat(out);
}

// fetch() for one request over a fresh connection ("Connection: close"); `pathOf(url)` is the
// request target the server is sent (the page may sit below the root of its origin).
export async function loopbackFetch(connect, input, init, pathOf = (u) => u.pathname + u.search) {
  const req = new Request(input, init);
  const { signal } = req;
  signal.throwIfAborted();
  const chunks = [];
  let conn;
  const done = Promise.withResolvers();
  const abort = () => {
    done.reject(signal.reason);
    conn?.close();
  };
  signal.addEventListener('abort', abort, { once: true });
  async function start() {
    const url = new URL(req.url);
    const body = req.method === 'GET' || req.method === 'HEAD' ? new Uint8Array(0) : new Uint8Array(await req.arrayBuffer());
    const lines = [`${req.method} ${pathOf(url)} HTTP/1.1`, 'Host: localhost', 'Connection: close'];
    req.headers.forEach((v, k) => { if (!/^(host|connection|content-length)$/i.test(k)) lines.push(`${k}: ${v}`); });
    if (body.length || !(req.method === 'GET' || req.method === 'HEAD')) lines.push(`Content-Length: ${body.length}`);
    signal.throwIfAborted();
    const out = sender();
    conn = await connect({ ondata: u8 => chunks.push(u8), ondrain: out.pump, onend: done.resolve, onclose: done.resolve });
    if (signal.aborted) return conn.close();
    out.attach(conn);
    out.send(enc.encode(lines.join('\r\n') + '\r\n\r\n'));
    out.send(body);
  }
  try {
    start().catch(done.reject);
    await done.promise;
  } finally {
    signal.removeEventListener('abort', abort);
  }
  const all = concat(chunks);
  const end = findHeaderEnd(all);
  if (end < 0) throw new TypeError('loopback fetch: incomplete response');
  const head = parseHead(dec.decode(all.subarray(0, end - 4)));
  const nobody = req.method === 'HEAD' || [101, 204, 205, 304].includes(head.status);
  let payload = all.subarray(end);
  if (!nobody) {
    const length = head.headers.get('content-length');
    if (/chunked/i.test(head.headers.get('transfer-encoding') ?? '')) payload = dechunk(payload);
    else if (length !== null) {
      if (!/^\d+$/.test(length) || Number(length) > payload.length) throw new TypeError('loopback fetch: invalid or incomplete body');
      payload = payload.subarray(0, Number(length));
    }
  }
  return new Response(nobody ? null : payload, { status: head.status, statusText: head.statusText, headers: head.headers });
}

const b64 = (u8) => btoa(String.fromCharCode(...u8));

// The browser's WebSocket interface over a loopback connection.
export function makeLoopbackWebSocket(connect, path, beforeMessage) {
  class LoopbackWebSocket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    CONNECTING = 0; OPEN = 1; CLOSING = 2; CLOSED = 3;
    constructor(url, protocols) {
      super();
      this.url = String(url);
      this.protocol = '';
      this.extensions = '';
      this.binaryType = 'blob';
      this.bufferedAmount = 0;
      this.readyState = 0;
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      this._queue = Promise.resolve();
      this._conn = null;
      this._buf = new Uint8Array(0);
      this._open = false;
      this._frag = null;
      this._closeSent = false;
      const key = b64(crypto.getRandomValues(new Uint8Array(16)));
      const target = path(new URL(this.url));
      this._out = sender();
      connect({
        ondata: (u8) => this._data(u8),
        ondrain: () => { this._out.pump(); this.bufferedAmount = this._out.queued; },
        onend: () => this._finish(1006, '', false),
        onclose: () => this._finish(1006, '', false),
      }).then((conn) => {
        if (this.readyState !== this.CONNECTING) return conn.close();
        this._conn = conn;
        this._out.attach(conn);
        this._out.send(enc.encode([`GET ${target} HTTP/1.1`, 'Host: localhost', 'Upgrade: websocket', 'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`, 'Sec-WebSocket-Version: 13', '', ''].join('\r\n')));
      }, (e) => {
        if (this.readyState !== this.CONNECTING) return;
        this._emit('error', new Event('error'));
        this._finish(1006, String(e), false);
      });
    }
    _emit(type, ev) {
      if (!beforeMessage) return this._dispatch(type, ev);
      this._queue = this._queue.then(async () => {
        if (type === 'message') await beforeMessage();
        this._dispatch(type, ev);
      }).catch(() => this._dispatch('error', new Event('error')));
    }
    _dispatch(type, ev) {
      if (type === 'open' && this.readyState !== this.OPEN) return;
      const f = this['on' + type];
      if (typeof f === 'function') f.call(this, ev);
      this.dispatchEvent(ev);
    }
    _data(u8) {
      if (this.readyState === this.CLOSED || (!this._open && this.readyState !== this.CONNECTING)) return;
      const b = new Uint8Array(this._buf.length + u8.length);
      b.set(this._buf); b.set(u8, this._buf.length);
      this._buf = b;
      if (!this._open) {
        const end = findHeaderEnd(this._buf);
        if (end < 0) return;
        const head = parseHead(dec.decode(this._buf.subarray(0, end - 4)));
        this._buf = this._buf.subarray(end);
        if (head.status !== 101) { this._emit('error', new Event('error')); this._finish(1006, `HTTP ${head.status}`, false); return; }
        this._open = true;
        this.readyState = 1;
        this._emit('open', new Event('open'));
      }
      this._frames();
    }
    _frames() {
      for (;;) {
        const b = this._buf;
        if (b.length < 2) return;
        const fin = (b[0] & 0x80) !== 0, op = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
        let len = b[1] & 0x7f, p = 2;
        if (len === 126) { if (b.length < 4) return; len = (b[2] << 8) | b[3]; p = 4; }
        else if (len === 127) { if (b.length < 10) return; len = Number(new DataView(b.buffer, b.byteOffset + 2, 8).getBigUint64(0)); p = 10; }
        const mask = masked ? b.subarray(p, p + 4) : null;
        if (masked) p += 4;
        if (b.length < p + len) return;
        let payload = b.slice(p, p + len);
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        this._buf = b.subarray(p + len);
        if (op === 0x8) {
          const code = payload.length >= 2 ? (payload[0] << 8) | payload[1] : 1005;
          const reason = dec.decode(payload.subarray(2));
          if (!this._closeSent) this._frame(0x8, payload.subarray(0, 2));
          this._finish(code, reason, true);
          return;
        }
        if (op === 0x9) { this._frame(0xA, payload); continue; }
        if (op === 0xA) continue;
        if (op === 0x0) { this._frag.parts.push(payload); if (!fin) continue; payload = concat(this._frag.parts); }
        else if (!fin) { this._frag = { op, parts: [payload] }; continue; }
        const kind = op === 0x0 ? this._frag.op : op;
        this._frag = null;
        let data;
        if (kind === 0x1) data = dec.decode(payload);
        else data = this.binaryType === 'arraybuffer' ? payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.length) : new Blob([payload]);
        this._emit('message', new MessageEvent('message', { data, origin: '' }));
      }
    }
    _frame(op, payload) {
      if (!this._conn) return;
      const n = payload.length;
      const head = n < 126 ? [0x80 | op, 0x80 | n] : n < 65536 ? [0x80 | op, 0x80 | 126, n >> 8, n & 255]
        : [0x80 | op, 0x80 | 127, ...Array.from(new Uint8Array(new BigUint64Array([BigInt(n)]).buffer)).reverse()];
      const mask = crypto.getRandomValues(new Uint8Array(4));
      const out = new Uint8Array(head.length + 4 + n);
      out.set(head); out.set(mask, head.length);
      for (let i = 0; i < n; i++) out[head.length + 4 + i] = payload[i] ^ mask[i & 3];
      this._out.send(out);
      this.bufferedAmount = this._out.queued;
    }
    send(data) {
      if (this.readyState === 0) throw new DOMException('still connecting', 'InvalidStateError');
      if (this.readyState !== 1) return;
      if (typeof data === 'string') this._frame(0x1, enc.encode(data));
      else if (data instanceof Blob) data.arrayBuffer().then((b) => this._frame(0x2, new Uint8Array(b)));
      else if (ArrayBuffer.isView(data)) this._frame(0x2, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      else this._frame(0x2, new Uint8Array(data));
    }
    close(code = 1000, reason = '') {
      if (this.readyState >= 2) return;
      this.readyState = 2;
      if (!this._open) return queueMicrotask(() => this._finish(1006, '', false));
      const r = enc.encode(reason);
      const p = new Uint8Array(2 + r.length);
      p[0] = code >> 8; p[1] = code & 255; p.set(r, 2);
      this._closeSent = true;
      this._frame(0x8, p);
      setTimeout(() => this._finish(code, reason, true), 1000);
    }
    _finish(code, reason, clean) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      try { this._conn?.close(); } catch {}
      this._emit('close', new CloseEvent('close', { code, reason, wasClean: clean }));
    }
  }
  return LoopbackWebSocket;
}
