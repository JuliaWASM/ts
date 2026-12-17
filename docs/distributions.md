# Choose and build a Julia distribution

A **distribution** is a particular Julia runtime with starting files, package environments and launch settings. The npm kit loads it. The mirror stores its files. The browser runs each session in a separate worker.

## Choose a distribution

For a command, editor or terminal use `julia-repl`, the default. After [copying the kit](hosting.md), use this tag for a session without a visible terminal.

```html
<script type="module" src="./juliaw.js" data-distribution="julia-repl"></script>
```

Wait for `window.juliaw` in the next module. To attach a terminal before startup, add `data-start="prepare"` and follow the [widget example](hosting.md#add-a-repl-widget). Use [`createJulia` with `-e`](api.md#run-a-command) for a one-shot command.

### Pluto notebooks

For reactive notebooks see [JuliaPluto/plutow](https://github.com/JuliaPluto/plutow) and `@plutojl/pluto`. Welcome (`pluto-welcome`) introduces editable cells. Plant growth (`pluto-plants`) uses DataFrames, PlutoUI and PlutoPlotly for a table and plot. The [original candidate descriptors](https://github.com/JuliaWASM/ts/tree/5e2561f/distributions) were disabled. The notebook kit has its own [catalogue](https://github.com/JuliaPluto/plutow/blob/main/distributions/catalogue.json) with new pins.

The separate notebook kit uses `pluto.js`. Select one tag on a standalone page generated with `pluto-site`. On a first Chromium visit, budget about 987 MB from the mirror for Welcome or 990 MB for Plant growth.

```html
<script type="module" src="./pluto.js" data-distribution="pluto-welcome"></script>
```

```html
<script type="module" src="./pluto.js" data-distribution="pluto-plants"></script>
```

The notebook loader seeds Julia’s package directory (the depot) for the image, starts the notebook server, waits for readiness, routes HTTP and WebSocket traffic within the page and loads the matching frontend. Both pins passed loopback checks in Chromium and Firefox. For this preview, use a mirror verified against the notebook catalogue.

## What the REPL contains

The [descriptor](../distributions/julia-repl/distribution.json) records Julia **1.14.0-beta2**, target `wasm64-wasip1` and host contract 1. The [pin](../distributions/julia-repl/pin.json) selects `2026.12.16-rc1`.

- **Revise 3.18.0** comes from the image project at `/depot/environments/image`. Try [editing a method between prompts](../packages/repl/README.md#plot-and-edit).
- **Plots 1.41.10** and **GR 0.73.27** come from `/opt/plots/environments/plots`. The [launch recipe](../distributions/julia-repl/source.json) puts this environment first on the load path and selects `@v#.#` as the project.
- [Every package and version](packages.md) appears under its own manifest. The full standard library profile is a separate build input. It includes REPL, InteractiveUtils, Test, Pkg, LinearAlgebra and the [other standard libraries and wrappers](https://github.com/pankgeorg/julia/blob/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022/contrib/wasm-image/stdlib-full.txt).

| Budget | What it counts |
| --- | --- |
| About 720 MB | First visit to first prompt, from the mirror. The site also serves the page and JavaScript. |
| 722,005,074 bytes | 33 files including `THIRD-PARTY-NOTICES.html`. The largest is `img/code-00.wasm` at 33,554,395 bytes. The guest filesystem has 5,817 files. |
| 40,478 bytes | The descriptor itself. |
| 722,045,552 bytes | Complete offline release, excluding the site’s shell. |
| 7,735 initial pages (506,920,960 bytes), 262,144 maximum (16 GiB) | WebAssembly linear memory limits from the descriptor. Browser and worker overhead are additional. |

In fresh Chromium and Firefox profiles, the production example transferred 720,255,751 bytes in 32 mirror GETs through its first calculation. A warm reload made zero mirror requests.

Check [browser support](README.md#browser-compatibility) before deploying. A verified cached copy can start a fresh session with no mirror requests. [Offline save and updates](offline.md) · [Home files, package proxy and native library limitations](api.md#files-persistence-and-packages)

## Build the image

The [build tool](../tools/build-distribution/README.md) runs every step below from a locked project: `node tools/build-distribution/build.mjs PROJECT --workdir DIR`.

An **image** contains Julia’s compiled code and initial state. The browser host implements the WebAssembly System Interface (WASI) and Julia-specific operations. The build guest produces the target heap and bitcode together. The native `julia-image` build tool checks their identity and target layout, then emits and verifies objects. The JavaScript distribution CLI packages the resulting browser files.

### Source revisions

| Component | Source |
| --- | --- |
| Julia | [`pankgeorg/julia`, `juliaw-1.14`](https://github.com/pankgeorg/julia/tree/juliaw-1.14) from [`release-1.14` at `1eaa2a1bb5`](https://github.com/JuliaLang/julia/commit/1eaa2a1bb5a304a54f0d28704fe9af6eadc8cbf9), revision [`9eceee8f8fdeb61f3dc6cb905e7703e265bc8022`](https://github.com/pankgeorg/julia/tree/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022) |
| JavaScript WASI host | [`pankgeorg/julia-wasi-host` at `96ed33484389f603e2a3dc02f9bd06860627a6d0`](https://github.com/pankgeorg/julia-wasi-host/tree/96ed33484389f603e2a3dc02f9bd06860627a6d0) · [snapshot and contract hashes](../packages/juliaw/browser/host/HOST.json) |
| LLVM for WASI | [`pankgeorg/llvm-project` at `8990a1c271e718af201e266f831151fe16be0df9`](https://github.com/pankgeorg/llvm-project/tree/8990a1c271e718af201e266f831151fe16be0df9) |
| Pkg | [`pankgeorg/Pkg.jl` at `81a509acdabacad7aeff3f80120fcbd199dd30bb`](https://github.com/pankgeorg/Pkg.jl/tree/81a509acdabacad7aeff3f80120fcbd199dd30bb) |
| LinearAlgebra | [`pankgeorg/LinearAlgebra.jl` at `c35f1720f7a3f10f2cfe3a99324572da43d5c7b6`](https://github.com/pankgeorg/LinearAlgebra.jl/tree/c35f1720f7a3f10f2cfe3a99324572da43d5c7b6) |

The public branch name for the three WASI forks is `juliaw-1.14`. Use the exact revisions above for this build. The descriptor’s Julia branch field records the build checkout name `repl-revise`. Its commit matches the Julia revision above.

### From Julia source to the REPL

Follow the [WASI build guide](https://github.com/pankgeorg/julia/blob/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022/doc/src/devdocs/build/wasi.md) for a matching compiler-enabled toolchain. The [image tool guide](https://github.com/pankgeorg/julia/blob/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022/contrib/julia-image.md) describes the host tool and these build goals. Each stage uses the previous stage to produce the next image.

| Stage | Goal | What it adds |
| --- | --- | --- |
| 0 | `julia-wasm-seed` | Interpret `Base_compiler.jl` to bootstrap the Compiler definitions. |
| 1 | `julia-wasm-lowered` | Compile generic entries from lowered Julia methods. |
| 2 | `julia-wasm-kernel` | Compile the methods reached by inference from the kernel roots. |
| 3 | `julia-wasm-compiler` | Extend inferred compilation to eligible specializations. |
| 4 | `julia-wasm-base` | Build Base and frontend entry points. |
| 5 | `julia-wasm-image` | Load selected standard libraries. A project build includes project dependencies and the dependencies and extensions their imports load. |

For the REPL project, start with `Project.toml` (Revise), its resolved manifest and preferences, the Revise workload and `precompile.jl`. The [recipe directory](../distributions/julia-repl/) also identifies the distribution inputs. Set `PREFIX` to a dedicated compiler-enabled image tools installation prepared for the target graphics libraries, `JULIA_TREE` to the matching Julia checkout and `OUT` to a new output directory. Supply an offline depot with the locked dependencies. The Plots manifest uses relative paths, so the guest depot needs the matching package trees. The setup script modifies that installation.

```sh
bash distributions/julia-repl/image.sh "$PREFIX" "$JULIA_TREE" "$OUT"
```

The recipe prepares a launcher and invokes `julia-wasm-repl-image` with `--compiler=yes --browser --precompile`. The distribution also needs the separate Plots environment, adapted Plots, GR and GR_jll sources, fonts, split code, initial data and guest filesystem, `packaging.json`, `repl-display.jl` and third-party notices. Site assembly must normalize build paths and pack the Julia share tree, graphics libraries and guest files. The [image script](../distributions/julia-repl/image.sh) stops before site assembly. Supply the site packer, adapted dependencies and toolchain separately. The browser build splits code from initial memory data. The packer places these and the guest filesystem in WebAssembly carriers. `packaging.json` indexes byte ranges and the image manifest describes memory initialization.

## Node 24 distribution tools

The builder command is `julia-distribution`. It supports server recipes from 0.2.0. Starting in 0.2.1, `npx @julialang/juliaw` launches the [terminal REPL](../packages/juliaw/README.md#run-julia-in-your-terminal). For a **new** distribution, install `@julialang/juliaw` and supply the matching staged image and source recipe. Keep the output directory separate. To reproduce the existing REPL **use its [original producer](R2.md#stage-the-first-release)**.

```sh
node_modules/.bin/julia-distribution build source.json --image ./image --out ./dist
node_modules/.bin/julia-distribution verify ./dist
node_modules/.bin/julia-distribution pin ./dist/distribution.json > pin.json
```

The [source recipe](../packages/juliaw/schema/distribution-source.schema.json) declares launch settings, target features, startup inputs and required notices. The CLI reads the staged packaging table, checks hashes for each file carrying image bytes and for the payload ranges inside it, and generates a [descriptor](../packages/juliaw/schema/distribution.schema.json) that lists the files, sizes and hashes.

The CLI’s `pin` command gives a direct-directory pin with `url: "distribution.json"`. Keep it in the application and serve the verified directory with its relative files for the [direct API](api.md#direct-browser-api). Publish all required notices. Browser sessions need a Web Worker. Node sessions using worker threads remain a proposal.

## Pin a release

The kit uses a **catalogue pin** with a version and a content-addressed URL. The URL includes the descriptor’s SHA-256. The mirror serves files under `v1/sha256/<sha256>.<ext>` and the descriptor under `v1/releases/<name>/<version>/<descriptor-sha256>/distribution.json`. Local requests under `_juliaw/assets/` map to the immutable keys. The service worker verifies decoded bytes against the installed pin on download and on cache hits, and discards corrupt entries. The kit chooses its bundled pin independently of the stable channel.

To select a reviewed release of `julia-repl` in your deployed copy of `juliaw-site.js`, replace the final `export { catalogue };` with the following code. Keep the existing import and other exports. This example uses the current pin. To upgrade, replace **all four fields** with the newer release’s reviewed catalogue pin.

```js
const pin = {
  version: '2026.12.16-rc1',
  url: 'v1/releases/julia-repl/2026.12.16-rc1/6874fbd3b04882cc0a4d66e1fdc2d5f8aba5d61e783881fbfa4fdb34e592a5cc/distribution.json',
  size: 40478,
  sha256: '6874fbd3b04882cc0a4d66e1fdc2d5f8aba5d61e783881fbfa4fdb34e592a5cc'
}
const releases = { ...catalogue, 'julia-repl': { status: 'available', pin } }
export { releases as catalogue }
```

Verify the release on your [mirror](hosting.md#choose-a-mirror) before deploying. For a different distribution name, change the catalogue key, matching descriptor path and tag together. Check the launch protocol and host contract. Bump `shellRevision` and [deploy the kit as a unit](offline.md#deploy-an-update). To switch mirrors for the same release keep the pin intact.

The JavaScript packages and public distributions use the MIT licence. Preserve the [host licence](../packages/juliaw/browser/host/LICENSE.md) and third-party notices. Packages, fonts, terminal assets and notebooks retain their own licences. [Publish or verify mirror objects](R2.md)

## Server distributions in 0.2.0

The 0.2.0 kit adds `server: 1` to the version 1 schemas while keeping host contract 1 and existing REPL pins. Use a matching CLI and runtime. The following fragment illustrates a source recipe for an application with its own UI.

```json
{
  "launch": {
    "args": ["/julia/bin/julia", "/srv/start.jl"],
    "env": { "PORT": "8080" },
    "home": { "path": "/user", "temporary": "/tmp", "seed": "/depot" },
    "terminal": false
  },
  "protocols": { "server": 1 },
  "features": { "server": { "port": 8080, "page": "index.html", "assets": ["app.mjs", "fonts"] } }
}
```

The CLI takes `--frontend DIR` for the page, assets and notices, defaulting to the image directory. Supply files or flat directories. The descriptor records the port and page and pins each frontend file with role `frontend`. Use the [supported extensions](../packages/juliaw/browser/src/edge-layout.mjs). An optional seed requires a temporary mount. With an IndexedDB home the host stages the seed under `.image-<code-sha256>` and links the guest path to it. A memory home reads the image files directly.

For a server named `demo`, install its reviewed catalogue pin under the key `demo` in `juliaw-site.js`. For example, use the [pin configuration above](#pin-a-release) with `const releases = { ...catalogue, demo: { status: "available", pin } }` and a pin whose URL starts with `v1/releases/demo/`. Set `defaultMirror` to the mirror serving those bytes, include it in `mirrors` and update `shellRevision`.

Call `const assets = await prepareDistribution({ distribution: "demo" })`, create the session with `createJulia({ ...assets.options, home: { kind: "indexeddb", name: "demo" } })` and subscribe to the application’s readiness signal before booting. After boot and readiness, `session.server()` provides buffered HTTP and WebSocket access to the guest port. Resolve frontend files against `assets.options.mirror`. The application adapter owns rendering and routing. See the [worker protocol](../packages/juliaw/PROTOCOL.md#server-protocol-1).
