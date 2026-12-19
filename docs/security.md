# Security for a Julia page

## Choose the origin and scope

Use HTTPS or loopback HTTP. Julia runs in a dedicated Web Worker. No COOP or COEP headers are required for this release.

For [CDN mode](sites.md), the default version range trusts the provider to serve the entry script. Use the exact tag below to verify it too.

For [self-hosting](hosting.md), serve the page and the full browser directory on one origin. The service worker checks downloads and saves public files. Choose a directory clear of existing service worker control. The loader refuses conflicts. [Root scope requires explicit opt-in](hosting.md#add-julia-to-your-website).

## Verify the CDN code

Replace the loader tag in the [plain HTML example](sites.md#plain-html) with this one for 0.2.4.

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/@julialang/juliaw@0.2.4/browser/juliaw.js"
        integrity="sha256-EDnTVjXKcc1JTznsYtOuMgFP5gQ2sqdWscO3ysQkJz0=" crossorigin="anonymous"></script>
```

The browser checks `juliaw.js` with Subresource Integrity (SRI). That file supplies the integrity hash for `cdn-loader.js`, which includes the release catalogue and the size and SHA-256 of `cdn-worker.mjs`. The loader fetches the worker without credentials or redirects, checks the bytes, then runs those exact bytes as a blob. The worker has no imports. The loader verifies the distribution descriptor and the worker verifies each file by size and SHA-256, including cached bytes.

This chain covers the Julia code loaded by the tag. Your page, separate API imports, xterm.js and the terminal adapter have their own trust requirements. The unpkg entry redirect for `@0.2` is separate from the worker fetch. Use the exact version for SRI.

## Content Security Policy

For the README’s jsDelivr `@0.2` example, put the page code in a separate same-origin module after the loader or add a nonce or hash for each inline script, including import maps. The loader uses `fetch()` to verify the worker, so allow that one file in `connect-src`.

```http
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; worker-src blob:; connect-src 'self' https://wasm-dist.julialang.workers.dev https://cdn.jsdelivr.net/npm/@julialang/juliaw@0.2/browser/cdn-worker.mjs
```

For the exact SRI tag or the GitHub tag, change `@0.2/` in the worker URL to `@0.2.4/`. For unpkg use `https://unpkg.com` in `script-src` and `https://unpkg.com/@julialang/juliaw@0.2.4/browser/cdn-worker.mjs` as the worker URL in `connect-src`.

For the [CDN terminal](sites.md#terminal-widget) add `style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net` for the stylesheet and xterm’s runtime styles.

For the [same-origin example](hosting.md), send this Content Security Policy (CSP) header with the page and kit responses, including both worker scripts. When selecting another mirror, allow its origin in `connect-src`. A separate mirror origin needs anonymous CORS (cross-origin resource sharing).

```http
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' https://wasm-dist.julialang.workers.dev
```

## Terminal template

For [repl.html](../examples/production/repl.html) only, add `'sha256-4o5i6sW37oEv9b7Zx5dLeveCOWJShCsUwyS2CbGPJ2w='` to `script-src` for the template’s exact inline import map. Recompute the hash if those bytes change. Add `style-src 'self' 'unsafe-inline'` on that page for xterm’s runtime styles. Keep the worker policy above.

## Review code and data

- Review the [release pin](distributions.md#pin-a-release), startup code and notices. A bare descriptor URL in the direct API gives that server control of the descriptor. The kit checks the installed pin, object sizes and SHA-256 hashes. Treat a custom worker factory as trusted application code.
- Send only trusted editor input to Julia. Terminal bytes can contain escape sequences. Render SVG and HTML in isolation, use a compatible viewer for Plotly JSON and avoid injecting arbitrary output into the page. [Display example](../packages/repl/README.md#plot-and-edit)
- Keep authenticated and personalised routes out of the [offline shell](offline.md). Enable [package downloads](api.md#files-persistence-and-packages) only with a configured proxy. The runtime mirror and package proxy handle different requests.
