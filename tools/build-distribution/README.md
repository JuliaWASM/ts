# Build a browser distribution from a locked project

Start at the root of this checkout. Substitute a trusted directory containing `Project.toml` and a v2 `Manifest.toml` for [example](example/Project.toml). The example contains Example, JSON3 and DataFrames. Keep its [LocalPreferences.toml](example/LocalPreferences.toml) alongside the two input files. The default command bakes the direct dependencies into Julia's system image. Budget several hours for a first build.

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
await (await window.juliaw).session.stdin.write('using DataFrames; DataFrame(a=1:3)\r')
```

The [current build path](current-path.md) explains the repositories, forks and manual steps behind this command.

## Resolve with the exact native Julia

A lockfile can say `1.14.0-beta2` and still pin the wrong standard libraries. For example, an earlier beta bundled CompilerSupportLibraries_jll 1.5.7+0. Commit `9eceee8f8f` bundles 1.5.8+0. The driver checks the native commit and compares the lockfile with that build before starting the WASI bootstrap.

Keep the old lockfile for comparison. To make a new one, put just your Project.toml in a fresh directory, here `./project`. From the checkout root run

```sh
tool=tools/build-distribution/build.mjs
work=/var/tmp/my-julia
node "$tool" --workdir "$work" --only clone
node "$tool" --workdir "$work" --only native
node "$tool" ./project --workdir "$work" --only resolve
# Review the new Manifest.toml and add any required LocalPreferences.toml.
node "$tool" ./project --workdir "$work"
```

`--only resolve` runs native Pkg.resolve with the selected depot and writes `./project/Manifest.toml`. It refuses an existing lockfile. Resolution can download packages, run package build scripts and change package versions. Review and commit the new lockfile. Ordinary builds instantiate the supplied lockfile in a temporary directory, reject changes and keep the original files untouched. A failed stdlib check leaves the workdir available for a corrected input.

## Build host

Use 64-bit GNU/Linux with Git, curl, GNU tar and coreutils, bash, util-linux, GNU Make ≥4.3, GCC/G++, gfortran, Perl, Python ≥3.11, CMake ≥3.23, Ninja and the [Julia build prerequisites](https://github.com/pankgeorg/julia/blob/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022/doc/src/devdocs/build/build.md). Use Node 24 with JSPI, Memory64 and Table64. The reference host used Node 24.22.1 on aarch64. The x86_64 glibc downloads are pinned but untested. No npm install is needed. Check namespace support with `unshare --user --map-current-user --net true`.

**Estimate** — Use four CPUs, at least 32 GiB RAM and 65 GiB free for a cold build. Keep 10+ GiB scratch available during image generation. Use a writable, executable filesystem with hard links and a work path without spaces. The tool uses `make -j4`. Stock Node caps a wasm64 guest at 16 GiB. If stage 5 runs out of memory, reduce the project or workload, or run the driver with a higher-limit Node and enough RAM. The producer configuration omits its memory maximum. The browser still has its own limits.

## Steps and reuse

[build.mjs](build.mjs) runs these functions in order. Pass `--only STEP` for one or `--from STEP` to continue through the remaining steps. Repeat project and option arguments. `--only clone`, `--only toolchain`, `--only native`, `--only sdk` and `--only wasm` can run without a project. Earlier step outputs must exist. After an interrupted build, rerun with the same workdir. Make reuses completed targets. Image and distribution steps publish directories by rename. Use a fresh workdir for changed inputs or pins. Treat published directories as immutable and keep the original depot and tool paths stable.

| Step | Inputs and output below the workdir | Scale on four jobs |
|---|---|---|
| clone | Fetch the 12 exact Git revisions in [pins.json](pins.json) to `sources/`. Check Julia's version files, the host's notice pin and the kit's host metadata. `--mirrors DIR` reads local repositories named by the JSON keys. | Public GitHub, 37.03 s and 371 MB |
| toolchain | Fetch SHA-512 checked JuliaBinaryWrappers libLLVM, LLVM, Clang and LLD 23.1.4+2 into `downloads/` and extract into `toolchain/tools/`. | 0.14 s verifying preinstalled tools. Allow several GiB for downloads |
| native | Configure `native/`, build Julia and the native `usr/bin/julia-image` emitter from the pinned source. Native dependencies use Julia's own versions and checksums. | 938.61 s, 1.67 GB with cached inputs |
| packages | Copy the TOMLs, including optional `LocalPreferences.toml`, to `project/`. Instantiate into `depot/` for wasm64 WASI without package builds or automatic precompile. `--depot DIR` selects a writable shared package cache. | Warm example 1.55 s, 11 MB selected. Fresh offline resolve took 2.29 s |
| sdk | Configure `jit/` and `lean/`. Build wasm64 libc, builtins and C++ runtimes with the in-tree SDK recipe. Stage JLL patches, check host contract and install WASI stdlibs. | 73.05 s, 536 MB in jit/ including build files |
| wasm | Build target LLVM with WebAssembly codegen, runtime, producer and stages 0–5. Install the JIT in `runtime/`, generate notices and share the producer with the lean build to install both application links under `apps/`. | 13,698.75 s, 743 MB runtime and 1.47 GB application tools |
| image | Run `apps/bin/julia-wasm-image PROJECT image --compiler=yes --browser`, first with `--check`. The output includes `bin/julia.wasm`, its data manifest and chunks, `share/julia/` and a browser bundle. | 3,232.69 s (54 min), 755 MB including the browser bundle |
| pack | Read the split prefix directly. [package.mjs](package.mjs) checks the split hashes, wraps code, chunks and guest files in wasm custom sections, and writes `packed/{source.json,packaging.json,img/,fs/}` and notices. | 2.28 s and 700 MB |
| build | Run `julia-distribution build` and `verify` to create `stage/NAME/distribution.json` and its file set. | 5.38 s, 12,666-byte descriptor plus hard links |
| mirror | Verify again and write `site/v1/releases/NAME/VERSION/DIGEST/distribution.json`, `site/v1/sha256/DIGEST.EXT` and `site/app/`. | 2.10 s and 701 MB logical, mostly hard links |
| upload | Optional. `--dry-run` lists verified keys locally. The public edge uploader also requires a reviewed pin and catalogue entry. | 1.61 s for a local plan. No upload |

### What was measured

**Measured** on aarch64 Linux using the steps individually with `--only`, four CPUs and a 22 GiB memory limit. GNU time reported peak process RSS of 3.96 GiB for native, 12.49 GiB for wasm and 10.24 GiB for image. The wasm build reached the memory limit including filesystem cache. Scratch sampled every 30 seconds reached 26.57 GB during bootstrap. The installed tools worked after removing the intermediate jit and lean builds. The project bake then used about 5 GB of additional scratch at the highest sample. Keep the larger free-space margin above.

**Measured** with public GitHub clones, cached host tools and a prefilled source cache. The test used the pinned JLL trees from Julia package storage for four native dependencies, and a locally packaged curl 8.24.0 release tag for the target. Stock Node 24.22.1 ran the bootstrap. The application bake used Node 24.22.1 with a higher V8 memory64 limit. Cold dependency downloads, stock Node for this application bake and x86_64 remain untested. The defaults use Julia's regular download recipes.

**Measured** with the one-tag kit in loopback Chromium 153. The installed verifier reported all direct dependencies resident. Before the first import, `Base.in_sysimage` and `Base.maybe_root_module` confirmed all three packages. The first `using DataFrames` took 20.3–20.4 ms in two traced runs. Julia recorded zero source includes through `DataFrame(a=1:3)`. The result was a three-row Int64 column. The JIT can still compile new specializations. The verified descriptor lists 14 files totaling 700,044,168 bytes. Before distribution, review the project notices and the warning about Parsers calling `Base.PCRE.PCRE_LIB`.

### Reuse a build

A second project can use the tools in the first workdir, with the original build paths still present.

```sh
old=/var/tmp/my-julia
node tools/build-distribution/build.mjs ./project --workdir /var/tmp/another \
  --native "$old/native/usr/bin/julia" --apps "$old/apps" --depot "$old/depot" \
  --notices "$old/runtime/share/julia/THIRD-PARTY-NOTICES.html"
