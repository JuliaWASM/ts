# What goes into a browser distribution?

**Source** ([pins.json](pins.json#L2), [build.mjs](build.mjs#L62)) — Start with [JuliaWASM/ts](https://github.com/JuliaWASM/ts). The driver fetches these repositories from `github.com/pankgeorg`. You need no personal fork to build an ordinary project. To change the runtime or a port, change the relevant source and advance its pin, then update the corresponding Julia or host version file and kit contract. The JSON contains full commits. Branch names are informational.

| Component | Commit prefix | Source of the pin |
|---|---|---|
| julia, juliaw-1.14 | 9eceee8f8f | pins.json:3 |
| llvm-project, juliaw-1.14 | 8990a1c271 | deps/llvm.version:28 |
| libuv, juliaw | 4105d79750 | deps/libuv.version:12 |
| wasi-libc, juliaw | 780598b752 | deps/wasi-sdk.version:5 |
| wasi-jll-recipes, main | aea472b323 | deps/wasi-jll-recipes.version:2 |
| Distributed.jl, juliaw | a17a0353a7 | stdlib/Distributed.version:7 |
| Downloads.jl, juliaw | d8b2a1430e | stdlib/Downloads.version:7 |
| LinearAlgebra.jl, juliaw-1.14 | c35f1720f7 | stdlib/LinearAlgebra.version:7 |
| NetworkOptions.jl, juliaw | 45f7a2ddbd | stdlib/NetworkOptions.version:7 |
| Pkg.jl, juliaw-1.14 | 81a509acda | stdlib/Pkg.version:7 |
| julia-wasi-host, main | 96ed334843 | deps/wasi-host.version:2 |
| julia-wasi-notices, main | 79524d0715 | julia-wasi-host/notices.version:2 |

**Source** (Julia `doc/src/devdocs/build/wasi.md:20–58,408–487,491–526,555–581`, `deps/llvm.version:5–14`, [pins.json](pins.json#L89)) — Use Linux, Node 24, GNU Make, Python, Clang/LLVM/LLD and a native Julia with the emitter. Host cross-tools are 23.1.4+2 JLLs. Julia's own native dependencies use +3. Target LLVM uses the separate WASI commit above. Julia Make owns all normal dependency downloads, versions and checksums under `deps/` and `stdlib/`. The target SDK uses the forked libc and LLVM runtimes. Build and install both compiler links to get the image tool.

**Source** (Julia `contrib/wasm-image/prepare-project.jl:58–110`, `project.sh:153–213`) — Provide Project.toml, a locked Manifest.toml, a populated depot and optional preferences and precompile statements. The native preflight checks the Julia patch version, target manifest version, UUIDs, stdlib versions, trees and artifact availability. Matching the native commit avoids stdlib drift. The driver enforces that match in both modes. Use `--only resolve` in a fresh project directory to generate a matching lockfile. The [example preference](example/LocalPreferences.toml) disables the optional DataFrames workload that reaches an unsupported build-time `llvmcall`. The application tool links the project into the runtime and produces a split prefix plus a browser tar and host files.

**Source** ([distribution CLI](../../packages/juliaw/bin/julia-distribution.mjs#L159), [packager](package.mjs#L34)) — The CLI needs a source recipe, notices and a packaging table covering code, data and guest files. Previously the page-specific assembly supplied these carriers. The driver now makes them from the split prefix and uses the kit's existing REPL launch settings with the project's own depot. It omits the page-specific display startup, plotting environment and custom libraries. Those integrations still require separate recipes.

**Source** ([edge planner](../edge/plan.mjs#L31), [runbook](../../docs/R2.md#plan-upload-verify)) — Build and verify a descriptor plus its files. The driver also writes a static mirror and a copy of the kit with the new pin. For the public mirror, review notices, obtain approval, add the exact pin to the enabled catalogue, plan, upload and verify separately. No upload is needed to serve the static tree.
