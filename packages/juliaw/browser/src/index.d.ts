export type Bytes = Uint8Array;
export type Stop = () => void;

export type Feature = "jspi" | "memory64" | "table64" | "exnref" | "legacyExceptions" | "simd128" | "bulkMemory"
  | "referenceTypes" | "tailCall" | "worker" | "moduleWorker" | "crypto" | "wasmCompile" | "cacheStorage"
  | "indexedDB" | "sharedMemory" | "isolation";

export type FileRole = "packaging" | "manifest" | "code" | "data" | "files" | "startup" | "notice" | "frontend" | "library" | "library-source";

/** A file of a distribution, named relative to any mirror's base URL. */
export interface DistributionFile {
  path: string;
  size: number;
  /** Lowercase hexadecimal SHA-256 of the file's bytes as served (decoded). */
  sha256: string;
  role: FileRole;
}

/** The published descriptor, schema "julia-distribution/1" (see README). */
export interface Descriptor {
  schema: "julia-distribution/1";
  name: string;
  version: string;
  title?: string;
  description?: string;
  julia: { version: string; commit?: string | null; branch?: string | null };
  target: "wasm64-wasip1" | "wasm32-wasip1";
  hostContract: number;
  requires: Feature[];
  memory: { initialPages: number; maximumPages: number | null };
  imports?: { count: number; modules: string[]; sha256: string };
  image: {
    format: "split-packaged/1";
    packaging: string;
    manifest: string;
    module: string;
    code: { size: number; sha256: string };
    libraries?: Record<string, string>;
    librarySources?: string;
  };
  launch: {
    args: string[];
    env?: Record<string, string>;
    network?: { offline?: Record<string, string>; packages?: Record<string, string> };
    dirs?: string[];
    /** Guest files: inline text, an empty file, or a distribution file of role "startup". */
    files?: ({ path: string; text: string } | { path: string; empty: true } | { path: string; file: string })[];
    bundles?: { file: string; at: string }[];
    readOnly?: string[];
    home?: { path: string; temporary?: string; seed?: string };
    terminal?: boolean;
  };
  environments?: {
    path: string;
    role?: string;
    project: { size: number; sha256: string };
    manifest: { size: number; sha256: string; format: string };
    julia: string | null;
    packages: { name: string; uuid?: string; version?: string; tree?: string; path?: string }[];
  }[];
  features?: {
    richDisplay?: { file: string; path: string; env: string; protocol: string };
    server?: { port: number; page: string };
  };
  notices?: string[];
  protocols?: Record<string, number>;
  files: DistributionFile[];
  totalBytes: number;
  producer?: { tool: string; source: string };
}

/** A pin: the size and SHA-256 of a descriptor's bytes. `url` defaults to
 * "distribution.json" and, when relative, is resolved against each mirror. */
export interface Pin {
  url?: string;
  size: number;
  sha256: string;
}

/** Where a distribution comes from: an unpinned descriptor URL, a pin, or a
 * descriptor object (which needs `mirror`). */
export type DistributionRef = string | URL | Pin | Descriptor;

/** A mirror hook: return a URL to fetch the file from, a Response with its
 * bytes, or null to skip to the next mirror. The bytes are verified either way. */
export type MirrorHook = (file: DistributionFile) => string | URL | Response | null | Promise<string | URL | Response | null>;
/** A base URL (a directory; a trailing slash is added), a hook, or a list of
 * them tried in order for each file. */
export type Mirror = string | URL | MirrorHook | readonly (string | URL | MirrorHook)[];

export interface DescribeOptions {
  mirror?: Mirror;
  signal?: AbortSignal;
  /** The short-lived worker that reads the descriptor (default as for createJulia). */
  worker?: string | URL | (() => Worker);
  /** Default 60000. */
  timeoutMs?: number;
}

export interface Support {
  host: "browser";
  supported: boolean;
  missing: Feature[];
  features: Partial<Record<Feature, boolean>>;
  diagnostics: string[];
  isolated: boolean | null;
  /** A sentence for the user when unsupported, else null. */
  message: string | null;
}

