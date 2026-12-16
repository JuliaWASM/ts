// Terminal stream parsing used by the worker (exported for tests and tools).
export declare class OSCScanner {
  constructor(onOSC: (code: string, payload: string) => boolean | void, options?: { limit?: number });
  push(bytes: Uint8Array): Uint8Array[];
}
export declare const PROMPT_OSC: "133";
export declare const DISPLAY_OSC: "5157";
export declare function displayDecoder(channel: string, publish: (frame: { mime: string; bytes: Uint8Array }) => void): (payload: string) => boolean;
export declare function terminalFilter(options?: { channel?: string | null }): {
  push(bytes: Uint8Array): { bytes: Uint8Array | null; events: ({ mark: string } | { mime: string; bytes: Uint8Array })[] };
};
