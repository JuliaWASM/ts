# Julia browser API

Use the [CDN or framework examples](sites.md) to start. For the self-hosted examples, [copy the browser files](hosting.md) beside the page even if a bundler handles your application. Use one startup path per session. Starting the automatic REPL and separately calling `createJulia` starts two sessions.

## When is Julia ready?

| Entry point | What you can do when the promise resolves |
| --- | --- |
| `prepareDistribution()` or tag with `data-start="prepare"` | Use `Prepared.options` to construct a session. Julia has yet to start. |
| `createJulia(options)` then `session.boot()` | Julia is running. Subscribe before boot to catch early output and listen for `prompt` if you need the REPL. |
| `loadJulia()` or default tag | Access `{ kind: "repl", session, assets }` at the first prompt. |
| [`createRepl(options)`](../packages/repl/README.md) then `repl.boot()` | The first `julia>` prompt has arrived. |
| `session.stdin.write(text)` | The session has accepted input. Wait for `running` followed by `prompt` for evaluation to finish. |
| `session.done` | Inspect exit, termination or crash. |

## Serve the browser kit

Use exactly one `juliaw.js` module tag. In a subsequent module await `window.juliaw`. Listen on `window` for `juliaw:progress`, `juliaw:ready` and `juliaw:error`. Their `detail` values are a progress record, the resolved object and a `JuliaError` respectively. Handle the script element’s load error separately if the loader itself is unavailable.

A cross-origin module uses the CDN mode. Its `Prepared.options` include a verified descriptor and a mirror function. Keep these options together. With `const { options } = await prepareDistribution()`, use `describe(options.distribution, options)` or `probe(options.distribution, options)` to check the release without starting Julia. This mode rejects `data-sw`, `data-scope` and `data-assets="cache-only"`. Both `offlineStatus()` and `saveOffline()` reject with `unsupported`. A same-origin module uses the service worker defaults below.

| Attribute | Default | Meaning |
| --- | --- | --- |
| `data-distribution` | `julia-repl` | Name in the kit’s catalogue. Each name selects an exact descriptor digest. |
| `data-mirror` | `https://wasm-dist.julialang.workers.dev/` | Absolute HTTPS directory serving the same content-addressed layout. Local HTTP works on loopback. |
| `data-sw` | `./juliaw-sw.js` | Service worker URL relative to the document. Its directory must contain the page. |
| `data-scope` | Service worker directory | Use `data-scope="/"` for a worker at the origin root or `scope: "/"` with the API. |
| `data-start` | `repl` | `prepare` resolves to a `Prepared` handle without starting a session. |
| `data-assets` | `online` | `cache-only` fails on a missing asset without fetching it. |

