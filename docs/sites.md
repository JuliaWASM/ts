# Add Julia to your site

Use **CDN mode** to add Julia without copying files. Use **self-hosting** for offline visits. Both need HTTPS or loopback HTTP, a [supported browser](README.md#browser-compatibility) and room for about 720 MB of downloads. No COOP or COEP headers are required. The [CSP settings](security.md#content-security-policy) below apply to every platform.

## Plain HTML

Save the [complete example](../README.md#your-web-page) as `index.html`. Run `python3 -m http.server 8000 --bind 127.0.0.1` in that directory and open `http://127.0.0.1:8000/`. A double-clicked file lacks a web origin. For a page you already have, insert just the `output` element and both scripts, once, in order. The first script alone starts a session without a visible terminal.

A script from a different origin uses a Web Worker and downloads Julia directly from the mirror. Cache Storage on your site keeps verified files between visits if the browser allows it. A reload starts a fresh Julia session. The page and modules can still need the network, even on an immediate reload. Closing a tab loses the default in-memory home. A [persistent IndexedDB home](api.md#files-persistence-and-packages) also works with CDN modules when you opt in through the API. For offline navigation and `saveOffline()`, [self-host](hosting.md) instead.

### Choose a CDN

Use **jsDelivr npm** for the example. CDN mode starts with 0.2.2. The `@0.2` range follows patch releases. For Subresource Integrity (`integrity=`), use an exact version, the matching hash and `crossorigin="anonymous"`. That hash covers the entry script only.

| Source | Script address |
| --- | --- |
| jsDelivr npm | `https://cdn.jsdelivr.net/npm/@julialang/juliaw@0.2/browser/juliaw.js` |
| unpkg | `https://unpkg.com/@julialang/juliaw@0.2.2/browser/juliaw.js` |
| jsDelivr GitHub | `https://cdn.jsdelivr.net/gh/JuliaWASM/ts@v0.2.2/packages/juliaw/browser/juliaw.js` |

The unpkg minor range redirects to an exact release. The exact address saves a request. The GitHub address requires a matching Git tag. Keep all module URLs on the same release. Allow the chosen CDN in `script-src` and `connect-src`, the mirror in `connect-src`, `blob:` and the CDN in `worker-src` and `'wasm-unsafe-eval'` in `script-src`. Authorize inline modules and import maps with hashes or nonces. [Full policies](security.md#content-security-policy)

## Terminal widget

Save this as `index.html` in place of the result example. Type `1+1` at the prompt. The import map lets the terminal adapter find Julia. The loader prepares the files and `startRepl` starts the one session attached to xterm.js.

```html
<!doctype html>
<meta charset="utf-8">
<title>Julia terminal</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/css/xterm.css">
<p id="result">Starting Julia…</p>
<div id="terminal"></div>
<script src="https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/lib/xterm.js"></script>
<script type="importmap">
{"imports":{"@julialang/juliaw":"https://cdn.jsdelivr.net/npm/@julialang/juliaw@0.2/browser/src/index.mjs"}}
</script>
<script type="module" src="https://cdn.jsdelivr.net/npm/@julialang/juliaw@0.2/browser/juliaw.js" data-start="prepare"></script>
<script type="module">
  import { startRepl } from "https://cdn.jsdelivr.net/npm/@julialang/repl@0.2/src/index.mjs"
  const result = document.querySelector("#result")
  try {
    const term = new Terminal()
    term.open(document.querySelector("#terminal"))
    await startRepl(term, (await window.juliaw).options)
    result.textContent = "Ready"
    term.focus()
  } catch (error) {
    result.textContent = error.message
  }
</script>
```

For npm run `npm install @julialang/juliaw @julialang/repl @xterm/xterm` and follow the [widget copy steps](hosting.md#add-a-repl-widget). Serve the xterm stylesheet and allow its [runtime styles](security.md#terminal-template).

## Vite

**Vanilla, CDN.** Use the [plain HTML](#plain-html) as the project’s `index.html`. Add `vite-ignore` to **both** module tags (`<script vite-ignore type="module" …>`) so the build keeps them in order. Otherwise the app can run before `window.juliaw` exists. Run `npx vite build --base=/demo/` and serve `dist/` under `/demo/` (use `--base=/` at the root). Vite leaves the external loader on the CDN.

**Vanilla, npm.** Copy both workers and their dependencies into the project’s public directory.

```sh
npm install @julialang/juliaw
mkdir -p public
cp -R node_modules/@julialang/juliaw/browser/. public/
cp node_modules/@julialang/juliaw/LICENSE.md node_modules/@julialang/juliaw/NOTICE.md public/
```

Put `<meta charset="utf-8"><output id="result">Starting Julia…</output><script type="module" src="/main.js"></script>` in the project’s `index.html` and save this as `main.js`.

```js
import { loadJulia } from "@julialang/juliaw"

const result = document.querySelector("#result")
try {
  const { session } = await loadJulia()
  result.textContent = "Julia " + session.distribution.julia.version + " is ready"
} catch (error) {
  result.textContent = error.message
}
```

Build with `npx vite build --base=/lab/` and mount `dist/` at `/lab/`. Use the directory URL with its trailing slash. The page loads the worker tree by URL, so bundling the import alone is insufficient. Leave out the automatic tag. At the origin root, use `--base=/` and `loadJulia({ scope: "/" })` only if you intend to control the entire site.

**React, npm.** Use the same public files and base. In `src/App.jsx` render the client component below, dropping the first line and replacing the remote import with `import("@julialang/juliaw")`. Start on a button click to avoid duplicate development mounts.

## Next.js

Use CDN mode on the client so the export needs no worker files. In an App Router project, put `export default { output: "export" }` in `next.config.mjs`. Keep your root layout, or create `app/layout.jsx` with `export default function Layout({children}) { return <html><body>{children}</body></html> }`. Save this as `app/page.jsx`.

```jsx
'use client'
import { useState } from "react"

export default function Page() {
  const [status, setStatus] = useState("Start Julia")
  async function start() {
    setStatus("Starting Julia…")
    try {
      const { loadJulia } = await import(/* webpackIgnore: true */ "https://cdn.jsdelivr.net/npm/@julialang/juliaw@0.2/browser/src/index.mjs")
      const { session } = await loadJulia()
      setStatus("Julia " + session.distribution.julia.version + " is ready")
    } catch (error) {
      setStatus(error.message)
    }
  }
  return <button id="result" onClick={start} disabled={status !== "Start Julia"}>{status}</button>
}
```

Build with `npx next build --webpack` (Next 16) and serve `out/`. The click handler runs only in the browser, so server rendering never imports Julia. For a subdirectory, set `basePath` in the same config before building. Keep the framework’s script permissions alongside the CDN policy. If the component can unmount, retain the returned handle and close the session on navigation.

## Static hosting

Use the [plain HTML file](#plain-html) and **CDN mode** for each. The absolute module address works under project subdirectories. Keep HTTPS enabled. No redirects, server functions or extra headers are needed. If you already set CSP, merge the [CDN directives](security.md#content-security-policy).

| Host | Files and settings |
| --- | --- |
| GitHub Pages | Put `index.html` and an empty `.nojekyll` in `docs/`. Select the branch and `/docs` in Settings → Pages. Open `https://USER.github.io/REPO/`. For a self-hosted copy keep `/REPO/lab/` intact, including `_juliaw` requests under its worker scope. |
| Netlify | Put `index.html` in `public/`. Set publish directory to `public` and leave the build command empty. |
| Cloudflare Pages | Put `index.html` in `public/`. Select no framework, build command `exit 0` and output directory `public`. |
| Vercel | Put `index.html` in `public/`. Select Other, leave the build command empty and set the output directory to `public`. |

For self-hosting put the [npm copy](hosting.md) in a dedicated subdirectory beneath the publish directory. Make sure a fallback route or existing service worker never serves HTML for a `.js` or `.mjs` request.

## Documentation sites and notebooks

Use **CDN mode**. Copy the `<output>` element and both scripts from the [HTML example](../README.md#your-web-page) into a file called `julia.html` or paste those lines directly where indicated. Omit the document title and doctype. Use a single instance per page. The same [HTTPS and CSP rules](security.md#content-security-policy) apply inside a frame. Check that the generated HTML preserves module tags and that the host allows scripts.

| Site | Where to put the HTML |
| --- | --- |
| Documenter.jl | In `docs/src/index.md`, wrap the lines in a fenced block with the info string `@raw html`. |
| Franklin.jl | In `index.md`, put `~~~` on its own line before and after the raw HTML. |
| Jekyll | Save `_includes/julia.html` and insert `{% include julia.html %}` in `index.md` below the front matter. |
| Hugo | Save `layouts/shortcodes/julia.html` and put `{{< julia >}}` in `content/_index.md`. This uses a template without enabling raw HTML globally. |
| Quarto | Save `julia.html` beside `index.qmd`. Add `format: {html: {include-after-body: julia.html}}` to the page YAML. Alternatively paste the lines in a fenced `{=html}` block. |
| WordPress | Paste the lines into a Custom HTML block. Some plans or roles strip scripts. Check the saved page and site CSP. If scripts are filtered, link to the separately hosted example. |
| Observable | In a classic notebook, use ``html`<iframe src="https://example.org/lab/" height="480"></iframe>` `` with the URL of your hosted widget. The parent must allow that frame and the widget must permit framing. Storage can be partitioned or unavailable. |

## Test coverage

The plain page, CDN widget and npm copy ran in Chromium and Firefox against a local CDN and mirror. The vanilla Vite 7 production builds (CDN and npm) ran in Chromium. The React, Next.js, hosting-provider, documentation-site, WordPress and notebook recipes are untested. [Run the browser checks](contributing.md#test-the-cdn-examples)
