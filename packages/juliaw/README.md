# @julialang/juliaw

Run Julia as WebAssembly in a dedicated browser worker. Each session has its own Julia state, byte streams and files. A separate service worker verifies downloads and can save the page and Julia for offline use.

## Try it from npm

Use Node 24 for npm, Python 3 for this local server, and Chromium or Firefox with JSPI, Memory64 and Table64. Allow **about 720 MB** from the default mirror to reach the first REPL prompt. Safari support is pending. **[Security before deployment](https://github.com/JuliaWASM/ts/blob/main/docs/security.md)**

In an empty project directory, create a page that shows when Julia accepts input.

```sh
npm install @julialang/juliaw
mkdir -p public/lab
cp -R node_modules/@julialang/juliaw/browser/. public/lab/
cp node_modules/@julialang/juliaw/LICENSE.md node_modules/@julialang/juliaw/NOTICE.md public/lab/
cat > public/lab/index.html <<'HTML'
<!doctype html>
<meta charset="utf-8">
<title>Julia</title>
<p id="status">Starting Julia…</p>
<script type="module" src="./juliaw.js" data-distribution="julia-repl"></script>
<script type="module" src="./ready.mjs"></script>
HTML
cat > public/lab/ready.mjs <<'JS'
const status = document.querySelector('#status')
try {
  const { session } = await window.juliaw
  status.textContent = 'Julia ' + session.distribution.julia.version + ' is ready'
} catch (error) {
  status.textContent = error.message
}
JS
python3 -m http.server 8000 --bind 127.0.0.1 --directory public
```

Open [http://127.0.0.1:8000/lab/](http://127.0.0.1:8000/lab/). Expect **Julia 1.14.0-beta2 is ready** at the first prompt. The tag starts a REPL without a visible terminal. [Display the result of 1 + 1](https://github.com/JuliaWASM/ts/blob/main/docs/hosting.md#add-julia-to-your-website) or [add a terminal](https://github.com/JuliaWASM/ts/blob/main/docs/hosting.md#add-a-repl-widget).

## Choose a distribution

A distribution fixes the Julia code, starting files, packages and launch settings. The kit pins the exact descriptor by size and SHA-256.

- **`julia-repl`** is the default and only enabled choice in this kit. It includes Revise 3.18.0 and Plots 1.41.10. Install the matching `@julialang/repl` for terminal attachment.
- **Pluto notebooks** belong to [JuliaPluto/plutow](https://github.com/JuliaPluto/plutow). The `@plutojl/pluto` preview uses its own loader for `pluto-welcome` (about 987 MB) and `pluto-plants` (about 990 MB). Both run Julia 1.14.0-beta2 with Pluto 1.1.0, DataFrames 1.8.3, PlutoUI 0.7.84 and PlutoPlotly 0.6.6. Use a mirror serving those pins.

The build pairs Julia’s `juliaw-1.14` branch at `9eceee8f8f` with the WASI host at `96ed334`. The image stages build a seed, lowered methods, kernel, compiler, Base, then standard libraries and project packages. A separate recipe packages the result. [Build and pin a distribution](https://github.com/JuliaWASM/ts/blob/main/docs/distributions.md) · [Package versions](https://github.com/JuliaWASM/ts/blob/main/docs/packages.md)

## Use the kit

- [Run a command](https://github.com/JuliaWASM/ts/blob/main/docs/api.md#run-a-command) with `prepareDistribution()` and `createJulia()`. For one interactive session use the tag or `loadJulia()` once.
- [Loader options, events and direct API](https://github.com/JuliaWASM/ts/blob/main/docs/api.md) · [Files and package access](https://github.com/JuliaWASM/ts/blob/main/docs/api.md#files-persistence-and-packages)
- [Host the kit or choose a mirror](https://github.com/JuliaWASM/ts/blob/main/docs/hosting.md) · [Offline setup](https://github.com/JuliaWASM/ts/blob/main/docs/offline.md) (include `ready.mjs` for this page)
- [Local examples](https://github.com/JuliaWASM/ts/blob/main/examples/README.md) · [Package archives](https://github.com/JuliaWASM/ts/blob/main/docs/contributing.md#packages-and-releases) · [Node 24 distribution tools](https://github.com/JuliaWASM/ts/blob/main/docs/distributions.md#node-24-distribution-tools)