[Security and worker scope](security.md) · [Choose a mirror](hosting.md#choose-a-mirror) · [Offline use](offline.md) · [TypeScript definitions](../packages/juliaw/browser/src/index.d.ts) · [Opt-in script types](../packages/juliaw/browser/src/script.d.ts)

## Run a command

The [command example](../examples/command/) uses the programmatic API to read a guest file, print `42` and exit. It registers the kit against the page directory. Use the import below with a bundler. For a plain browser module beside the copied kit import from `"./src/index.mjs"` instead. Omit the automatic loader tag.

```js
import { createJulia, prepareDistribution } from "@julialang/juliaw"

const assets = await prepareDistribution()
const julia = createJulia({
  ...assets.options,
  terminal: null,
  files: { "/tmp/n.txt": "41" },
  args: ["-e", 'println(parse(Int, read("/tmp/n.txt", String)) + 1)']
})
const out = new TextDecoder()
julia.on("output", ({fd, bytes}) => {
  if (fd === 1) console.log(out.decode(bytes, {stream: true}))
})
try {
  await julia.boot()
  const end = await julia.done
  if (end.kind !== "exit" || end.code !== 0) throw Error(end.kind)
} finally {
  await julia.close()
  await assets.release()
}
```

`prepareDistribution` resolves a pin and checks support. In a self-hosted installation its options route session calls through the service worker. Keep the handle until every session using it ends. `loadJulia()` combines preparation and REPL startup. It returns a `Running` handle. Call `session.close()` and `assets.release()` when finished.

Use `terminal: null` for pipes. The `output` event carries byte chunks on file descriptor 1 (stdout) or 2 (stderr). `on` returns an unsubscribe function. Use `error.code` and `error.stage` on a `JuliaError` to distinguish unsupported features, a download failure or a session crash.

## Direct browser API

If you already serve the original distribution directory, skip service worker setup. Supply the descriptor and a directory containing its relative files. Here `pin` is a trusted JSON object shipped with your app, with `url` set to `distribution.json`, its byte `size` and its lowercase hexadecimal `sha256`.

```js
import { createJulia, describe, probe } from "@julialang/juliaw"
import pin from "./pin.json" with { type: "json" }

const mirror = new URL("/images/repl/", location.origin)
const info = await describe(pin, {mirror})
const support = await probe(pin, {mirror})
if (!support.supported) throw Error(support.message ?? "Unsupported engine")
console.log(info.julia.version, info.totalBytes)
const session = createJulia({distribution: pin, mirror})
session.on("prompt", () => console.log("Ready for input"))
await session.boot()
```

When you supply only a descriptor URL, you trust that server. A trusted descriptor object needs a mirror. A mirror can also be an ordered list or a function receiving a file record and returning a URL, a Response or `null`. The worker verifies file sizes and hashes. The direct cache stores verified files. Offline navigation still needs a page service worker.

For a pinned split image, `imageStagingBytes` on `createJulia` or `createRepl` sets the extra memory budget for retained data carriers. The default is zero. On SpiderMonkey, a sufficient budget lets the worker verify and keep those buffers before streaming the last code bytes. The worker holds an exclusive Web Lock during staged startup. If another tab holds the lock or the API is unavailable, the worker streams immediately. Staging can shorten startup for very large modules that trigger repeated garbage collection. Set the budget only for images and devices you have measured. Count the full carrier size for each chunk, including shared carriers each time. Allow additional headroom for compilation, hashing, cache writes and guest memory. Browsers cannot reliably report free memory. Omit the option or set it to zero to stream directly into the instance.

For a progress display, listen to `progress` and `stage` before `boot()`. `progress` counts decoded bytes. `loaded` includes what came from storage (`cached`), and `received` gives the bytes that came over the network for each file. Browsers do not expose compressed bytes while a file arrives, so a page that shows transfer sizes must scale each file by its own compressed size. `stage` marks up to three points, always in this order:

- `fetch` comes after the descriptor and the packaging file are read and before the image is requested. Its `files` are the packaging file, the image manifest and the image's carriers. Distribution files that only your launch options use are not listed. `stored` says that Cache Storage had an entry when startup looked. The entry is checked when it is used, and downloaded again if it is bad.
- `instantiate` comes when the image is compiled and verified, just before its memory is allocated.
- `place` comes when that memory exists, just before the image data is written into it.

While streaming, data files can still be downloading after `instantiate` and `place`. A failed start stops after the last point it reached, and `error.stage` names the step that failed: `fetch` or `verify` for a file, `compile`, `instantiate` or `place` for the image, `start` for preparing the guest's files.

`createJulia` is lazy. The [command example](../examples/command/) uses this API with the packaged service worker. Repeated `boot()` calls share startup and resolve when Julia runs. Subscribe before boot to see early output. `on` returns an unsubscribe function. Use `stdin.write` for input, `tty.resize` for terminal dimensions and `interrupt` for cooperative interruption. A long computation may delay input until Julia yields. `close` ends input and waits up to ten seconds by default. `terminate` stops immediately and can lose unsaved changes. `done` reports exit, termination or crash.

## Files, persistence and packages

Pass the options you need alongside `...assets.options` when constructing a session. The guest is the Julia process inside WebAssembly. A depot is where Julia keeps packages and related files.

```js
const options = {
  home: {kind: "indexeddb", name: "lab-home", flush: "prompt"},
  files: {"/tmp/input.jl": "square(x) = x^2\n"},
  network: {mode: "packages", proxyURL: new URL("/julia-pkg/", location.origin).href}
}
```

`files` supplies startup inputs to the guest. The command example reads such an input. A memory home is the default. Only files under the mounted home persist. One tab at a time can write an IndexedDB home. Inspect `await session.fs.status()`, wait for the command to finish, then `await session.fs.flush()` before leaving. `await session.fs.exportHome()` returns tar bytes for backup.

The guest defaults to offline package mode. Enable the package option only with a configured proxy that serves the registry, package and artifact requests you need. Package availability depends on your proxy and saved depot. Use libraries built for this target. The browser guest cannot run native programs or open arbitrary network sockets. Runtime mirrors and package proxies serve different requests.

Keep personal work under `homedir()`. A second tab may have a read-only snapshot. For a persistent home, `flush: "prompt"` is the default. Choose `"manual"` to manage commits with `fs.flush()`. If a flush fails, keep the session open for export. [Save and close](../packages/repl/README.md#save-and-close)

## Program API proposal

A typed evaluation and call API is future work. The initial REPL images accept terminal input and emit byte streams, prompt markers and optional display frames. A program API needs a distribution declaring `program: 1` and a matching guest bridge. Command sessions with `args: ["-e", "..."]` work today.
