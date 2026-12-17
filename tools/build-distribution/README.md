# Build a browser distribution from a locked project

**Before you start** — The measured Example, JSON3 and DataFrames bake used a [custom Node 24 with a higher memory limit](#node-used-for-the-application-bake) and [cached inputs including five repacked archives](#network-and-caches). The full cold download path, this bake on stock Node and x86_64 are untested. With a matching installed JIT, [source mode](#reuse-a-build) skips the bake and loads packages in the browser.

Start at the root of this checkout. Substitute a trusted directory containing `Project.toml` and a v2 `Manifest.toml` for [example](example/Project.toml). The example contains Example, JSON3 and DataFrames. Keep its [LocalPreferences.toml](example/LocalPreferences.toml) alongside the two input files. The default command bakes the direct dependencies into Julia's system image. Budget several hours for a first build. Use the higher-limit executable as `node` below to give the bake the same memory ceiling.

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

`--only resolve` runs native Pkg.resolve with the selected depot and writes `./project/Manifest.toml`. It refuses an existing lockfile. Resolution can download packages, run package build scripts and change package versions. Review and commit the new lockfile. Ordinary builds instantiate the supplied lockfile in a temporary directory, reject changes and keep the original files untouched. A failed first stdlib check leaves the workdir available for a corrected input.

## Build host

Use 64-bit GNU/Linux with Git, curl, GNU tar and coreutils, bash, util-linux, GNU Make ≥4.3, GCC/G++, gfortran, Perl, Python ≥3.11, CMake ≥3.23, Ninja and the [Julia build prerequisites](https://github.com/pankgeorg/julia/blob/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022/doc/src/devdocs/build/build.md). Use Node 24 with JSPI, Memory64 and Table64. The reference host used Node 24.22.1 on aarch64. The x86_64 glibc downloads are pinned but untested. No npm install is needed. Check namespace support with `unshare --user --map-current-user --net true`.

**Estimate** — Use four CPUs, at least 32 GiB RAM and 65 GiB free for a cold build. Keep 10+ GiB scratch available during image generation. See [per-step checks](#disk-and-ram-checks). Use a writable, executable filesystem with hard links and a work path without spaces. The tool uses `make -j4`. Stock Node caps a wasm64 guest at 16 GiB. If stage 5 runs out of memory, reduce the project or workload, or run the driver with a higher-limit Node and enough RAM. The producer configuration omits its memory maximum. The browser still has its own limits.

## Steps and reuse

[build.mjs](build.mjs) runs these functions in order. Pass `--only STEP` for one or `--from STEP` to continue through the remaining steps. Repeat project and option arguments. `--only clone`, `--only toolchain`, `--only native`, `--only sdk` and `--only wasm` can run without a project. Earlier step outputs must exist. After an interrupted build, rerun with the same workdir. Make reuses completed targets. Image and distribution steps publish directories by rename. Use a dedicated workdir that you own. Keep managed paths free of symlinks to other work and keep inputs, the depot and tool paths stable. Use one writer per workdir.

**Resuming a project** — The driver records hashes of the TOMLs, patches in application order and optional precompile, workload and notice files, plus the release identity, Julia pin, mode and prefix path in `inputs.json`. It checks the staged project and the image's embedded TOMLs, including whether preferences are present. The image, pack, build and mirror steps each save a `STEP.receipt.json` beside their output, binding the SHA-256 of that record to a digest of the output tree. Replays reread those files before using them. A local receipt detects accidental changes. It assumes a trusted workdir.

If inputs changed, a receipt is missing (including workdirs from older versions), or an output was interrupted between publication and recording, use a fresh workdir and [reuse the installed tools](#reuse-a-build). Keep the complete sequence of outputs when resuming. For example, to continue packaging, repeat the original project and flags with `--from pack`. A standalone `--only upload` without a project checks the staged project and locked receipts. Supply the original project and flags to compare external inputs too.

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

The table reports the earlier baked run before output receipts. A separate packaging check with receipts used an existing REPL split image and a stub producer. It verified 32 files (709,208,155 bytes) in 10.76 s from pack through mirror. A repeated `--from pack` took 5.20 s including rereading retained outputs. Changing only Manifest.toml stopped the replay before packing.

**Measured** with the one-tag kit in loopback Chromium 153. The installed verifier reported all direct dependencies resident. Before the first import, `Base.in_sysimage` and `Base.maybe_root_module` confirmed all three packages. The first `using DataFrames` took 20.3–20.4 ms in two traced runs. Julia recorded zero source includes through `DataFrame(a=1:3)`. The result was a three-row Int64 column. The JIT can still compile new specializations. The verified descriptor lists 14 files totaling 700,044,168 bytes. Before distribution, review the project notices and the warning about Parsers calling `Base.PCRE.PCRE_LIB`.

## Disk and RAM checks

[The preflight](resources.mjs) prints required and available GiB just before the selected work. These are **estimates** for the example, with disk measured as additional free space. They are floors for starting a step. Larger projects can exceed them.

| Step | Disk GiB | RAM GiB |
|---|---:|---:|
| Fetch sources / extract toolchain | 1 / 4 | 0.5 / 1 |
| Native build | 6 | 8 |
| Resolve or instantiate | 0.5 | 1 |
| SDK | 3 | 2 |
| WASI build | 28 | 16 |
| Bake / source mode | 10 / 2 | 14 / 2 |
| Pack | 1 | 2 |
| Build or mirror | 0.1 | 1 |
| Verify or plan upload | 0 | 1 |

A workload adds the size of the application tools to the disk check. Patches add the size of the depot's packages directory. The driver uses available blocks on the work filesystem and sets `TMPDIR` there. An explicit `--depot` gets its own check. On Linux it considers host `MemAvailable`, the process limit and visible cgroup v2 limits including ancestors, allowing for reclaimable inactive file cache. Where those counters are unavailable it uses Node's memory estimate. Concurrent work, quotas and guest limits can still cause failures. Free space, put a fresh `--workdir` on a larger disk or raise the job's RAM limit. Installed prefixes skip the corresponding build checks. Use `--from` to skip earlier Make steps, which can still rebuild targets.

## Node used for the application bake

**Measured** on aarch64 with stock Node v24.22.1 for bootstrap and a custom build of the same version for the application image. Stock V8 refuses a wasm64 maximum above 262,144 pages (16 GiB) and cannot grow an unbounded memory past that point. A separate 24 GiB Julia allocation test hit `OutOfMemoryError()` on stock Node. We did not test this example bake on stock Node. Its peak RSS does not establish its maximum guest address. The DataFrames `llvmcall` error below came from a workload and has a separate workaround.

To reproduce the higher limit, use a separate build directory, GCC 13.3.0, Python 3, Ninja and the [Node build prerequisites](https://github.com/nodejs/node/blob/v24.22.1/BUILDING.md). The following edits are the two changes to V8's page limits in the measured build. This custom runtime exceeds the standard WebAssembly JS API limit. Use it only for trusted build inputs.

```sh
set -eu
curl -fLO https://nodejs.org/dist/v24.22.1/node-v24.22.1.tar.xz
echo '4f5379796280cdaeb0c2f358fd04b6a16cc4fb7dfa83b5a8c91a9d963b435231  node-v24.22.1.tar.xz' | sha256sum -c -
tar -xf node-v24.22.1.tar.xz
cd node-v24.22.1
python3 - <<'PY'
from pathlib import Path
path = Path('deps/v8/src/wasm/wasm-limits.h')
text = path.read_text()
for name in ['kSpecMaxMemory64Pages', 'kV8MaxWasmMemory64Pages']:
    start = text.index('constexpr size_t ' + name + ' =')
    end = text.index('\n', text.index(';', start))
    old = text[start:end]
    assert old.count("262'144") == 1
    text = text[:start] + old.replace("262'144", "2'097'152").replace('16 G', '128 G').replace('16GB', '128GB') + text[end:]
path.write_text(text)
PY
python3 configure.py --ninja
ninja -C out/Release -j4 node
bake_node="$PWD/out/Release/node"
```

The measured Node build took 6,856 s on four CPUs, with an 8.02 GB scope peak. No runtime flag raises stock V8's cap. The driver sets the producer's `WASI_MAX_MEMORY=0` and `WASI_STACK_SIZE=33554432`. The pinned launcher normally supplies `--stack-size=20480 --wasm-stack-switching-stack-size=20480`, reducing both if the host stack limit requires it. The measured bake passed no extra Node flags or GC hints. The 128 GiB limit is an upper bound, independent of available RAM. The browser module keeps its 16 GiB maximum.

Back in the checkout, keep the same shell and use the custom executable for the driver. To use stock Node for the earlier steps as measured, run the following in a fresh workdir.

```sh
tool=tools/build-distribution/build.mjs
project=tools/build-distribution/example
work=/var/tmp/my-julia
for step in clone toolchain native packages sdk wasm
do
  node "$tool" "$project" --workdir "$work" --only "$step" || exit 1
done
"$bake_node" "$tool" "$project" --workdir "$work" --only image &&
  node "$tool" "$project" --workdir "$work" --from pack
```

## Network and caches

**Source** — These are the download origins in this checkout and the [pinned Julia recipes](https://github.com/pankgeorg/julia/tree/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022/deps). A cold run has no recorded network trace. Redirects, Git settings, package servers and project code can add hosts. For restricted networks, populate caches first and enforce isolation externally.

| Step | Where requests can go |
|---|---|
| Prerequisites and clone | Obtain this checkout and the 12 [pinned repositories](pins.json) from `github.com`. The optional Node build above uses `nodejs.org`. System tools come from your OS repositories. |
| Toolchain | GitHub release assets on `github.com` with redirects such as `release-assets.githubusercontent.com` or `objects.githubusercontent.com`. The driver follows redirects, verifies SHA-512 and extracts the four archives for your host. |
| Native, SDK and WASI | Julia's [jldownload](https://github.com/pankgeorg/julia/blob/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022/deps/tools/jldownload) tries `cache.julialang.org` first, follows redirects including cache object storage such as `*.amazonaws.com`, then falls back to the original URL. JLL binaries, metadata, sources and stdlibs use GitHub releases, `raw.githubusercontent.com`, `api.github.com` and `codeload.github.com`. The WASI fork checkouts use local Git URLs from the clone step. |
| Make source downloads | The recipes also reference `curl.haxx.se` for CA certificates, `curl.se` for curl, `gmplib.org` for GMP, `www.mpfr.org` for MPFR and `www.openssl.org` for OpenSSL. The separate LAPACK fallback references `www.netlib.org`. The documentation target also references `www.unicode.org` for Unicode data. Which URLs are reached depends on cache hits, binary availability and selected targets. |
| Resolve and packages | Native Pkg uses `JULIA_PKG_SERVER` (normally `pkg.julialang.org`, regional `*.pkg.julialang.org` and storage such as `storage.julialang.net`). It can fetch Git URLs from the registry or manifest, repository archives and URLs in Artifacts.toml. Resolve can run build scripts with your permissions and network access. The [instantiate step](instantiate.jl) disables registry updates, package builds and auto-precompilation. |
| Image through mirror | Local files. The image tool isolates guest runs with Linux network namespaces. Treat every input as trusted code. The local key listing needs no network. Approved publication is separate and uses the [edge runbook](../../docs/R2.md), Cloudflare services and the specified mirror. |

**Measured, with cached inputs** — Only the Git fetch, selected archive downloads and package preparation exercised public endpoints. The offline build had these inputs.

* The aarch64 cross-tools were preinstalled at 23.1.4+2. The test copied the tools and reused headers and shared libraries, leaving the SDK to build its own builtins. For a new host, let `--only toolchain` populate `downloads/` and extract into `toolchain/`. Reusing an existing toolchain checks versions only.
* Julia's `sources/julia/deps/srccache/` and stdlib metadata were prefilled. The missing Pkg, LinearAlgebra and SparseArrays tarballs came from GitHub codeload and passed Julia's checksums. Host build caches under `deps/host/srccache/` received libuv and utf8proc archives after configuration. Normally Make fetches these using the pinned `.version` files.
* Native libLLVM and LLD 23.1.4+3, CompilerSupportLibraries 1.5.8+0 and LibCURL 8.24.0+0 came from `https://storage.julialang.net/artifact/TREE`. Their aarch64 tree IDs, respectively, were `52203234bd0483ae4f69d79c38475601ee489a99`, `ca196873e437de8d67de3fd50cb5283f1d8d053c`, `3cd2fb12f766ee959993b19d1c546f9b1e3aa868` and `843f72dc4fc848d65a34e836a36fe19f73ba4030`. The run checked extracted trees against each tagged JuliaBinaryWrappers Artifacts.toml. The storage archives have different bytes from the release assets. A temporary checksum wrapper verified their local SHA-512 digests and the locally packed curl below. The driver uses the original Julia checksums.
* Target curl came from [curl-8_24_0](https://github.com/curl/curl/tree/e84766b621302deca6061aa5687a24e73bfaabbe), using `sh scripts/maketgz 8.24.0 only`, `autoreconf -fi` and a locally hashed tar.bz2. For a normal build, let Make fetch the original [curl archive](https://curl.se/download/curl-8.24.0.tar.bz2) and the four GitHub JLL release assets selected by [bb-install.mk](https://github.com/pankgeorg/julia/blob/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022/deps/tools/bb-install.mk). Keep Julia's checksum checks enabled. A repacked archive cannot substitute directly for the original.
* Resolution used a cached General registry snapshot (tree `1800368aba5ee82bb6fef6749bed7b508f17a32e`) and a depot populated from local matching trees and package storage. A new resolve against today's registry may pick different versions. For the example, keep the checked-in Manifest and run `--only packages` online with the pinned native build to populate the depot.

For offline work, keep the complete depot including registries, packages and target artifacts. Pass `--depot DIR` and set `JULIA_PKG_OFFLINE=true`. A package depot alone cannot supply Make downloads or Git repositories. Use the [installed tools](#reuse-a-build) with `--mirrors DIR` pointing to the earlier `sources/`, or retain all build caches. A missing tree or artifact must be fetched before retrying offline.

## Reuse a build

A second project can use the tools in the first workdir, with the original build paths still present. Use the same Node build as for the original bake.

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
* Keep the tool commit, pins, TOMLs, patches, optional workload and generated descriptor digest. Byte identity of independent compiler runs is not guaranteed. Inspect source files, preferences, artifacts, paths and licence coverage before sharing. The default HTML covers the runtime. Supply reviewed combined HTML with `--notices FILE` for the final distribution.

## Serve or plan publication

Keep `app/` beside `v1/` on HTTPS or loopback. Retain the kit licence, notice and host licence in `app/`. The copied kit has its own pin and relative mirror. For a page in `app/`, use the following loader and await `window.juliaw`.

```html
<script type="module" src="./juliaw.js"></script>
```

For a local list of keys run `node tools/build-distribution/build.mjs --workdir /var/tmp/my-julia --only upload --dry-run`. Custom names work on your own static host. The public mirror accepts only an enabled, exact catalogue pin. Its [runbook](../../docs/R2.md) describes review, headers, Wrangler and verification. For an approved release use `--only upload --approved FILE --base URL --dry-run`. Only an explicit `--apply` requests writes. The builder never promotes channels.
