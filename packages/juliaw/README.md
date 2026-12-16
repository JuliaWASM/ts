# @julialang/juliaw

Start Julia in a browser worker. Choose the code and initial filesystem by pinning a distribution. Each session has its own Julia process state, byte streams and guest files.

## Serve the browser kit

`@julialang/juliaw` and `@julialang/repl` are not yet published to npm. Use the local workspace or install the [generated tarballs](../../docs/README.md#packages-and-releases). The kit’s default mirror is a placeholder until the Cloudflare Worker on `workers.dev` is live. Configure a mirror or run the [loopback examples](../../examples/README.md) before trying the tag.

The package ships a `browser/` directory. For a page at `/lab/`, copy the contents beside its `index.html`.

```sh
mkdir -p public/lab
cp -R node_modules/@julialang/juliaw/browser/. public/lab/
```

Serve JavaScript as JavaScript over HTTPS or localhost. Set `Cache-Control: no-cache` on `juliaw-sw.js` and `juliaw-site.js`. Serve the page at the canonical directory URL. The hosted one-tag example is pending deployment. Use this tag once with a configured mirror.

```html
<script type="module" src="./juliaw.js"></script>
```

A subsequent module can await `window.juliaw`. With the defaults it resolves to `{ kind: "repl", session, assets }` at the first prompt. No terminal is inserted. Listen on `window` for `juliaw:progress`, `juliaw:ready` and `juliaw:error`. Their `detail` values are a progress record, the resolved object and a `JuliaError` respectively. Handle the script element’s load error separately if the loader itself is unavailable.

| Attribute | Default | Meaning |
| --- | --- | --- |
| `data-distribution` | `julia-repl` | Name in the kit’s lock file. Each name selects an exact descriptor digest. |
| `data-mirror` | Kit’s configured default, currently a placeholder | Absolute HTTPS directory serving the same content-addressed layout. Local HTTP works on loopback. |
| `data-sw` | `./juliaw-sw.js` | Service worker URL relative to the document. Its directory must contain the page. |
| `data-scope` | Service worker directory | Set `data-scope="/"` explicitly to allow a worker at the origin root. For the API, use `scope: "/"`. |
| `data-start` | `repl` | `prepare` resolves to a `Prepared` handle without starting a session. |
| `data-assets` | `online` | `cache-only` fails on a missing asset without fetching it. |

The kit uses a service worker to verify and save files. A separate dedicated worker runs Julia. Serving the loader from a CDN still requires the worker files on the page’s origin. Use a pinned CDN URL with CORS and keep both workers local. Copy the full kit to your own origin for the tested offline setup. Integration with a pre-existing site service worker is unsupported in 0.1.0. Use a scope that has no other service worker controlling it. The loader refuses conflicting registrations.

With a restrictive CSP allow the worker scripts under `worker-src 'self'`, the loader and `'wasm-unsafe-eval'` under `script-src` where Wasm is compiled, and the mirror under the service worker’s `connect-src`. These unshared images work without cross-origin isolation. Use `probe` with a distribution before assuming engine support.

## Choose a mirror

For a replica, add its base URL to `mirrors` in the kit’s `juliaw-site.js` and select it on the tag. Replace the example address with yours.

```html
<script type="module" src="./juliaw.js"
        data-distribution="julia-repl"
        data-mirror="https://mirror.example.org/julia/"></script>
```

The mirror serves `v1/releases/` descriptors and `v1/sha256/` objects. It allows anonymous CORS reads. The digest stays pinned when you change servers. A missing file or integrity error prevents startup.

The default shell includes the directory's index route and the kit's modules. Add every required CSS, app JS, font and UI asset to `shell` in `juliaw-site.js`. Use exact scope-relative URLs and a new shell revision when they change. Leave personalised or authenticated routes out. The following code runs in a later module after the first online visit.

```js
const loaded = await window.juliaw
const assets = loaded.kind === "prepared" ? loaded : loaded.assets
await assets.saveOffline()
const status = await assets.offlineStatus()
console.log(status.complete, status.bytes, status.missing)
```

Test a normal reload with the network disconnected. Offline startup requires a controlling service worker and the complete saved release. Clearing site data, private browsing or eviction can remove it. Reloading starts a fresh Julia session. An IndexedDB home saves files across sessions. Package downloads have their own policy.

## Run a command

The [command example](../../examples/command/) uses the programmatic API to read a guest file, print `42`, and exit. It registers the kit against the page directory.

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

`prepareDistribution` resolves a pin and checks support. Its options route existing session calls through the service worker. Keep the handle until every session using it ends. `loadJulia()` combines preparation and REPL startup. It returns a `Running` handle. Call `session.close()` and `assets.release()` when finished.

### Direct browser API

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

A descriptor URL alone trusts that server. A trusted descriptor object needs a mirror. A mirror can also be an ordered list or a function receiving a file record and returning a URL, a Response or `null`. The worker verifies file sizes and hashes. The direct cache stores verified files. Offline navigation still needs a page service worker.

`createJulia` is lazy. The [command example](../../examples/command/) uses this API with the packaged service worker. Repeated `boot()` calls share startup and resolve when Julia runs. Subscribe before boot to see early output. `on` returns an unsubscribe function. Use `stdin.write` for input, `tty.resize` for terminal dimensions and `interrupt` for cooperative interruption. A long computation may delay input until Julia yields. `close` ends input and waits up to ten seconds by default. `terminate` stops immediately and can lose unsaved changes. `done` reports exit, termination or crash.

### Files, persistence and packages

Set these options when constructing the session.

```js
const options = {
  home: {kind: "indexeddb", name: "lab-home", flush: "prompt"},
  files: {"/tmp/input.jl": "square(x) = x^2\n"},
  network: {mode: "packages", proxyURL: new URL("/julia-pkg/", location.origin).href}
}
```

`files` supplies startup inputs to the guest. The command example reads such an input. A memory home is the default. Only files under the mounted home persist. One tab at a time can write an IndexedDB home. Inspect `await session.fs.status()`, wait for the command to finish, then `await session.fs.flush()` before leaving. `await session.fs.exportHome()` returns tar bytes for backup.

The guest defaults to offline package mode. Enable the package option only with a configured proxy that serves the registry, package and artifact requests you need. Package availability depends on your proxy and saved depot. Native libraries and external programs require compatible builds or alternatives. Runtime mirrors and package proxies serve different requests.

## Pluto distributions

Pluto Welcome (`pluto-welcome`) and Plant growth (`pluto-plants`) have separate [candidate descriptors](../../distributions/). Both are **not yet served from the mirror**. Launch through the browser kit still needs a matching Pluto frontend, image-keyed depot seeding, notebook server readiness, and loopback HTTP and WebSocket routing. Their catalogue entries remain disabled until these steps pass together in both browsers.

## Node 24 distribution tools

With the package installed, build from a source recipe and the corresponding staged browser image. Keep the output directory separate.

```sh
node_modules/.bin/julia-distribution build source.json --image ./image --out ./dist
node_modules/.bin/julia-distribution verify ./dist
node_modules/.bin/julia-distribution pin ./dist/distribution.json > pin.json
```

Keep the pin in your application and serve the verified directory as a direct mirror. Publish all required notices. The browser session API needs a Web Worker. Node session support through worker threads is a separate proposal.

## Program API proposal

A typed evaluation and call API is future work. The initial REPL images accept terminal input and emit byte streams, prompt markers and optional display frames. A program API needs a distribution declaring `program: 1` and a matching guest bridge. Command sessions with `args: ["-e", "..."]` work today.
