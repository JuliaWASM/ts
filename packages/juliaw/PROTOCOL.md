# Page ⇄ worker messages

`src/index.mjs` (page) and `src/worker.mjs` (worker) exchange structured-clone messages. The protocol is internal to one version of the package: both ends always come from the same copy. Each worker does one job: `describe`, `probe` or `boot`; a second job message is a protocol error.

Both ends check every message on arrival: the `type` must be one the receiver accepts in its table below (an own property, not inherited), and its fields must have the listed shapes. Anything else ends the session with a `protocol` error (the page terminates the worker). Byte arrays from the worker are transferred, not copied.

## Page → worker

| Message | |
|---|---|
| `{type: 'describe', spec, bases, hasHooks}` | Read and check the descriptor. Both metadata requests indicate whether mirror hooks are available without invoking them. Answered by `describe-result` `{descriptor}` or `{error}`. |
| `{type: 'probe', spec or null, bases, hasHooks}` | Check the engine against the descriptor's `requires` (or the host contract's own list when `spec` is null); answered by `probe-result` `{support}` or `{error}`. |
| `{type: 'boot', spec, sources, hooks, options}` | Start once. `spec`: `{kind: 'url', url}`, `{kind: 'pin', url?, size, sha256}` or `{kind: 'object', descriptor}`. `sources`: `[{kind: 'base', url}]` (absolute http(s) directories) and `[{kind: 'hook', index, release?}]`, in order. The CDN loader sets `release: true` for whole files without redirects. `hooks`: the number of hook functions. `options`: `args`, `env`, `files` (strings, byte arrays, Blobs, transferred streams), `home`, `network`, `terminal`, `richDisplay`, `imageStagingBytes`, `cache`. The worker reads the descriptor, validates it and derives the launch configuration itself. |
| `{type: 'cancel'}` | Abort a start in progress. |
| `{type: 'input', data}` / `{type: 'eof'}` | Standard input: a string (encoded here), a `Uint8Array` or a `Blob` (read here, in order). Queued until Julia runs: at most 4096 messages and 64 MiB. |
| `{type: 'interrupt'}` | Deliver an interrupt at Julia's next wait. |
| `{type: 'resize', cols, rows}` | Terminal size (SIGWINCH); integers 1–10000. |
| `{type: 'store', op: 'flush' or 'status' or 'export', id}` | Persistent home operations. |
| `{type: 'resolve-result', id, url}` or `{…, stream}` or `{…, skip: true}` or `{…, error}` | Answer to a `resolve` (a mirror hook); exactly one of the four. A URL must be http(s). |

## Worker → page

| Message | |
|---|---|
| `{type: 'loaded'}` | The worker's modules loaded. |
| `{type: 'described', descriptor, richDisplay}` | The checked descriptor and the rich display channel (or null). |
| `{type: 'progress', phase, loaded, total, cached, received}` | At most every 100 ms while fetching. Decoded bytes; `received` maps a file's path to its bytes from the network. |
| `{type: 'stage', stage: 'fetch', files}` | Once, after the descriptor and packaging file are read and before the image is requested. `files`: `[{path, size, stored}]` for the packaging file, the image manifest and the carriers, not for other distribution files the launch reads. `stored`: Cache Storage had an entry when startup looked (not verified yet). |
| `{type: 'stage', stage: 'instantiate'}` | Once, when the image is compiled and verified and its memory is about to be allocated. |
| `{type: 'stage', stage: 'place'}` | Once, when the memory exists and image data is about to be written into it. Data may still be downloading unless the image was staged. |
| `{type: 'resolve', id, index, file}` | Ask mirror hook `index` for `file` (`{path, size, sha256, role}`). |
| `{type: 'started', times, downloaded, cached, persistent}` | Julia runs (first suspension). |
| `{type: 'out', fd, bytes, sequence}` | Output of fd 1 or 2, in order, with this session's rich display frames removed. |
| `{type: 'prompt'}` / `{type: 'running'}` | OSC 133;B / OSC 133;C seen, sent after the `out` that carried it. |
| `{type: 'display', mime, bytes}` | A complete rich display frame. |
| `{type: 'store', id, result}` / `{type: 'store', id, error}` | |
| `{type: 'exit', code}` | Julia exited (including 130 after a second interrupt). |
| `{type: 'crash', error}` | `{code, message, stage, …}`: a start failure, a trap (the host's recorded failure), a protocol error, or a failed final commit of the home. |

Exactly one of `exit` or `crash` ends a session; the page then terminates the worker. A worker `error` event (a script that failed to load, an engine abort) is a `crash` with code `worker`. Every terminal path (exit, crash, `terminate()`, `close()`, an aborted signal) also settles a pending `boot()`.

## Server protocol 1

A descriptor declaring `protocols.server = 1` and `features.server = {port, page}` enables
`session.server()` after boot. The server program and environment come from `launch`.
The adapter waits for its own readiness signal before connecting. The worker accepts
`{type: 'loopback', id, op, ...}` only during a running server session and limits
connects to the descriptor port. The host relay in `browser/host/loopback.mjs`
validates each stream's connect, data, ack, end and close messages. Invalid streams
can be refused or ignored independently. Session termination disposes all streams.

The page receives a fetch function for buffered HTTP/1.1 requests and a WebSocket
constructor for text and binary messages. Both reach the same in-worker virtual
listener. No native socket opens. The adapter decides which URLs to route.
`path(url)` defaults to pathname plus query. `socketPath(url)` defaults to `path`.
`beforeMessage()` can await a filesystem flush before delivering each socket
message in order. Subprotocol negotiation, extensions, streaming HTTP responses,
redirect handling and TLS are outside this protocol.

The browser types describe the calling conventions. The bridge implements a
subset for trusted guest servers. Each fetch opens one connection, sends
`Connection: close` and buffers the reply until EOF. Cancellation rejects with
the signal reason. Short Content-Length bodies and incomplete chunk framing
reject with TypeError. HEAD and bodyless statuses need no payload. Trailers
are consumed and discarded. There is no browser cookie jar or automatic
content decoding. A socket needs a 101 response to open. Closing during
connection cancels the upgrade and produces an unclean close with code 1006.
The bridge does not validate Sec-WebSocket-Accept or negotiate protocols.
