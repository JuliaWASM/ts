# Build a browser distribution from a locked project

Start at the root of this checkout. Use a trusted directory containing `Project.toml` and a Julia 1.14.0-beta2 v2 `Manifest.toml`. Try [example](example/Project.toml) for Example, JSON3 and DataFrames.

```sh
node tools/build-distribution/build.mjs tools/build-distribution/example \
  --workdir /var/tmp/my-julia --name my-julia --version 1.0.0
```

Serve the resulting directory locally.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory /var/tmp/my-julia/site
```

Open [the example](http://127.0.0.1:8000/app/). The page prints Julia's version. In its console, run

```js
await (await window.juliaw).session.stdin.write('using DataFrames; DataFrame(a=1:3)\\r')
```

The [current build path](current-path.md) explains the repositories, forks and manual steps behind this command. **Validation scope** — The local end-to-end check used a previously linked, pinned JIT with fresh source packages. It also built the SDK separately. The complete cold build and project-specific stage 5 are untested through this driver. Budget hours for that first command.

## Build host

Use 64-bit GNU/Linux with Git, curl, GNU tar and coreutils, bash, util-linux, GNU Make ≥4.3, GCC/G++, gfortran, Perl, Python ≥3.11, CMake ≥3.23, Ninja and the [Julia build prerequisites](https://github.com/pankgeorg/julia/blob/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022/doc/src/devdocs/build/build.md). Use Node 24 with JSPI, Memory64 and Table64. The reference host used Node 24.22.1 on aarch64. The x86_64 glibc downloads are pinned but untested. No npm install is needed. Check namespace support with `unshare --user --map-current-user --net true`.

**Estimate** — Use four CPUs, at least 32 GiB RAM and 65 GiB free for a cold build. Keep 10+ GiB scratch available during image generation. Use a writable, executable filesystem with hard links and a work path without spaces. The tool uses `make -j4`. Stock Node caps a wasm64 guest at 16 GiB. If stage 5 runs out of memory, reduce the project or workload, or run the driver with a higher-limit Node and enough RAM. The producer configuration omits its memory maximum. The browser still has its own limits.

## Steps and reuse

[build.mjs](build.mjs) runs these functions in order. Pass `--only STEP` for one or `--from STEP` to continue through the remaining steps. Repeat project and option arguments. `--only clone`, `--only toolchain`, `--only native`, `--only sdk` and `--only wasm` can run without a project. Earlier step outputs must exist. After an interrupted build, rerun with the same workdir. Make reuses completed targets. Image and distribution steps publish directories by rename. Use a fresh workdir for changed inputs or pins. Treat published directories as immutable and keep the original depot and tool paths stable.

| Step | Inputs and output below the workdir | Scale on four jobs |
|---|---|---|
| clone | Fetch the 12 exact Git revisions in [pins.json](pins.json) to `sources/`. Check Julia's version files, the host's notice pin and the kit's host metadata. `--mirrors DIR` reads local repositories named by the JSON keys. | Local mirrors, about 20 s and 368 MB |
| toolchain | Fetch SHA-512 checked JuliaBinaryWrappers libLLVM, LLVM, Clang and LLD 23.1.4+2 into `downloads/` and extract into `toolchain/tools/`. | Estimate minutes and several GiB |
| native | Configure `native/`, build Julia and the native `usr/bin/julia-image` emitter from the pinned source. Native dependencies use Julia's own versions and checksums. | Earlier native build about 15 min, allow several GiB |
| sdk | Configure `jit/` and `lean/`. Build wasm64 libc, builtins and C++ runtimes with the in-tree SDK recipe. Stage JLL patches, check host contract and install WASI stdlibs. | SDK about 70 s, 17 MB sysroot and about 0.5 GB including build files |
| wasm | Build target LLVM with WebAssembly codegen, runtime, producer and stages 0–5. Install the JIT in `runtime/`, generate notices and share the producer with the lean build to install both application links under `apps/`. | Earlier builds about 4 h, tens of GiB |
| packages | Copy the TOMLs, including optional `LocalPreferences.toml`, to `project/`. Instantiate into `depot/` for wasm64 WASI without package builds or automatic precompile. `--depot DIR` selects a writable shared package cache. | Warm example under 2 s, 11 MB of selected packages |
| image | Run `apps/bin/julia-wasm-image PROJECT image --compiler=yes --browser`, first with `--check`. The output includes `bin/julia.wasm`, its data manifest and chunks, `share/julia/` and a browser bundle. | Allow 1 h or more for a bake. Source mode about 2–3 s and 717 MB |
| pack | Read the split prefix directly. [package.mjs](package.mjs) checks the split hashes, wraps code, chunks and guest files in wasm custom sections, and writes `packed/{source.json,packaging.json,img/,fs/}` and notices. | About 2 s and 719 MB |
| build | Run `julia-distribution build` and `verify` to create `stage/NAME/distribution.json` and its file set. | About 5 s, 15.5 kB descriptor plus hard links |
| mirror | Verify again and write `site/v1/releases/NAME/VERSION/DIGEST/distribution.json`, `site/v1/sha256/DIGEST.EXT` and `site/app/`. | About 2 s and 720 MB logical, mostly hard links |
| upload | Optional. `--dry-run` lists verified keys locally. The public edge uploader also requires a reviewed pin and catalogue entry. | Local plan about 2 s. No upload measured |

The times above describe earlier builds or the small local example. Neither package resolution nor cold downloads have a fixed duration.

### Reuse a build

A second project can use the tools in the first workdir, with the original build paths still present.

```sh
old=/var/tmp/my-julia
node tools/build-distribution/build.mjs ./project --workdir /var/tmp/another \
  --native "$old/native/usr/bin/julia" --apps "$old/apps" --depot "$old/depot" \
  --notices "$old/runtime/share/julia/THIRD-PARTY-NOTICES.html"
