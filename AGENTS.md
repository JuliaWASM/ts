# Working on the browser kit and Node launcher

Use Node 24. From the repository root, install with `npm ci --ignore-scripts`. For a quick manual check, [print 2 from a checkout](README.md#see-julia-print-2). For offline development, use a local stage and the [loopback fixtures](examples/README.md).

## Find the change and its check

| Area | Entry points | Focused check |
| --- | --- | --- |
| Tag, configuration, cached assets | `packages/juliaw/browser/{juliaw.js,juliaw-site.js,juliaw-sw.js}`, `src/{site,kit,kit-files}.mjs` there | `node --test --test-name-pattern='selection' tools/tests/unit.test.mjs`, then `production/` |
| Session, descriptor, worker | `browser/src/{session,descriptor,worker}.mjs`, [protocol](packages/juliaw/PROTOCOL.md), [schemas](packages/juliaw/schema/) | `node --test tools/tests/unit.test.mjs` includes the server descriptor and HTTP/WebSocket echo fixtures. Run `npm run test:types` for declarations. |
| Terminal and displays | `packages/repl/src/`, `examples/repl/`, `examples/editor/` | `npm run test:types`, then the browser fixture with xterm |
| Terminal on Node | `packages/juliaw/bin/juliaw.mjs`, `packages/juliaw/node/`, [CLI usage](packages/juliaw/README.md#run-julia-in-your-terminal) | `npm run test:node`, then `JULIAW_TEST_STAGE="$STAGE" npm run test:node-repl` with Python 3 and a verified stage. |
| Recipe, CLI, pins | `distributions/julia-repl/`, `packages/juliaw/bin/`, `browser/src/catalogue.mjs` | `npm run check:distributions` and `npm run check:host` |
| Mirror and Worker | `tools/edge/`, `browser/src/edge-layout.mjs`, `tools/tests/worker-fixture.mjs` | `npm run test:edge` and `npm run test:worker` |
| Packaging | Both workspace manifests and `tools/tests/pack.mjs` | `npm run test:pack` and `python3 tools/privacy-check.py` |

For edge and Worker coverage, set `JULIAW_TEST_STAGE` to the [verified stage](docs/R2.md#stage-the-first-release) containing `julia-repl/`. Set `JULIAW_MINIFLARE` to the Miniflare 5 module entry. Check skip counts. The Worker test needs both inputs. For browser runs set `JULIAW_PLAYWRIGHT` to Playwright’s module entry or install Playwright locally.

```sh
npm run test:browser -- --stage "$JULIAW_TEST_STAGE" --xterm "$XTERM_DIR" \
  --chromium "$CHROMIUM" --firefox "$FIREFOX"
```

The Node fixture packs and installs the core package offline, runs both bins against a loopback mirror and exercises a pseudo-terminal. Keep the shell alive during signal tests so a terminal hangup cannot hide a surviving runner. With JULIAW_MINIFLARE set it also checks gzip transfers, a hard kill, resume and offline use. Allow 4 GB of temporary space. For manual use from this checkout, run `node packages/juliaw/bin/juliaw.mjs`. Its first launch downloads about 184 MB with gzip or 722 MB without. To test offline, populate `--dir DIR` from a loopback mirror first.

## Release invariants

- Keep `juliaw` as the default bin and `julia-distribution` explicit. Use bin paths without a leading `./`. Keep the Node and browser host hashes at the same revision. The pinned Node files use the portable modules via local re-exports and the network policy in `node/host/instance.mjs`.
- Ship matching workspace versions and an exact core peer. Keep host hashes, ABI, worker protocol, kit file list, types and package contents aligned. Bump the shell revision when its assets change.
- Preserve the exact approved descriptor bytes. The first REPL release used producer 0.1.0. Check the source, descriptor, catalogue, pin, notices and approval together. Keep images and archives out of Git.
- Keep notebook UI and recipes in [plutow](https://github.com/JuliaPluto/plutow). The shared mirror’s Worker allows extra names independently of the bundled REPL catalogue. Follow the [deployment order](docs/R2.md#notebook-release-order).
- Keep package README links usable outside this checkout. See [contributing and releases](docs/contributing.md) and [security](docs/security.md).

## Build a distribution

`tools/build-distribution/` clones the pinned repositories and builds a distribution from a locked project. Its focused tests: `node --test tools/build-distribution/*.test.mjs`. The full build takes hours; see its README before running it.
