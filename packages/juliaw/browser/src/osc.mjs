// An incremental scanner for OSC sequences (ESC ] payload BEL, or ESC ] payload
// ESC \) in a byte stream that arrives in arbitrary pieces. Bytes outside OSC
// sequences pass through unchanged and in order; each complete OSC payload is
// given to `onOSC(code, text)`, which returns true to keep the sequence in the
// stream or false to drop it. A sequence longer than `limit` bytes is passed
// through unexamined.
const ESC = 0x1b, BEL = 0x07, RBRACKET = 0x5d, BACKSLASH = 0x5c;

export class OSCScanner {
  #state = 0; // 0 text, 1 after ESC, 2 in OSC, 3 ESC inside OSC
  #held = [];
  #heldBytes = 0;
  #limit;
  #onOSC;

  constructor(onOSC, { limit = 1 << 20 } = {}) {
    this.#onOSC = onOSC;
    this.#limit = limit;
  }

  // Returns the bytes to pass on (a list of Uint8Arrays).
  push(bytes) {
    const out = [];
    let start = 0;
    const hold = (from, to) => {
      if (to > from) { this.#held.push(bytes.subarray(from, to)); this.#heldBytes += to - from; }
    };
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      switch (this.#state) {
        case 0:
          if (b === ESC) {
            if (i > start) out.push(bytes.subarray(start, i));
            start = i;
            this.#state = 1;
          }
          break;
        case 1:
          if (b === RBRACKET) this.#state = 2;
          else if (b !== ESC) { this.#state = 0; out.push(...this.#flushHeld()); }
          else { out.push(...this.#flushHeld(), bytes.subarray(start, i)); start = i; }
          break;
        case 2:
          if (b === BEL) { hold(start, i + 1); start = i + 1; out.push(...this.#complete(1)); }
          else if (b === ESC) this.#state = 3;
          else if (this.#heldBytes + (i - start) > this.#limit) {
            hold(start, i + 1); start = i + 1;
            out.push(...this.#flushHeld());
            this.#state = 0;
          }
          break;
        case 3:
          if (b === BACKSLASH) { hold(start, i + 1); start = i + 1; out.push(...this.#complete(2)); }
          else this.#state = b === ESC ? 3 : 2;
          break;
      }
    }
    if (this.#state === 0) {
      out.push(...this.#flushHeld());
      if (start < bytes.length) out.push(bytes.subarray(start));
    } else {
      hold(start, bytes.length);
      // Copy: the caller may reuse its buffer.
      this.#held = this.#held.map((x) => x.slice());
    }
    return out;
  }

  #flushHeld() {
    const held = this.#held;
    this.#held = [];
    this.#heldBytes = 0;
    return held;
  }

  #complete(terminator) {
    this.#state = 0;
    const parts = this.#flushHeld();
    const whole = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { whole.set(p, at); at += p.length; }
    const text = new TextDecoder().decode(whole.subarray(2, whole.length - terminator));
    const semi = text.indexOf(';');
    const code = semi < 0 ? text : text.slice(0, semi);
    const keep = this.#onOSC(code, semi < 0 ? '' : text.slice(semi + 1));
    return keep === false ? [] : [whole];
  }
}

export const PROMPT_OSC = '133';
export const DISPLAY_OSC = '5157';
const CHUNK = 48 * 1024;
const DISPLAY_LIMIT = 8 * 1024 * 1024;

const decodeBase64 = (text) => Uint8Array.fromBase64
  ? Uint8Array.fromBase64(text, { lastChunkHandling: 'strict' })
  : Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// Reassembles rich display frames (OSC 5157 ; channel ; begin|data|end) into
// {mime, bytes}. Malformed or abandoned frames are dropped. Returns a function
// of an OSC 5157 payload that returns true when the payload was this channel's.
export function displayDecoder(channel, publish) {
  let frame = null;
  return (payload) => {
    if (!payload.startsWith(channel + ';')) return false;
    const data = payload.slice(channel.length + 1);
    if (data.startsWith('begin;')) {
      const [, mime, length, extra] = data.split(';', 4);
      frame = /^[\w.+-]+\/[\w.+-]+$/.test(mime) && /^\d{1,7}$/.test(length) && Number(length) <= DISPLAY_LIMIT && extra === undefined
        ? { mime, bytes: new Uint8Array(Number(length)), used: 0 } : null;
    } else if (frame && data.startsWith('data;')) {
      const size = Math.min(CHUNK, frame.bytes.length - frame.used);
      try {
        const bytes = decodeBase64(data.slice(5));
        if (size === 0 || bytes.length !== size) frame = null;
        else { frame.bytes.set(bytes, frame.used); frame.used += size; }
      } catch { frame = null; }
    } else {
      const complete = frame;
      frame = null;
      if (data === 'end' && complete && complete.used === complete.bytes.length) publish(complete);
    }
    return true;
  };
}

// Terminal markers in one output stream: OSC 133 (shell integration: A, B
// prompt, C running, D finished) is reported and kept; OSC 5157 frames of
// `channel` are reported as displays and removed. `push(bytes)` returns
// {bytes, events}: the bytes to pass on as one new array (or null), and the
// marks ({mark}) and displays ({mime, bytes}) found in them, to be delivered
// after those bytes.
export function terminalFilter({ channel = null } = {}) {
  let events = [];
  const display = channel ? displayDecoder(channel, (d) => events.push(d)) : null;
  const scanner = new OSCScanner((code, payload) => {
    if (code === PROMPT_OSC) { events.push({ mark: payload.split(';')[0] }); return true; }
    if (code === DISPLAY_OSC && display) return !display(payload);
    return true;
  }, { limit: 2 * CHUNK + 1024 });
  return {
    push(input) {
      const pieces = scanner.push(input);
      const n = pieces.reduce((k, p) => k + p.length, 0);
      let bytes = null;
      if (n > 0) {
        bytes = new Uint8Array(n);
        let at = 0;
        for (const p of pieces) { bytes.set(p, at); at += p.length; }
      }
      const found = events;
      events = [];
      return { bytes, events: found };
    },
  };
}