```

For fast **source mode**, replace `--apps "$old/apps"` with `--runtime "$old/runtime"`. This reuses the linked compiler and stdlibs, runs Julia's pinned `prepare-project.jl`, then packages the new environment alongside the runtime. Packages load in the browser. A monolithic prefix goes through `wasm-split-data.py`. A split prefix is also accepted. Use a clean runtime since any already resident modules stay resident. The normal native check requires the pinned commit. Only source mode also accepts the explicit older beta native revision in the pins file. Installed stdlib versions must still match exactly.

### Package-specific inputs and failures

* `--precompile FILE` takes one `precompile(Tuple{...})` per line. `--workload FILE` runs a self-contained Julia script after importing direct dependencies in a temporary copy of the app tools. Both require a bake. Guest paths are isolated. Review skipped signatures in the log.
* `--patches DIR` applies sorted `*.patch` files via `git apply` to a temporary copy of the package cache. Use paths such as `a/packages/Example/SUIr0/src/Example.jl`. This opts into Julia's **unverified** adapted mode for the entire project. Review every mismatched tree and unsupported binding it prints. Keep patches under version control.
* A missing source, wrong stdlib version or path dependency needs a new, compatible lockfile or depot. An unsupported JLL binding needs a WASI artifact and any required native code linked into the module. Check warnings about unlinked calls individually. A GR source patch alone cannot provide the linked libraries or fonts.
* The tool records input hashes in `inputs.json`. Keep the tool commit, pins, TOMLs, patches, optional workload and generated descriptor digest. Byte identity of independent compiler runs is not guaranteed. Inspect source files, preferences, artifacts, paths and licence coverage before sharing. The default HTML covers the runtime. Supply reviewed combined HTML with `--notices FILE` for the final distribution.

## Serve or plan publication

Keep `app/` beside `v1/` on HTTPS or loopback. The copied kit has its own pin and relative mirror. For a page in `app/`, use the following loader and await `window.juliaw`.

```html
<script type="module" src="./juliaw.js"></script>
```

For a local list of keys run `node tools/build-distribution/build.mjs --workdir /var/tmp/my-julia --only upload --dry-run`. Custom names work on your own static host. The public mirror accepts only an enabled, exact catalogue pin. Its [runbook](../../docs/R2.md) describes review, headers, Wrangler and verification. For an approved release use `--only upload --approved FILE --base URL --dry-run`. Only an explicit `--apply` requests writes. The builder never promotes channels.
