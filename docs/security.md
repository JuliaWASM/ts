# Security for a Julia page

## Choose the origin and scope

Use HTTPS or loopback HTTP. Julia runs in a dedicated Web Worker. No COOP or COEP headers are required for this release.

For [CDN mode](sites.md), trust the module provider as you would any script that runs on your site. The entry script starts a worker from a local blob that imports the remote modules. The loader verifies the distribution descriptor by size and SHA-256 and the worker verifies each image file, including cached bytes. These checks cover the distribution. They cannot protect you from a compromised JavaScript loader.

For [self-hosting](hosting.md), serve the page and the full browser directory on one origin. The service worker checks downloads and saves public files. Choose a directory clear of existing service worker control. The loader refuses conflicts. [Root scope requires explicit opt-in](hosting.md#add-julia-to-your-website).

## Content Security Policy

For jsDelivr, start with this policy. Put your page code in a separate same-origin module after the loader or add a nonce or hash for each inline script, including import maps. The worker needs permission for its blob and the CDN module import. Substitute `https://unpkg.com` everywhere if using unpkg.

```http
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; worker-src blob: https://cdn.jsdelivr.net; connect-src 'self' https://cdn.jsdelivr.net https://wasm-dist.julialang.workers.dev
```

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
