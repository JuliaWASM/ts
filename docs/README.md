# Julia browser kit

[Start with a CDN tag](../README.md#your-web-page), [choose your site](sites.md) or [self-host](hosting.md). Install both packages with `npm install @julialang/juliaw @julialang/repl` for a terminal. The kit uses `https://wasm-dist.julialang.workers.dev/` by default.

| I want to… | Guide |
| --- | --- |
| Choose Julia packages and inspect the build | [Distributions](distributions.md) · [REPL package versions](packages.md) |
| Start, control or close Julia | [API reference](api.md) · [Terminal and editor](../packages/repl/README.md) |
| Deploy a page | **[Security](security.md)** · [Website and mirror setup](hosting.md) |
| Save files or reload offline | [Offline use, storage and updates](offline.md) |
| Work from source or tarballs | [Contributing and releases](contributing.md) · [Loopback examples](../examples/README.md) |
| Publish or verify mirror objects | [R2 runbook](R2.md) |

## Browser compatibility

| Environment | Coverage |
| --- | --- |
| Chromium 153, Firefox 161 on aarch64 Linux | Wasm64 REPL on loopback, with JSPI, Memory64 and Table64. The runtime can operate without cross-origin isolation. |
| Safari | Support is pending. |
| Mobile browsers | Run `probe` on the actual device. |
| Node 24 | Distribution CLI, R2 command line and development tools. Browser sessions need a dedicated Web Worker. |
| Wasm32 | Descriptors and host contract support a separate wasm32 image. The shipped REPL pin is wasm64. |

For these images we recommend a desktop with at least 8 GB of RAM and several GB of free memory and storage.

JSPI (JavaScript Promise Integration) lets WebAssembly suspend for asynchronous work. Memory64 and Table64 support 64-bit addressing of memory and tables. The default image also needs exception references, SIMD, bulk memory, reference types and tail calls. The kit uses Web Crypto and Web Workers. The loader checks support before fetching the large image files.

Use HTTPS or loopback HTTP. Only the self-hosted mode needs a same-origin service worker. A separate mirror origin needs anonymous CORS. [Security and headers](security.md) · [When is Julia ready?](api.md#when-is-julia-ready)


## Licences

The JavaScript packages use the [MIT licence](../LICENSE.md). Preserve the [browser host licence](../packages/juliaw/browser/host/LICENSE.md), [notices](../packages/juliaw/NOTICE.md) and each distribution’s third-party notices when mirroring. Julia packages, fonts, terminal assets and notebooks retain their own licences.
