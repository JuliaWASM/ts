# Julia browser kit and distribution delivery

`@julialang/juliaw` and `@julialang/repl` are not yet published to npm. Use the workspaces or local tarballs. The default mirror is a placeholder until the Cloudflare Worker on `workers.dev` is deployed. Use the [loopback examples](../examples/README.md) or a configured mirror in the meantime. [R2 runbook](R2.md)

## Browser compatibility

| Environment | Coverage |
| --- | --- |
| Chromium 153, Firefox 161 on aarch64 Linux | Wasm64 REPL on loopback, with JSPI, Memory64 and Table64. The runtime can operate without cross-origin isolation. |
| Safari and mobile browsers | Run `probe` on the actual device. This release has no device results. |
| Node 24 | Distribution CLI, R2 command line and development tools. Browser sessions need a dedicated Web Worker. |
| Wasm32 | Descriptors and host contract support a separate wasm32 image. The shipped REPL pin is wasm64. |

The default image needs JSPI, exception references, SIMD, bulk memory, reference types and tail calls. Serve the kit over HTTPS or loopback HTTP. Serve the dedicated worker and service worker from the page origin. A separate mirror origin needs anonymous CORS. See the [loader guide](../packages/juliaw/README.md) for CSP and first-prompt semantics.

## Caching and storage

The kit's service worker checks the compiled distribution pin and verifies the full size and SHA-256 of every requested object. The worker checks the descriptor and file bytes again before use. The service worker reconstructs single byte-range responses from complete objects. Images use a split code stream and separate initial data and guest files.

List the exact public navigation, scripts and UI resources in the offline shell. Update the shell revision when these inputs change. On an online first visit, call `saveOffline()` and check `offlineStatus()` before depending on a disconnected reload. Both the shell and the distribution must be available. The runtime cache can be evicted by the browser. Guest homes use a separate IndexedDB store when enabled.

An online session can continue with verified bytes if it runs out of storage. `saveOffline()` reports incomplete saves. A cache-only session rejects missing or corrupt bytes. The mirror controls runtime downloads and the guest package policy controls package requests.

For upgrades, deploy the complete kit and its reviewed release pin together. The old service worker can finish active sessions. Close its tabs before opening a page that needs the new revision. Roll back by redeploying a previously reviewed kit and retaining its immutable objects. Version 0.1.0 retains verified objects and the revisioned shells in origin Cache Storage. Automated pin updates, old-release garbage collection, and integration into an existing service worker are future work.

## Distribution format

A source recipe declares guest launch settings, target features, startup inputs and required notices. The Node CLI reads the staged image packaging table, checks carrier and payload digests, and generates a descriptor. The [source schema](../packages/juliaw/schema/distribution-source.schema.json) and [descriptor schema](../packages/juliaw/schema/distribution.schema.json) describe their formats. A pin identifies the exact descriptor by URL, byte length and SHA-256.

The [distribution catalogue](../distributions/) contains only recipes, descriptors and pins. Pluto Welcome and Plant growth remain unavailable via the mirror until their frontend, depot and notebook transports pass kit integration. Large objects live separately under the content-addressed keys in the [R2 runbook](R2.md).

## Packages and releases

`@julialang/juliaw` exports the direct session API, browser kit APIs, `./worker`, `./descriptor`, `./osc`, the opt-in `./script` types and the distribution CLI. `@julialang/repl` adds terminal attachment and uses the matching core package as a peer. Install xterm.js separately if your app uses it.

Run `npm ci`, `npm test`, `npm run test:types`, `npm run test:pack`, `npm run check:host` and `npm run check:distributions` from the workspace. Test the full image on loopback using [the example instructions](../examples/README.md). Build tarballs with `npm pack --workspace @julialang/juliaw --workspace @julialang/repl`. Verify the archive contents, new kit pin and receipt before releasing both packages together.

The host snapshot licence, origin and file hashes are under [browser/host](../packages/juliaw/browser/host/). `node tools/host-sync.mjs --from "$PUBLIC_HOST_CHECKOUT" --julia "$JULIA_CHECKOUT"` compares the checked-in closure to the recorded public Git objects. Update the closure and host contract together if the ABI changes.
