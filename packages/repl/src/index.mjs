// @julialang/repl: a Julia REPL session from @julialang/juliaw,
// attached to a terminal the application supplies (xterm.js or anything with
// the same small surface). Runs on the page; Julia and the parsing of its
// output run in the session's worker.
import { createJulia, JuliaError } from '@julialang/juliaw';

const REPLAY_LIMIT = 1 << 20;

// Wraps a session (from createJulia) as a REPL: ready at the first prompt.
// The worker parses the terminal stream; this only routes bytes and events
// between the session and the attached terminals.
export function replSession(session) {
  let prompted = false;
  let promptResolve, promptReject;
  const firstPrompt = new Promise((resolve, reject) => { promptResolve = resolve; promptReject = reject; });
  firstPrompt.catch(() => {});
  const replay = [];
  let replayBytes = 0;
  const terminals = new Set();
  session.on('prompt', () => {
    if (!prompted) { prompted = true; promptResolve({ kind: 'prompt' }); }
  });
  session.on('output', ({ bytes }) => {
    if (terminals.size === 0) {
      if (replayBytes < REPLAY_LIMIT) { replay.push(bytes); replayBytes += bytes.length; }
    } else for (const t of terminals) t.write(bytes);
  });
  session.on('end', (end) => {
    if (!prompted) promptReject(end.kind === 'crash' ? end.error
      : new JuliaError(end.kind === 'exit' ? 'julia' : 'closed', `Julia ended (${end.kind}${end.code !== undefined ? ' ' + end.code : ''}) before the first prompt`, { stage: 'start' }));
  });

  const repl = {
    get state() { return session.state; },
    get distribution() { return session.distribution; },
    get ready() { return prompted; },
    session,
    done: session.done,
    stdin: session.stdin,
    tty: session.tty,
    fs: session.fs,
    interrupt: () => session.interrupt(),
    resize: (size) => session.resize(size),
    close: (options) => session.close(options),
    terminate: () => session.terminate(),
    async boot(options) {
      await session.boot(options);
      return firstPrompt;
    },
    on: (event, handler) => session.on(event, handler),
    // Connects a terminal: output goes to it, its input and size go to Julia.
    // Returns detach(), which leaves both running.
    attach(terminal) {
      const disposers = [];
      terminals.add(terminal);
      for (const piece of replay.splice(0)) terminal.write(piece);
      replayBytes = 0;
      disposers.push(terminal.onData((text) => { session.stdin.write(text).catch(() => {}); }));
      if (terminal.onBinary) disposers.push(terminal.onBinary((text) =>
        session.stdin.write(Uint8Array.from(text, (c) => c.charCodeAt(0) & 255)).catch(() => {})));
      disposers.push(terminal.onResize(({ cols, rows }) => session.resize({ cols, rows })));
      if (terminal.cols && terminal.rows) session.resize({ cols: terminal.cols, rows: terminal.rows });
      let attached = true;
      return () => {
        if (!attached) return;
        attached = false;
        terminals.delete(terminal);
        for (const d of disposers) d?.dispose?.();
      };
    },
  };
  return repl;
}

// A REPL session of `distribution` (see createJulia). `size` is the initial
// terminal size; `richDisplay: true` turns on the distribution's rich display
// feature, whose frames arrive as 'display' events instead of terminal text.
export function createRepl(options = {}) {
  const { size, ...rest } = options;
  const session = createJulia({ ...rest, terminal: size ?? { cols: 80, rows: 24 } });
  return replSession(session);
}

// Attaches `terminal` to a new REPL; resolves at the first prompt.
export async function startRepl(terminal, options = {}) {
  const repl = createRepl({ ...options, size: { cols: terminal.cols, rows: terminal.rows } });
  const detach = repl.attach(terminal);
  try {
    await repl.boot();
  } catch (error) {
    detach();
    throw error;
  }
  return { repl, detach };
}
