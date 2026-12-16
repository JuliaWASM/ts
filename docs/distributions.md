# Julia browser distributions

Choose the **Julia REPL** here for terminal input, command sessions and editor integrations. Choose **[Pluto notebooks](https://github.com/JuliaPluto/plutow)** for a complete reactive editor with its own catalogue and one-tag loader. See [Choose a distribution](../README.md#choose-a-distribution) for all three tags.

## From a tag to a running worker

```html
<script type="module" src="./juliaw.js" data-distribution="julia-repl"></script>
```

Omitting the name selects the same distribution. The page supplies the terminal UI. Follow [the widget example](../README.md#add-a-repl-widget) to attach xterm.js. For a command, use `data-start="prepare"` and pass the resulting options into `createJulia` with `args: ['-e', 'println(42)']`. See [session examples](../packages/juliaw/README.md).

1. A distribution is a [descriptor](../distributions/julia-repl/distribution.json) and every file listed there. The descriptor identifies the Julia build, target, required engine features, launch arguments, environment, filesystem, package inventories and protocols. It records file names, roles, sizes and SHA-256 digests.
2. The site's [catalogue](../packages/juliaw/browser/src/catalogue.mjs) maps names to [pins](../distributions/julia-repl/pin.json). A pin fixes the release version, descriptor URL, exact byte length and SHA-256. Review it like executable code. A mirror cannot select a different build under that pin.
3. The service worker requests `v1/releases/<name>/<version>/<descriptor-sha256>/distribution.json` from the allowlisted mirror, by default `https://wasm-dist.julialang.workers.dev/`. Individual objects use `v1/sha256/<sha256>.<ext>`. Identical objects can be shared. The optional `v1/channels/<name>/stable.json` pointer is mutable.
4. Requests under the local `_juliaw/assets/` namespace map descriptor paths to these keys. Size and SHA-256 checks cover decoded bytes on download and on cache hits. Bad entries are evicted. The Julia worker also checks its inputs. Range requests read from verified complete objects.
5. The kit caches the exact shell URLs listed in `juliaw-site.js`. After startup, call `const { assets } = await window.juliaw`, then `await assets.saveOffline()` and check `(await assets.offlineStatus()).complete`. Include your own page modules and widget files in `shell`. Quota or eviction can leave missing objects. `data-assets="cache-only"` disallows mirror fallback for distribution bytes.

To self-host, use the [mirror runbook](R2.md). Stage the approved bytes under the release name, check the plan with `node tools/edge/index.mjs upload --mode wrangler --dry-run --stage "$STAGE" --approved distributions/release-candidates.json --base "$BASE"`, then upload and verify separately. Serve anonymous CORS GET/HEAD, correct MIME types and immutable identity bytes. Add your directory URL to `mirrors` and select it with `data-mirror`. Keep the site's CSP in sync.

## Where the image comes from

The target is Julia 1.14.0-beta2 for `wasm64-wasip1`. The image reports [Julia commit 9eceee8f8f](https://github.com/pankgeorg/julia/commit/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022), available on [juliaw-1.14](https://github.com/pankgeorg/julia/tree/juliaw-1.14). Its upstream is [JuliaLang/julia release-1.14](https://github.com/JuliaLang/julia/tree/release-1.14) at [1eaa2a1bb5](https://github.com/JuliaLang/julia/commit/1eaa2a1bb5a304a54f0d28704fe9af6eadc8cbf9). Use the commit for identity. The branch string in the image records the build checkout.

The browser runs the [WASI host at 96ed334](https://github.com/pankgeorg/julia-wasi-host/tree/96ed33484389f603e2a3dc02f9bd06860627a6d0). [HOST.json](https://github.com/JuliaWASM/ts/blob/main/packages/juliaw/browser/host/HOST.json) lists the exact JavaScript files, digests and Julia ABI contract. The Julia checkout pins these target dependencies on the respective `juliaw-1.14` branches.

| Fork | WASI revision |
| --- | --- |
| [LLVM](https://github.com/pankgeorg/llvm-project/tree/juliaw-1.14) | [8990a1c271](https://github.com/pankgeorg/llvm-project/commit/8990a1c271e718af201e266f831151fe16be0df9) |
| [Pkg.jl](https://github.com/pankgeorg/Pkg.jl/tree/juliaw-1.14) | [81a509acda](https://github.com/pankgeorg/Pkg.jl/commit/81a509acdabacad7aeff3f80120fcbd199dd30bb) |
| [LinearAlgebra.jl](https://github.com/pankgeorg/LinearAlgebra.jl/tree/juliaw-1.14) | [c35f1720f7](https://github.com/pankgeorg/LinearAlgebra.jl/commit/c35f1720f7a3f10f2cfe3a99324572da43d5c7b6) |

The [image tool guide](https://github.com/pankgeorg/julia/blob/9eceee8f8fdeb61f3dc6cb905e7703e265bc8022/contrib/julia-image.md) covers the host emitter, WASI toolchain and build goals. A guest produces the target heap and bitcode together. The host tool `julia-image` checks their identity and target layout, emits objects and verifies the link inputs. Each linked producer builds the next stage.

| Stage | What it adds |
| --- | --- |
| 0 · Seed | Initial Compiler and partial Base |
| 1 · Lowered | Boxed entries from lowered methods |
| 2 · Kernel | Inferred code reachable from selected kernel methods |
| 3 · Compiler | Broader compiled method specializations |
| 4 · Base | Full Base and frontend entry points |
| 5 · Standard libraries | Selected resident stdlibs |
| Application | Locked project, trusted workload and precompile requests, linked with the compiler enabled |

The browser build splits code from initial memory data. Site assembly packs these and the guest filesystem into WebAssembly carrier files. `packaging.json` indexes the byte ranges and the image manifest describes memory initialization. The distribution CLI checks these finished inputs and records what to fetch and how to launch it.

## Build the REPL distribution

The [recipe directory](../distributions/julia-repl/) contains the Revise project and manifest, preferences, workload and precompile list, plus the separate Plots environment. The Plots manifest uses relative package paths. Supply those exact source trees in the guest depot. A manifest entry alone does not ensure every native dependency works in a browser.

With a disposable compiler-enabled image tools prefix prepared for the target graphics libraries, the matching Julia checkout and an offline depot containing the locked dependencies, run the following from the repository root. The setup script installs an application launcher in that prefix.

```sh
bash distributions/julia-repl/image.sh "$PREFIX" "$JULIA_SOURCE" "$OUTPUT"
```

The raw browser output still needs site assembly. Include the Julia share tree, the plots depot and compatible GR libraries and fonts, normalize build paths, split the guest files, supply `repl-display.jl`, and assemble the notices. The recipe documents image inputs and invocation. It does not vendor the toolchain, adapted dependencies or site packer. With the assembled image in `$IMAGE`, build and verify a new descriptor.

```sh
node packages/juliaw/bin/julia-distribution.mjs build distributions/julia-repl/source.json --image "$IMAGE" --out "$STAGE/julia-repl"
node packages/juliaw/bin/julia-distribution.mjs verify "$STAGE/julia-repl"
```

The existing pin records producer 0.1.0. Version 0.2.0 writes its own producer version, so even unchanged carriers give a new descriptor digest. To stage the existing release, use its exact checked-in descriptor with matching files and run verify. Never overwrite an immutable release.

## Server distributions in 0.2.0

The additive `server: 1` protocol extends [source schema 1](../packages/juliaw/schema/distribution-source.schema.json) and [descriptor schema 1](../packages/juliaw/schema/distribution.schema.json) while preserving REPL pins and host contract 1. This fragment belongs in a source recipe.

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

Pass `--frontend DIR` to build for the page, assets and notices. It defaults to the image directory. Assets are files or flat directories. The descriptor retains the page and port, with each frontend file individually pinned under role `frontend`. Use the MIME extensions in [edge-layout.mjs](../packages/juliaw/browser/src/edge-layout.mjs). An optional home seed requires a temporary mount. With an IndexedDB home the host stages that guest directory once under `.image-<code-sha256>` in the home and symlinks the guest path to it. A memory home uses the image files directly.

Use `prepareDistribution`, then `createJulia({ ...assets.options, home: { kind: 'indexeddb', name: 'demo' } })`. Listen for the application's readiness signal and await boot. Use `session.server()` for [guest HTTP and WebSocket](../packages/juliaw/PROTOCOL.md#server-protocol-1) and resolve frontend paths against `assets.options.mirror`. The adapter owns page rendering and routing. A server distribution needs its own adapter.

## Upgrade or roll back a site

Review a published `pin.json` from the distribution maintainer. Copy its contents into a module named `pin.mjs` beside `juliaw-site.js`, prefixed by `export default `. Add `'pin.mjs'` to the existing `shell` list. Remove the old catalogue import and re-export in `juliaw-site.js` and use this code, keeping the other exports and changing `shellRevision` to a new value.

```js
import { catalogue as bundled } from './src/catalogue.mjs'
import pin from './pin.mjs'

export const catalogue = {
  ...bundled,
  [defaultDistribution]: { status: 'available', pin }
}
```

Place the declaration **after** the existing `defaultDistribution` declaration. To pin a different name, replace the computed key with that exact release name. A custom distribution also needs a compatible launcher. Install the matching kit, page and pin together, with revalidation for the unversioned scripts. Close old tabs so the new service worker can take control. Keep the previous kit, pin and immutable objects for rollback. Changing a channel pointer alone leaves installed pins unchanged.

## Storage, sessions and limits

Serve one complete kit under its own HTTPS directory with no other controlling service worker. Loopback HTTP works during development. Open the directory URL. Use `data-scope="/"` only for an intentional origin-wide installation. Chromium 153 and Firefox 161 on aarch64 Linux support these images. Safari and mobile devices are unverified. The browser needs JSPI, memory64, table64, exception references, tail calls, SIMD, bulk memory, reference types, workers and Web Crypto. Cross-origin isolation is unnecessary for these unshared images. Allow several GB of free RAM and storage. Use a desktop with at least 8 GB of RAM. Initial linear memory excludes compilation, caches and application growth.

Every reload starts a fresh Julia worker. A persistent IndexedDB home keeps files, independently of the verified object cache. One tab at a time can write it. Await `session.fs.flush()` after writes and back up with `session.fs.exportHome()`. Packages in the image work offline subject to target support. New packages need locally available dependencies or an explicitly configured compatible package proxy for registries, packages and artifacts. The distribution mirror serves a different purpose. Native binaries, external processes and arbitrary network sockets are unavailable. A cached distribution does not guarantee availability of later package downloads.

## Release inventory

In fresh profiles, the production example transferred 720,255,751 bytes from the mirror in 32 GETs through its first calculation on both Chromium and Firefox. The page and JavaScript kit come from the site separately. A warm reload used zero mirror requests.

Sizes in bytes for version `2026.12.16-rc1`. File totals exclude the descriptor. The complete offline size includes it and excludes the site shell and user data.

| Name | Files | Total | Descriptor | Complete offline | Largest file | Initial memory | Guest files |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| [julia-repl](../distributions/julia-repl/distribution.json) | 33 | 722,005,074 | 40,478 | 722,045,552 | `img/code-00.wasm` (33,554,395) | 506,920,960 | 5,817 |

The linear memory limit is 262,144 pages (16 GiB). Actual RAM use varies. The release includes `THIRD-PARTY-NOTICES.html`. Preserve the notices with all mirrored files. The JavaScript kit and Julia use MIT terms. Each dependency retains its own licence.

### Standard libraries

The guest filesystem contains 63 top-level standard library projects, including bundled library wrappers. Versions below come from their Project.toml files. Inclusion describes files on disk and does not guarantee every platform-specific method works.

ArgTools 1.2.0, Artifacts 1.11.0, Base64 1.11.0, CRC32c 1.11.0, CompilerSupportLibraries_jll 1.5.8+0, Dates 1.11.0, DelimitedFiles 1.9.1, Distributed 1.11.0, Downloads 1.7.0, FileWatching 1.11.0, Future 1.11.0, GMP_jll 6.3.0+5, InteractiveUtils 1.11.0, JuliaSyntaxHighlighting 1.13.0, LLD_jll 23.1.4+3, LLVMLibUnwind_jll 19.1.4+1, LazyArtifacts 1.11.0, LibCURL 1.0.0, LibCURL_jll 8.24.0+0, LibGit2 1.11.0, LibGit2_jll 1.9.7+0, LibSSH2_jll 1.11.104+0, LibUV_jll 2.0.1+24, LibUnwind_jll 1.8.3+1, Libdl 1.11.0, LinearAlgebra 1.14.0, Logging 1.11.0, MPFR_jll 4.2.2+2, Markdown 1.11.0, Mmap 1.11.0, MozillaCACerts_jll 2026.12.03, NetworkOptions 1.3.0, OpenBLAS_jll 0.3.34+1, OpenLibm_jll 0.8.8+0, OpenSSL_jll 3.5.10+0, PCRE2_jll 10.49.1+0, Pkg 1.14.0, Printf 1.11.0, Profile 1.11.0, REPL 1.11.0, Random 1.11.0, SHA 1.13.0, Serialization 1.11.0, SharedArrays 1.11.0, Sockets 1.11.0, SparseArrays 1.14.0, Statistics 1.11.5, StyledStrings 1.13.0, SuiteSparse bundled, SuiteSparse_jll 7.14.0+1, TOML 1.0.3, Tar 1.10.0, Test 1.11.0, UUIDs 1.11.0, Unicode 1.11.0, Zlib_jll 1.3.2+0, Zstd_jll 1.6.0+1, dSFMT_jll 2.2.5+2, libLLVM_jll 23.1.4+3, libblastrampoline_jll 5.16.0+0, libpicosat_jll 965.0.3+0, nghttp2_jll 1.70.0+0, p7zip_jll 17.8.5+0.

### Packages by environment

Each column lists versions from the packaged Manifest.toml for that environment. A dash means the package is absent from that manifest. The descriptor also records UUIDs, tree identities or local paths and the hashes of both project files.

| Package | `/depot/environments/image` | `/opt/plots/environments/plots` |
| --- | --- | --- |
| AliasTables | — | 1.1.3 |
| ArgTools | — | 1.2.0 |
| Artifacts | 1.11.0 | 1.11.0 |
| Base64 | 1.11.0 | 1.11.0 |
| Bzip2_jll | — | 1.0.9+0 |
| CRC32c | 1.11.0 | — |
| Cairo_jll | — | 1.18.8+1 |
| CodeTracking | 3.0.2 | — |
| ColorSchemes | — | 3.32.0 |
| ColorTypes | — | 0.12.5 |
| ColorVectorSpace | — | 0.11.3 |
| Colors | — | 0.13.4 |
| Compiler | 0.1.1 | — |
| CompilerSupportLibraries_jll | 1.5.8+0 | 1.5.8+0 |
| Contour | — | 0.6.3 |
| DataAPI | — | 1.16.0 |
| DataStructures | — | 0.19.7 |
| Dates | 1.11.0 | 1.11.0 |
| Dbus_jll | — | 1.16.2+0 |
| DelimitedFiles | — | 1.9.1 |
| DocStringExtensions | — | 0.9.5 |
| Downloads | — | 1.7.0 |
| EpollShim_jll | — | 0.0.20230411+1 |
| Expat_jll | — | 2.10.0+0 |
| FFMPEG | — | 0.4.6 |
| FFMPEG_jll | — | 9.0.2+0 |
| FileWatching | 1.11.0 | 1.11.0 |
| FixedPointNumbers | — | 0.8.6 |
| Fontconfig_jll | — | 2.18.4+0 |
| Format | — | 1.3.7 |
| FreeType2_jll | — | 2.15.0+0 |
| FriBidi_jll | — | 1.0.19+0 |
| GLFW_jll | — | 3.5.1+0 |
| GR | — | 0.73.27 |
| GR_jll | — | 0.73.27+0 |
| GettextRuntime_jll | — | 0.22.4+0 |
| Ghostscript_jll | — | 9.55.1+0 |
| Glib_jll | — | 2.90.1+0 |
| Graphite2_jll | — | 1.3.16+0 |
| HarfBuzz_jll | — | 100.15001.0+0 |
| InteractiveUtils | 1.11.0 | 1.11.0 |
| IrrationalConstants | — | 0.2.7 |
| JLFzf | — | 0.1.11 |
| JLLWrappers | — | 1.8.0 |
| JSON | — | 1.13.4 |
| JpegTurbo_jll | — | 3.2.1+0 |
| JuliaInterpreter | 0.12.4 | — |
| JuliaSyntaxHighlighting | 1.13.0 | 1.13.0 |
| LAME_jll | — | 3.100.3+0 |
| LERC_jll | — | 4.3.0+0 |
| LLVMOpenMP_jll | — | 23.1.1+0 |
| LaTeXStrings | — | 1.4.1 |
| Latexify | — | 0.16.12 |
| LazyJLLWrappers | — | 1.2.7 |
| LibCURL | — | 1.0.0 |
| LibCURL_jll | — | 8.24.0+0 |
| LibGit2 | 1.11.0 | 1.11.0 |
| LibGit2_jll | 1.9.7+0 | 1.9.7+0 |
| LibSSH2_jll | 1.11.104+0 | 1.11.104+0 |
| Libdl | 1.11.0 | 1.11.0 |
| Libffi_jll | — | 3.4.7+0 |
| Libglvnd_jll | — | 1.7.1+1 |
| Libiconv_jll | — | 1.18.1 |
| Libmount_jll | — | 2.42.4+0 |
| Libtiff_jll | — | 4.7.3+0 |
| Libuuid_jll | — | 2.42.4+0 |
| LinearAlgebra | — | 1.14.0 |
| LogExpFunctions | — | 0.3.29 |
| Logging | — | 1.11.0 |
| LoweredCodeUtils | 3.10.3 | — |
| MacroTools | — | 0.5.16 |
| Markdown | 1.11.0 | 1.11.0 |
| Measures | — | 0.3.3 |
| Missings | — | 1.2.1 |
| Mmap | — | 1.11.0 |
| MozillaCACerts_jll | — | 2026.12.03 |
| NaNMath | — | 1.1.5 |
| NetworkOptions | 1.3.0 | 1.3.0 |
| Ogg_jll | — | 1.3.6+0 |
| OpenBLAS_jll | — | 0.3.34+1 |
| OpenLibm_jll | — | 0.8.8+0 |
| OpenSSL_jll | 3.5.10+0 | 3.5.10+0 |
| Opus_jll | — | 1.6.1+0 |
| OrderedCollections | 2.0.3 | 1.8.2 |
| PCRE2_jll | 10.49.1+0 | 10.49.1+0 |
| Pango_jll | — | 1.58.2+0 |
| Parsers | — | 2.8.11 |
| Pixman_jll | — | 0.46.4+0 |
| Pkg | — | 1.14.0 |
| PlotThemes | — | 3.3.0 |
| PlotUtils | — | 1.5.1 |
| Plots | — | 1.41.10 |
| PrecompileTools | 1.4.0 | 1.4.0 |
| Preferences | 1.6.1 | 1.6.1 |
| Printf | 1.11.0 | 1.11.0 |
| PtrArrays | — | 1.4.0 |
| Qt6Base_jll | — | 6.10.2+2 |
| Qt6Declarative_jll | — | 6.10.2+2 |
| Qt6ShaderTools_jll | — | 6.10.2+1 |
| Qt6Svg_jll | — | 6.10.2+0 |
| Qt6Wayland_jll | — | 6.10.2+1 |
| REPL | 1.11.0 | 1.11.0 |
| Random | 1.11.0 | 1.11.0 |
| RecipesBase | — | 1.4.0 |
| RecipesPipeline | — | 0.6.12 |
| Reexport | — | 1.2.2 |
| RelocatableFolders | — | 1.0.1 |
| Requires | — | 1.3.1 |
| Revise | 3.18.0 | — |
| SHA | 1.13.0 | 1.13.0 |
| Scratch | — | 1.3.0 |
| Serialization | 1.11.0 | 1.11.0 |
| Showoff | — | 1.1.1 |
| Sockets | 1.11.0 | 1.11.0 |
| SortingAlgorithms | — | 1.2.3 |
| SparseArrays | — | 1.14.0 |
| Statistics | — | 1.11.5 |
| StatsAPI | — | 1.8.0 |
| StatsBase | — | 0.34.13 |
| StructUtils | — | 2.12.1 |
| StyledStrings | 1.13.0 | 1.13.0 |
| SuiteSparse_jll | — | 7.14.0+1 |
| TOML | 1.0.3 | 1.0.3 |
| Tar | — | 1.10.0 |
| TensorCore | — | 0.1.1 |
| Test | — | 1.11.0 |
| UUIDs | 1.11.0 | 1.11.0 |
| Unicode | 1.11.0 | 1.11.0 |
| UnicodeFun | — | 0.4.1 |
| Unzip | — | 0.2.0 |
| Vulkan_Loader_jll | — | 1.3.243+0 |
| Wayland_jll | — | 1.24.0+0 |
| XZ_jll | — | 5.8.4+0 |
| Xorg_libICE_jll | — | 1.1.2+0 |
| Xorg_libSM_jll | — | 1.2.6+0 |
| Xorg_libX11_jll | — | 1.8.14+0 |
| Xorg_libXau_jll | — | 1.0.13+0 |
| Xorg_libXcursor_jll | — | 1.2.4+0 |
| Xorg_libXdmcp_jll | — | 1.1.6+0 |
| Xorg_libXext_jll | — | 1.3.8+0 |
| Xorg_libXfixes_jll | — | 6.0.2+0 |
| Xorg_libXi_jll | — | 1.8.5+0 |
| Xorg_libXinerama_jll | — | 1.1.7+0 |
| Xorg_libXrandr_jll | — | 1.5.6+0 |
| Xorg_libXrender_jll | — | 0.9.13+0 |
| Xorg_libpciaccess_jll | — | 0.19.0+0 |
| Xorg_libxcb_jll | — | 1.17.1+0 |
| Xorg_libxkbfile_jll | — | 1.2.0+0 |
| Xorg_xcb_util_cursor_jll | — | 0.1.6+0 |
| Xorg_xcb_util_image_jll | — | 0.4.1+0 |
| Xorg_xcb_util_jll | — | 0.4.1+0 |
| Xorg_xcb_util_keysyms_jll | — | 0.4.1+0 |
| Xorg_xcb_util_renderutil_jll | — | 0.3.10+0 |
| Xorg_xcb_util_wm_jll | — | 0.4.2+0 |
| Xorg_xkbcomp_jll | — | 1.5.0+0 |
| Xorg_xkeyboard_config_jll | — | 2.48.0+0 |
| Xorg_xtrans_jll | — | 1.6.0+0 |
| Zlib_jll | 1.3.2+0 | 1.3.2+0 |
| Zstd_jll | — | 1.6.0+1 |
| eudev_jll | — | 3.2.14+0 |
| fzf_jll | — | 0.61.1+0 |
| libaom_jll | — | 3.15.3+0 |
| libass_jll | — | 0.17.5+0 |
| libblastrampoline_jll | — | 5.16.0+0 |
| libdecor_jll | — | 0.2.2+0 |
| libdrm_jll | — | 2.4.134+0 |
| libevdev_jll | — | 1.13.4+0 |
| libfdk_aac_jll | — | 2.0.4+0 |
| libinput_jll | — | 1.28.1+0 |
| libpicosat_jll | — | 965.0.3+0 |
| libpng_jll | — | 1.6.59+1 |
| libva_jll | — | 2.24.1+0 |
| libvorbis_jll | — | 1.3.8+0 |
| mtdev_jll | — | 1.1.7+0 |
| nghttp2_jll | — | 1.70.0+0 |
| p7zip_jll | — | 17.8.5+0 |
| x264_jll | — | 10164.0.1+0 |
| x265_jll | — | 4.1.0+0 |
| xkbcommon_jll | — | 1.13.0+0 |