export type FailureCode = "unsupported" | "integrity" | "contract" | "storage" | "network" | "protocol"
  | "julia" | "cancelled" | "closed" | "trap" | "worker";

export declare class JuliaError extends Error {
  constructor(code: FailureCode, message: string, fields?: { stage?: string; missing?: Feature[]; expected?: unknown; found?: unknown; path?: string; attempts?: string[] });
  readonly name: "JuliaError";
  readonly code: FailureCode;
  /** Where it happened: load, describe, probe, fetch, verify, start, compile, instantiate, place, run, close, store.
   * "start" covers preparing the guest's files while the image loads. */
  readonly stage: string;
  readonly missing?: Feature[];
  readonly expected?: unknown;
  readonly found?: unknown;
  readonly path?: string;
  readonly attempts?: string[];
}

export type Network = { mode: "offline" } | { mode: "packages"; proxyURL: string };
/** "indexeddb": the home persists under `name`; by default it is committed
 * after each REPL command (OSC 133;D), "manual" leaves that to fs.flush(). */
export type Home = { kind: "memory" } | { kind: "indexeddb"; name: string; flush?: "prompt" | "manual" };
/** Contents of a guest file. Strings and byte arrays are copied by the
 * message to the worker; a Blob is passed by reference and a ReadableStream is
 * transferred, so large contents never pass through the page's thread. */
export type FileContents = string | Bytes | ArrayBuffer | Blob | ReadableStream<Uint8Array>;
export interface Size { cols: number; rows: number }

export interface Options {
  distribution: DistributionRef;
  mirror?: Mirror;
  /** Extra arguments after the distribution's launch arguments. */
  args?: readonly string[];
  /** Environment variables, applied after the distribution's. */
  env?: Readonly<Record<string, string>>;
  /** Guest files to add (absolute guest paths). */
  files?: Readonly<Record<string, FileContents>>;
  /** Default: an in-memory home, gone when the session ends. */
  home?: Home;
  /** Default: offline. */
  network?: Network;
  /** A terminal of this size (a TTY on standard input and output), or null
   * for pipes. Default: 80×24 when the distribution says it runs in a terminal. */
  terminal?: Size | null;
  /** Turn on the distribution's rich display feature (true, or a channel token). */
  richDisplay?: boolean | string;
  /** Extra retained carrier bytes allowed for a pinned split image on SpiderMonkey. Default 0. */
  imageStagingBytes?: number;
  /** Cache Storage for verified files: default {name: "julia-distribution:" + name, prune: true}. */
  cache?: false | { name?: string; prune?: boolean };
  /** The worker: a module URL, or a factory (bundlers, CSP). Default: worker.mjs next to index.mjs.
   * A factory's worker is trusted application code: it is the session's only peer. */
  worker?: string | URL | (() => Worker);
}

export interface Output { fd: 1 | 2; bytes: Bytes; sequence: number }
/** Decoded bytes. `loaded` includes `cached`, the part that came from storage. `received` is the part that came over
 * the network, by file path. A file whose bytes were lost or did not match goes back to 0 before another attempt. */
export interface Progress {
  phase: "fetch" | "start" | "run";
  loaded: number;
  total: number;
  cached: number;
  received: Record<string, number>;
}
/** Startup milestones, each at most once and in this order. A start that fails reports only those it reached.
 * - "fetch": the descriptor and packaging file are read and the image is about to be requested. `files` are the
 *   packaging file, the image manifest and the image's carriers. Other distribution files that the launch or
 *   `files` option reads are not listed. `stored` says Cache Storage had an entry when startup looked. The entry is
 *   verified on use and downloaded again if bad.
 * - "instantiate": the image is compiled and verified, and its memory is about to be allocated.
 * - "place": the memory exists and the image data is about to be written into it. Unless the image was staged, data
 *   files may still be downloading from "instantiate" on. */
export type StartupStage = { stage: "fetch"; files: { path: string; size: number; stored: boolean }[] }
  | { stage: "instantiate" } | { stage: "place" };
