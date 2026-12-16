# Julia in a web page

Run Julia in a dedicated Web Worker. Send a command, attach a terminal, or build an editor that loads a pinned Julia environment. Computation stays in the tab. A service worker can save the runtime and page for offline use.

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

Install the kit with `npm install @julialang/juliaw` (add `@julialang/repl` for the terminal widget), or unpack a release tarball. The default mirror serves the pinned REPL release. The loopback example server runs the same pages locally. [Package archives](docs/README.md#packages-and-releases) · [Local examples](examples/README.md)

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

The tag above uses the kit's default mirror. To select a mirror explicitly, replace the loader tag with this form. To self-host, publish the pinned descriptor under `v1/releases/` and its files under `v1/sha256/` as described in the runbook. Add your base URL to `mirrors` in `juliaw-site.js` and set `data-mirror` to the same URL. [Self-host a mirror](docs/R2.md#serve-your-own-mirror)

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

Serve the HTML and kit files with `Cache-Control: no-cache` so browsers can revalidate the unversioned paths. Deploy the kit as a unit. Runtime objects use immutable cache headers on the mirror. [Caching and upgrades](docs/README.md#caching-and-storage)

On the first visit, the browser downloads the page and JavaScript kit from your site, plus about 720 MB from the mirror to reach the first prompt. The pinned release has a 40,478-byte descriptor and 722,005,074 bytes of files, including notices. A complete offline save stores 722,045,552 bytes of release data. On later visits with a verified copy in Cache Storage, the same pin starts a fresh Julia session with zero mirror downloads. New or evicted objects are fetched as needed. [Distribution catalogue](distributions/)

Use Chromium or Firefox with WebAssembly JSPI, Memory64 and Table64. Safari support is pending. The loader probes support before fetching the large image files. [Browser compatibility](docs/README.md#browser-compatibility)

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

Copy [repl.html](examples/production/repl.html) and [terminal.mjs](examples/production/terminal.mjs) beside the kit. Copy the matching `@julialang/repl` package's `src/index.mjs` as `repl.mjs`, then copy `lib/xterm.js` and `css/xterm.css` from an installed `@xterm/xterm` package as `xterm.js` and `xterm.css`. Include the terminal asset licence. Open `/lab/repl.html`, type `1+1`, and press Enter. The `data-start="prepare"` tag resolves `window.juliaw` to the prepared distribution so the widget can attach a terminal before it starts Julia.

```html
<script type="module" src="./juliaw.js" data-start="prepare"></script>
```

On `repl.html` add `'sha256-4o5i6sW37oEv9b7Zx5dLeveCOWJShCsUwyS2CbGPJ2w='` to `script-src` for the template's exact inline import map. Add `style-src 'self' 'unsafe-inline'` on that page for xterm's runtime styles. Keep the worker policy above. [REPL adapter](packages/repl/README.md)

To make the widget available offline too, add `repl.html`, `terminal.mjs`, `repl.mjs`, `xterm.js` and `xterm.css` to the same `shell` list after copying them. The save from `/lab/` then covers both pages.

## APIs and distributions

| Goal | Where to start |
| --- | --- |
| Print a result and exit | [Command session](packages/juliaw/README.md#run-a-command) |
| Attach a terminal or run an editor selection | [Terminal and editor](packages/repl/README.md) |
| Save a page for offline use | [Offline setup](packages/juliaw/README.md#offline-use) |
| Open a Pluto notebook | [Notebook loader and distributions](https://github.com/JuliaPluto/plutow) |
| Build, mirror, or verify a distribution | [Distribution format and delivery](docs/README.md) |

## Try the examples locally

Use Node 24 and run `npm ci`. Stage a reviewed Julia REPL image as described in the [R2 runbook](docs/R2.md#stage-the-first-release), then start both loopback servers.

```sh
npm run example -- --stage "$STAGE"
```

Open the printed `production/`, `plain/`, `mirror/`, `offline/` or `command/` route. To run `production/repl.html`, `repl/` or `editor/`, provide an installed [xterm.js](https://github.com/xtermjs/xterm.js) package directory as `--xterm "$XTERM_DIR"`. The [example instructions](examples/README.md) give the expected inputs and steps. The packages and examples include no Julia image carriers.

## Packages and licensing

The two workspaces release together as `@julialang/juliaw` and `@julialang/repl`. For local integration use the workspaces or install both generated tarballs. The [package guide](docs/README.md#packages-and-releases) describes what each tarball contains.

The JavaScript packages and public distributions are MIT licensed. Preserve the [host licence](packages/juliaw/browser/host/LICENSE.md) and each distribution's third-party notices when mirroring. Julia packages, fonts, terminal assets and notebooks retain their own licences.
