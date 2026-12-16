# Page ⇄ worker messages

`src/index.mjs` (page) and `src/worker.mjs` (worker) exchange structured-clone messages. The protocol is internal to one version of the package: both ends always come from the same copy. Each worker does one job: `describe`, `probe` or `boot`; a second job message is a protocol error.

Both ends check every message on arrival: the `type` must be one the receiver accepts in its table below (an own property, not inherited), and its fields must have the listed shapes. Anything else ends the session with a `protocol` error (the page terminates the worker). Byte arrays from the worker are transferred, not copied.

## Page → worker

| Message | |
|---|---|
| `{type: 'describe', spec, bases}` | Read and check the descriptor; answered by `describe-result` `{descriptor}` or `{error}`. |
| `{type: 'probe', spec or null, bases}` | Check the engine against the descriptor's `requires` (or the host contract's own list when `spec` is null); answered by `probe-result` `{support}` or `{error}`. |
| `{type: 'boot', spec, sources, hooks, options}` | Start once. `spec`: `{kind: 'url', url}`, `{kind: 'pin', url?, size, sha256}` or `{kind: 'object', descriptor}`. `sources`: `[{kind: 'base', url}]` (absolute http(s) directories) and `[{kind: 'hook', index}]`, in order; `hooks`: the number of hook functions. `options`: `args`, `env`, `files` (strings, byte arrays, Blobs, transferred streams), `home`, `network`, `terminal`, `richDisplay`, `cache`. The worker reads the descriptor, validates it and derives the launch configuration itself. |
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
| `{type: 'progress', phase, loaded, total, cached}` | At most every 100 ms while fetching. |
| `{type: 'resolve', id, index, file}` | Ask mirror hook `index` for `file` (`{path, size, sha256, role}`). |
| `{type: 'started', times, downloaded, cached, persistent}` | Julia runs (first suspension). |
| `{type: 'out', fd, bytes, sequence}` | Output of fd 1 or 2, in order, with this session's rich display frames removed. |
| `{type: 'prompt'}` / `{type: 'running'}` | OSC 133;B / OSC 133;C seen, sent after the `out` that carried it. |
| `{type: 'display', mime, bytes}` | A complete rich display frame. |
| `{type: 'store', id, result}` / `{type: 'store', id, error}` | |
| `{type: 'exit', code}` | Julia exited (including 130 after a second interrupt). |
| `{type: 'crash', error}` | `{code, message, stage, …}`: a start failure, a trap (the host's recorded failure), a protocol error, or a failed final commit of the home. |

Exactly one of `exit` or `crash` ends a session; the page then terminates the worker. A worker `error` event (a script that failed to load, an engine abort) is a `crash` with code `worker`. Every terminal path (exit, crash, `terminate()`, `close()`, an aborted signal) also settles a pending `boot()`.
