import type { Descriptor, Feature, JuliaError as JuliaErrorType } from './index.js';
export type { Descriptor };
export declare const DESCRIPTOR_SCHEMA: "julia-distribution/1";
export declare const SOURCE_SCHEMA: "julia-distribution-source/1";
export declare const HOST_CONTRACT: number;
export declare const TARGETS: readonly string[];
export declare const FEATURES: readonly Feature[];
export declare const HOST_REQUIRES: readonly Feature[];
export declare const ROLES: readonly string[];
export declare const JuliaError: typeof JuliaErrorType;
export declare function isRelativePath(path: string): boolean;
/** `path` resolved inside the mirror directory `base`, or null when it would leave it. */
export declare function mirrorURL(base: string | URL, path: string): URL | null;
/** A checked mirror directory URL (http/https, no credentials, query or fragment; trailing "/"). */
export declare function mirrorBase(value: string | URL, base?: string | URL): string;
export declare function validateDescriptor(d: unknown, host?: { contract: number; targets: readonly string[] }): Descriptor;
export declare function checkPackaging(d: Descriptor, packaging: unknown): unknown;
export declare function launchConfig(d: Descriptor, options?: object): {
  args: string[]; env: Record<string, string>; dirs: string[];
  files: ({ path: string; text: string } | { path: string; data: string | Uint8Array | ArrayBuffer | Blob | ReadableStream<Uint8Array> } | { path: string; dist: string })[];
  persist: { path: string; name: string; temporary?: string; seed?: { path: string; name: string } }[];
  terminal: { cols: number; rows: number } | null;
  readOnly: string[]; bundles: { file: string; at: string }[];
  network: { mode: "offline" | "packages"; proxyURL: string | null };
};
export declare function randomToken(): string;
