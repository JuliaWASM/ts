import type { Options, Session, Size, Stop, Events, Display } from '@julialang/juliaw';

/** What attach() needs from a terminal; xterm.js's Terminal has it. */
export interface Terminal extends Size {
  write(data: Uint8Array | string, callback?: () => void): void;
  onData(handler: (text: string) => void): { dispose(): void };
  onBinary?(handler: (bytes: string) => void): { dispose(): void };
  onResize(handler: (size: Size) => void): { dispose(): void };
}

export type { Display };
export type ReplEvents = Events;

export interface Repl extends Omit<Session, "on" | "boot"> {
  readonly session: Session;
  /** True after the first prompt. */
  readonly ready: boolean;
  /** Resolves at the first prompt. */
  boot(options?: { signal?: AbortSignal }): Promise<{ kind: "prompt" }>;
  on<K extends keyof ReplEvents>(event: K, handler: (value: ReplEvents[K]) => void): Stop;
  /** Connects a terminal (output, input, size). Output produced before the
   * first attach is replayed (up to 1 MiB). Returns detach(). */
  attach(terminal: Terminal): Stop;
}

export interface ReplOptions extends Omit<Options, "terminal"> {
  /** The initial terminal size; default 80×24. */
  size?: Size;
}

export declare function createRepl(options: ReplOptions): Repl;
export declare function replSession(session: Session): Repl;
export declare function startRepl(terminal: Terminal, options: ReplOptions): Promise<{ repl: Repl; detach: Stop }>;