export interface Ready {
  kind: "started";
  times: Record<string, unknown>;
  downloaded: number;
  cached: number;
  persistent: unknown[];
}
export type Exit = { kind: "exit"; code: number } | { kind: "terminated" };
export type End = Exit | { kind: "crash"; error: JuliaError };

export interface Display { mime: string; bytes: Bytes }

export interface Events {
  ready: Ready;
  /** Julia printed a prompt (OSC 133;B, parsed in the worker). */
  prompt: {};
  /** Julia started evaluating an input (OSC 133;C). */
  running: {};
  /** A rich display frame (OSC 5157 of this session's channel), when richDisplay is on; removed from the output. */
  display: Display;
  output: Output;
  progress: Progress;
  stage: StartupStage;
  exit: Exit;
  crash: JuliaError;
  end: End;
}

export interface Stdin {
  /** Strings are encoded in the worker. A byte array is copied by the message
   * unless `transfer` is set (its buffer is then detached); a Blob is read in
   * the worker. */
  write(data: string | Bytes | ArrayBuffer | Blob, options?: { transfer?: boolean }): Promise<void>;
  end(): Promise<void>;
}
export interface TTY extends Stdin {
  resize(size: Size): void;
}
export interface Files {
  /** Waits until the IndexedDB home has committed what Julia wrote. */
  flush(): Promise<void>;
  status(): Promise<unknown[]>;
  /** The persistent home as a tar archive. */
  exportHome(): Promise<Bytes>;
}

export interface Session {
  readonly state: "new" | "booting" | "ready" | "closing" | "ended";
  readonly distribution: Descriptor | null;
  readonly richDisplayChannel?: string | null;
  readonly done: Promise<End>;
  readonly stdin: Stdin;
  readonly tty: TTY;
  readonly fs: Files;
  server(options?: {
    path?: (url: URL) => string;
    socketPath?: (url: URL) => string;
    beforeMessage?: () => Promise<void>;
  }): { fetch: typeof fetch; WebSocket: typeof WebSocket };
  on<K extends keyof Events>(event: K, handler: (value: Events[K]) => void): Stop;
  /** Starts the worker; resolves once Julia runs. Shared by repeated calls. */
  boot(options?: { signal?: AbortSignal }): Promise<Ready>;
  interrupt(): void;
  resize(size: Size): void;
  /** Ends standard input and waits for Julia to exit; terminates after timeoutMs (default 10000). */
  close(options?: { timeoutMs?: number }): Promise<End>;
  /** Stops the worker at once. */
  terminate(): Promise<End>;
}

export declare function createJulia(options: Options): Session;
export declare function describe(distribution: DistributionRef, options?: DescribeOptions): Promise<Descriptor>;
export declare function probe(distribution?: DistributionRef, options?: DescribeOptions): Promise<Support>;

export declare const workerURL: URL;
export declare const VERSION: string;
export declare const DESCRIPTOR_SCHEMA: "julia-distribution/1";
export declare const HOST_CONTRACT: number;
export declare const runtime: { readonly hostContract: number; readonly targets: readonly string[]; readonly version: string };

export interface PrepareOptions {
  distribution?: string
  mirror?: string | URL
  sw?: string | URL
  scope?: "/"
  assets?: "online" | "cache-only"
  signal?: AbortSignal
}
export interface Prepared {
  readonly kind: "prepared"
  readonly descriptor: Descriptor
  readonly pin: Readonly<Required<Pin>>
  readonly options: Readonly<Pick<Options, "distribution" | "mirror" | "cache" | "worker">>
  offlineStatus(options?: { includeLibrarySources?: boolean }): Promise<{ complete: boolean; bytes: number; missing: readonly string[] }>
  saveOffline(options?: { signal?: AbortSignal; includeLibrarySources?: boolean }): Promise<void>
  release(): Promise<void>
}
export interface Running {
  readonly kind: "repl"
  readonly session: Session
  readonly assets: Prepared
}
export type Loaded = Running | Prepared
export declare function prepareDistribution(options?: PrepareOptions): Promise<Prepared>
export declare function loadJulia(options?: PrepareOptions & {
  session?: Omit<Options, "distribution" | "mirror" | "cache" | "worker" | "terminal" | "args">
}): Promise<Running>