```

For fast **source mode**, replace `--apps "$old/apps"` with `--runtime "$old/runtime"`. This reuses the linked compiler and stdlibs, runs Julia's pinned `prepare-project.jl`, then packages the new environment alongside the runtime. Packages load in the browser. A monolithic prefix goes through `wasm-split-data.py`. A split prefix is also accepted. Use a clean runtime since any already resident modules stay resident. Both modes require the native commit in [pins.json](pins.json) and exact bundled stdlib versions.

### Package-specific inputs and failures

The example uses a package preference to skip one optional workload during image generation.

```toml
[DataFrames]
precompile_workload = false
```

DataFrames 1.8.3 runs `rand(20, 2)` during precompilation. The build-time interpreter reaches Random.XoshiroSimd and stops with `llvmcall requires the compiler`. PrecompileTools honors the preference above for DataFrames. This leaves the lockfile and package trees intact and still loads DataFrames into the image. Include the preference in any new project using this combination. After a failed bake, use a fresh workdir with the reuse command above. Look for the first `ERROR:` in the saved `*.guest.log` if the final stack frames omit the cause.

* `--precompile FILE` takes one `precompile(Tuple{...})` per line. `--workload FILE` runs a self-contained Julia script after importing direct dependencies in a temporary copy of the app tools. Both require a bake. Guest paths are isolated. Review skipped signatures in the log.
* `--patches DIR` applies sorted `*.patch` files via `git apply` to a temporary copy of the package cache. Use paths such as `a/packages/Example/SUIr0/src/Example.jl`. This opts into Julia's **unverified** adapted mode for the entire project. Review every mismatched tree and unsupported binding it prints. Keep patches under version control.
* A missing source, wrong stdlib version or path dependency needs a new, compatible lockfile or depot. An unsupported JLL binding needs a WASI artifact and any required native code linked into the module. Check warnings about unlinked calls individually. A GR source patch alone cannot provide the linked libraries or fonts.
* The tool records input hashes in `inputs.json`. Keep the tool commit, pins, TOMLs, patches, optional workload and generated descriptor digest. Byte identity of independent compiler runs is not guaranteed. Inspect source files, preferences, artifacts, paths and licence coverage before sharing. The default HTML covers the runtime. Supply reviewed combined HTML with `--notices FILE` for the final distribution.

## Serve or plan publication

Keep `app/` beside `v1/` on HTTPS or loopback. Retain the kit licence, notice and host licence in `app/`. The copied kit has its own pin and relative mirror. For a page in `app/`, use the following loader and await `window.juliaw`.

```html
<script type="module" src="./juliaw.js"></script>
```

For a local list of keys run `node tools/build-distribution/build.mjs --workdir /var/tmp/my-julia --only upload --dry-run`. Custom names work on your own static host. The public mirror accepts only an enabled, exact catalogue pin. Its [runbook](../../docs/R2.md) describes review, headers, Wrangler and verification. For an approved release use `--only upload --approved FILE --base URL --dry-run`. Only an explicit `--apply` requests writes. The builder never promotes channels.
