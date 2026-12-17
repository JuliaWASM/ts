# Run Julia in your terminal

```sh
npx @julialang/juliaw
```

At the `julia>` prompt, type `1+1` and press Enter to see `2`. Ctrl-C interrupts Julia at its next cooperative wait. Ctrl-D at an empty prompt or `exit()` quits. Julia’s exit status passes through to the shell.

Sending SIGTERM, SIGINT or SIGHUP directly to the launcher ends the session. It forwards the signal to the guest job, allows up to 750 ms for cleanup and exits with status 143, 130 or 129, respectively.

Use Node 24 or later with JSPI, Memory64 and Table64 on a POSIX system with `/bin/sh`. Tested on Linux arm64 with stock Node 24.22.1. Node 22 is unsupported. Node 24 enables these WebAssembly features by default. The launcher sets `--stack-size` and `--wasm-stack-switching-stack-size` automatically, up to 20,480 KiB each depending on the system stack limit.

```sh
echo '1+1' | npx @julialang/juliaw
npx @julialang/juliaw -- -e 'println(VERSION)'
npx @julialang/juliaw --distribution julia-repl --dir "$HOME/.cache/juliaw"
```

- **First run** downloads 722,045,552 bytes from `https://wasm-dist.julialang.workers.dev/`. Allow about 1.5 GB on disk for the cached files and the temporary unpacked image. On Linux arm64 the first prompt took about 6 seconds with a loopback mirror and about 5 seconds from cache. With the npm package already installed and an empty cache, the piped example took 12.2 seconds using the default mirror. Transfer time depends on your connection.
- **Downloads** use the catalogue pin. `--mirror URL` selects another mirror with the same layout over HTTPS or loopback HTTP. Each run verifies the descriptor and all 33 objects by size and SHA-256. Rerun after an interruption to resume with HTTP Range. A verified cache needs no mirror requests. For fully offline use, install the npm package locally first and run `npx --offline juliaw`.
- **Cache** defaults to `$XDG_CACHE_HOME/juliaw` or `~/.cache/juliaw`. Choose a trusted location with `--dir DIR`. You must own `DIR`, `DIR/objects` and `DIR/home`. The launcher refuses symlinks and group or world write access on these directories. It creates missing directories with mode 0700 and unpacks directly from verified buffers (about 722 MB in memory).
- **Files** in the current host directory are writable at `/work`, where Julia starts. Starting in your home directory exposes its entire tree. A cache inside the working directory is also accessible. Only run code you trust. Guest home `/home/web/` maps to `DIR/home`. Its `.julia` directory keeps history, packages and environments across restarts. To clear downloads while keeping your work, delete only `DIR/objects`. The shipped filesystem and guest `/tmp` are temporary.
- **Package downloads** are off by default. To enable them, pass `--pkg-server URL` with a trusted Julia package server or proxy that serves files directly over HTTPS or loopback HTTP. Only GET and HEAD under that URL are enabled. Redirects, guest sockets and DNS are disabled. The distribution mirror is configured separately.

To build or verify a distribution, use the separate [`julia-distribution` command](https://github.com/JuliaWASM/ts/blob/main/docs/distributions.md#node-24-distribution-tools) after installing the package locally.
