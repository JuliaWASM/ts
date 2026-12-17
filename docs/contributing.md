# Contributing and releases

## Repository map for contributors and agents

Start at the repository root with Node 24 and `npm ci`. For the CI install use `npm ci --ignore-scripts`. To run Julia immediately, use the [hosted-mirror example](../README.md#your-web-page).

| Change | Read first | Focused check |
| --- | --- | --- |
| Script tag, site settings, offline storage | [browser/](../packages/juliaw/browser/) with `juliaw.js`, `juliaw-site.js`, `juliaw-sw.js` and `src/kit.mjs` | `npm run check:host`, then browser fixture |
| Session, worker, descriptor or public types | [src/](../packages/juliaw/browser/src/), [message protocol](../packages/juliaw/PROTOCOL.md), [schemas](../packages/juliaw/schema/) | `npm test` (unit file), `npm run test:types` |
| Terminal attachment | [repl/src/](../packages/repl/src/), [editor](../examples/editor/) | `npm test`, `npm run test:types`, browser fixture with xterm |
| Node launcher and cache | [CLI](../packages/juliaw/bin/juliaw.mjs), [Node runner](../packages/juliaw/node/) | `npm run test:node`, then `JULIAW_TEST_STAGE="$STAGE" npm run test:node-repl` with Python 3 |
| Distribution recipe or pin | [catalogue](../distributions/), [CLI](../packages/juliaw/bin/julia-distribution.mjs), [installed pins](../packages/juliaw/browser/src/catalogue.mjs) | `npm run check:distributions` |
| Mirror layout or Cloudflare Worker | [edge tools](../tools/edge/), [edge layout](../packages/juliaw/browser/src/edge-layout.mjs) | `npm run test:edge`, `npm run test:worker` with inputs below |
| Package exports or contents | [core manifest](../packages/juliaw/package.json), [peer manifest](../packages/repl/package.json), [package fixture](../tools/tests/pack.mjs) | `npm run test:pack`, `python3 tools/privacy-check.py` |

See [npm scripts](../package.json), [test entry points](../tools/tests/) and [CI](../.github/workflows/checks.yml). The stage-dependent edge tests skip without `JULIAW_TEST_STAGE`. The Worker fixture skips without both `JULIAW_TEST_STAGE` (the stage root) and `JULIAW_MINIFLARE` (the Miniflare module entry).

## Test with Julia on loopback

Use a [verified stage matching the installed pin](R2.md#stage-the-first-release). Set `STAGE` to the directory **containing** `julia-repl/`. Start the app and mirror servers.

```sh
npm run example -- --stage "$STAGE"
```

Open the printed `production/`, `plain/`, `mirror/`, `offline/` or `command/` route. Point `XTERM_DIR` to an installed [xterm.js](https://github.com/xtermjs/xterm.js) directory. Append `--xterm "$XTERM_DIR"` for `production/repl.html`, `repl/` and `editor/`. See the [examples and browser fixture](../examples/README.md) for inputs and checks. The packages and examples omit the large Julia image files.

## Keep these parts together

- Ship the page modules, both workers and the host snapshot from the same kit. Update the shell list and revision for changed assets. Keep the page and service worker configurations in sync.
- Review the recipe, generated descriptor, notices, pin, enabled catalogue entry and release approval together. The producer version affects the digest. A release approval must match the installed pin. Keep large files outside the checkout.
- Keep the generic runtime here. The Pluto frontend, notebook recipes and selector belong in [JuliaPluto/plutow](https://github.com/JuliaPluto/plutow).

The host snapshot licence, origin and file hashes are under [browser/host](../packages/juliaw/browser/host/) and [node/host](../packages/juliaw/node/host/). `node tools/host-sync.mjs --from "$PUBLIC_HOST_CHECKOUT" --julia "$JULIA_CHECKOUT"` compares the checked-in host files to the recorded public Git objects. Update the snapshot and host contract together if the ABI changes.

## Packages and releases

Use the workspaces or install both generated tarballs for local integration. The two packages release together.

- `@julialang/juliaw` includes the direct session and browser kit APIs, `./worker`, `./service-worker`, `./descriptor`, `./osc`, opt-in `./script` types, schemas, the `juliaw` launcher, the `julia-distribution` builder, Node and browser hosts, protocol, README, licence and notices.
- `@julialang/repl` includes terminal attachment code, types, README and licence. It requires the exact matching core peer. Install xterm.js separately if your app uses it.

After changing browser code, run `npm run update:cdn`. This builds the standalone worker and loader and updates their hashes in the source files. Copy the printed entry hash to [sites](sites.md#choose-a-cdn) and [security](security.md#verify-the-cdn-code) when it changes. Commit the source and hash changes. The two generated bundles stay out of Git. The core `prepack` script rebuilds them and rejects stale hashes, so leave scripts enabled when packing.

Run the checks in [CI](../.github/workflows/checks.yml) and the [browser fixture](../examples/README.md). From the root build both archives.

```sh
npm pack --workspace @julialang/juliaw --workspace @julialang/repl
```

Verify the archive contents, kit pin, release approval and mirror upload receipt before releasing both packages together. Preserve the [host licence](../packages/juliaw/browser/host/LICENSE.md) and each distribution’s third-party notices. [Mirror promotion and rollback](R2.md#promote-and-roll-back) · [Kit updates](offline.md#deploy-an-update)

## Test the CDN examples

Use the [local distribution stage](R2.md#stage-the-first-release), Playwright for Chromium and browser executables as for `test:browser`. The fixture packs both workspaces, installs them offline and serves the README, CDN modules and mirror from three loopback origins. For the cold start it replaces the default mirror address and the corresponding loader hash. The exact SRI tag runs the original entry, loader and worker against the warm cache with external connections blocked. Optional flags add the widget (`--xterm`, directory containing `xterm.js` and `xterm.css`), Vite 7 (`--vite`, absolute executable path) and a Next 16 static export (`--next`, path to a separate `node_modules` containing Next, React and React DOM). The framework checks use Chromium.

```sh
npm run test:cdn -- --stage "$JULIAW_TEST_STAGE" --chromium "$CHROMIUM" --firefox "$FIREFOX" \
  --xterm "$XTERM_DIR" --vite "$VITE" --next "$NEXT_MODULES"
```
