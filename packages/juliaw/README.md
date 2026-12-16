# @julialang/juliaw

Start Julia in a browser worker. Choose the code and initial filesystem by pinning a distribution. Each session has its own Julia process state, byte streams and guest files.

## Choose a distribution

A distribution pairs a Julia image with a filesystem and startup instructions. The site pins its descriptor. The browser checks each download and can reuse it across visits.

**Julia REPL** is the default here. The first prompt takes about 720 MB from the mirror. This tag starts the session in a worker. For a visible terminal, [attach the terminal widget](#add-a-repl-widget) with `@julialang/repl`.

```html
<script type="module" src="./juliaw.js" data-distribution="julia-repl"></script>
```

**Pluto notebooks** use the separate [`@plutojl/pluto` kit](https://github.com/JuliaPluto/plutow). Install that package and run `npx pluto-site lab`. In `lab/index.html`, choose one tag. Welcome opens an editable tutorial. Plant growth opens a data analysis with an interactive chart. On a cold Chromium visit, Welcome downloads about 987 MB from the mirror and Plant growth about 990 MB.

```html
<script type="module" src="./pluto.js" data-distribution="pluto-welcome"></script>
```

```html
<script type="module" src="./pluto.js" data-distribution="pluto-plants"></script>
```

Each loader reads its own catalogue. To pin another release, put the reviewed pin in the catalogue exported by your copy of `juliaw-site.js` and change `shellRevision`. See [distribution sources, package versions, mirror layout and pinning](https://github.com/JuliaWASM/ts/blob/main/docs/distributions.md).

## Add Julia to your website

Install the kit with `npm install @julialang/juliaw` (add `@julialang/repl` for the terminal widget), or unpack a release tarball. The default mirror serves the pinned REPL release. The loopback example server runs the same pages locally. [Package archives](https://github.com/JuliaWASM/ts/blob/main/docs/README.md#packages-and-releases) · [Local examples](https://github.com/JuliaWASM/ts/blob/main/examples/README.md)

For a page at `/lab/`, put the entire `browser/` kit beside `index.html`, preserving `src/` and `host/` and the three top-level files `juliaw.js`, `juliaw-sw.js` and `juliaw-site.js`. If the package is installed, copy it into your site's publish directory as follows. In an unpacked npm-format tarball, the source is `package/browser/`. In a GitHub release source tarball, use `packages/juliaw/browser/`.

```sh
mkdir -p public/lab
cp -R node_modules/@julialang/juliaw/browser/. public/lab/
```

Save this as `public/lab/index.html`. Serve it at the directory URL `/lab/`.

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Julia on my website</title>
<pre id="result" role="status">Starting Julia…</pre>
<script type="module" src="./juliaw.js"></script>
<script type="module" src="./main.mjs"></script>
</html>
```

Save this as `public/lab/main.mjs`. The single loader tag starts the pinned REPL without a visible terminal. `window.juliaw` resolves at its first prompt. The page then evaluates `println(1+1)` and displays `2`.

```js
const result = document.querySelector('#result');

try {
  const { session } = await window.juliaw;
  const decoder = new TextDecoder();
  let output = '';
  let running = false;
  const stopRunning = session.on('running', () => { running = true; });
  const stopOutput = session.on('output', ({ fd, bytes }) => {
    if (fd === 1) output += decoder.decode(bytes, { stream: true });
  });
  const stop = session.on('prompt', () => {
    if (!running) return;
    const evaluated = output.split(/\x1b\]133;C(?:\x07|\x1b\\)/).at(-1).split('\x1b]133;D')[0];
    result.textContent = evaluated.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim();
    stopRunning();
    stopOutput();
    stop();
  });
  await session.stdin.write('println(1+1)\r');
} catch (error) {
  result.textContent = error.message;
}
```

The tag above uses the kit's default mirror. To select a mirror explicitly, replace the loader tag with this form. To self-host, publish the pinned descriptor under `v1/releases/` and its files under `v1/sha256/` as described in the runbook. Add your base URL to `mirrors` in `juliaw-site.js` and set `data-mirror` to the same URL. [Self-host a mirror](https://github.com/JuliaWASM/ts/blob/main/docs/R2.md#serve-your-own-mirror)

```html
<script type="module" src="./juliaw.js" data-mirror="https://wasm-dist.julialang.workers.dev/"></script>
```

Serve the page and the full kit on the same origin over HTTPS, with JavaScript MIME types for `.js` and `.mjs`. Loopback HTTP works for local development. At `/lab/`, the service worker defaults to `/lab/` scope. Choose a directory clear of existing service worker control. To serve the page at `/`, put the kit at the origin root and opt in with this loader tag.

```html
<script type="module" src="./juliaw.js" data-scope="/"></script>
```

Send this CSP header on the page and kit responses, including both worker scripts. When selecting a different mirror, allow its origin in `connect-src`.

```http
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' https://wasm-dist.julialang.workers.dev
```

Serve the HTML and kit files with `Cache-Control: no-cache` so browsers can revalidate the unversioned paths. Deploy the kit as a unit. Runtime objects use immutable cache headers on the mirror. [Caching and upgrades](https://github.com/JuliaWASM/ts/blob/main/docs/README.md#caching-and-storage)

On the first visit, the browser downloads the page and JavaScript kit from your site, plus about 720 MB from the mirror to reach the first prompt. The pinned release has a 40,478-byte descriptor and 722,005,074 bytes of files, including notices. A complete offline save stores 722,045,552 bytes of release data. On later visits with a verified copy in Cache Storage, the same pin starts a fresh Julia session with zero mirror downloads. New or evicted objects are fetched as needed. [Distribution catalogue](https://github.com/JuliaWASM/ts/tree/main/distributions)

Use Chromium or Firefox with WebAssembly JSPI, Memory64 and Table64. Safari support is pending. The loader probes support before fetching the large image files. [Browser compatibility](https://github.com/JuliaWASM/ts/blob/main/docs/README.md#browser-compatibility)

### Save this page for offline use

In your copied `juliaw-site.js`, replace the `shellRevision` and `shell` exports with these lines. The empty string caches the directory URL, and `main.mjs` caches the page's evaluation code. Add any other files the page needs by their exact paths relative to the service worker scope. Bump `shellRevision` when you update the page or kit.

```js
export const shellRevision = 'lab-1';
export const shell = ['', ...kitFiles, 'main.mjs'];
```

Open `/lab/` online and wait for `2`. In the browser console, save the release and check its status.

```js
const { assets } = await window.juliaw;
await assets.saveOffline();
console.log(await assets.offlineStatus());
```

Once the status reports `complete: true`, disconnect from the network (or stop both local servers) and reload normally. The page displays `2` again in a fresh Julia session.

### Add a REPL widget

Copy [repl.html](https://github.com/JuliaWASM/ts/blob/main/examples/production/repl.html) and [terminal.mjs](https://github.com/JuliaWASM/ts/blob/main/examples/production/terminal.mjs) beside the kit. Copy the matching `@julialang/repl` package's `src/index.mjs` as `repl.mjs`, then copy `lib/xterm.js` and `css/xterm.css` from an installed `@xterm/xterm` package as `xterm.js` and `xterm.css`. Include the terminal asset licence. Open `/lab/repl.html`, type `1+1`, and press Enter. The `data-start="prepare"` tag resolves `window.juliaw` to the prepared distribution so the widget can attach a terminal before it starts Julia.

```html
<script type="module" src="./juliaw.js" data-start="prepare"></script>
```

On `repl.html` add `'sha256-4o5i6sW37oEv9b7Zx5dLeveCOWJShCsUwyS2CbGPJ2w='` to `script-src` for the template's exact inline import map. Add `style-src 'self' 'unsafe-inline'` on that page for xterm's runtime styles. Keep the worker policy above. [REPL adapter](https://github.com/JuliaWASM/ts/blob/main/packages/repl/README.md)

To make the widget available offline too, add `repl.html`, `terminal.mjs`, `repl.mjs`, `xterm.js` and `xterm.css` to the same `shell` list after copying them. The save from `/lab/` then covers both pages.

## Serve the browser kit

With the default start mode, `window.juliaw` resolves to `{ kind: "repl", session, assets }` at the first prompt. Listen on `window` for `juliaw:progress`, `juliaw:ready` and `juliaw:error`. Their `detail` values are a progress record, the resolved object and a `JuliaError` respectively. Handle the script element's load error separately if the loader itself is unavailable.

| Attribute | Default | Meaning |
| --- | --- | --- |
| `data-distribution` | `julia-repl` | Name in the kit’s lock file. Each name selects an exact descriptor digest. |
| `data-mirror` | `https://wasm-dist.julialang.workers.dev/` | Absolute HTTPS directory serving the same content-addressed layout. Local HTTP works on loopback. |
| `data-sw` | `./juliaw-sw.js` | Service worker URL relative to the document. Its directory must contain the page. |
| `data-scope` | Service worker directory | Use `data-scope="/"` for a worker at the origin root or `scope: "/"` with the API. |
| `data-start` | `repl` | `prepare` resolves to a `Prepared` handle without starting a session. |
| `data-assets` | `online` | `cache-only` fails on a missing asset without fetching it. |

The kit uses a service worker to verify and save files. A separate dedicated worker runs Julia. If you load `juliaw.js` from a CDN, use a pinned URL with CORS and keep the workers on the page origin. Use the full same-origin kit for the offline setup. The loader refuses conflicts with existing service workers. The image works without cross-origin isolation.

## Choose a mirror

Serve the pinned descriptor under `v1/releases/` and the content-addressed objects under `v1/sha256/`, using anonymous CORS for cross-origin reads. Add your base URL to the `mirrors` list in the site's `juliaw-site.js` and select it with `data-mirror` on the tag. You can also set `defaultMirror` to that URL and use the bare tag. Keep the pin unchanged when switching servers. A missing file or integrity error prevents startup. [Self-host a mirror](https://github.com/JuliaWASM/ts/blob/main/docs/R2.md#serve-your-own-mirror)

## Offline use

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

The [command example](https://github.com/JuliaWASM/ts/tree/main/examples/command) uses the programmatic API to read a guest file, print `42`, and exit. It registers the kit against the page directory.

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

`createJulia` is lazy. The [command example](https://github.com/JuliaWASM/ts/tree/main/examples/command) uses this API with the packaged service worker. Repeated `boot()` calls share startup and resolve when Julia runs. Subscribe before boot to see early output. `on` returns an unsubscribe function. Use `stdin.write` for input, `tty.resize` for terminal dimensions and `interrupt` for cooperative interruption. A long computation may delay input until Julia yields. `close` ends input and waits up to ten seconds by default. `terminate` stops immediately and can lose unsaved changes. `done` reports exit, termination or crash.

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
