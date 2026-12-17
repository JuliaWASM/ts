# Run Julia in WebAssembly

## Run Julia in your terminal

On Node 24, run [`npx @julialang/juliaw`](packages/juliaw/README.md#run-julia-in-your-terminal) to download the pinned REPL (722 MB) and start Julia.

## Run Julia in a web page

Julia runs as WebAssembly in a dedicated Web Worker in the visitor’s tab. Run a command, attach a terminal, or send code from an editor. The site serves JavaScript and the browser downloads Julia from a mirror. A service worker can save both for offline use.

## See Julia print 2

Use Chromium or Firefox with WebAssembly JSPI, Memory64 and Table64. Safari support is pending. Allow **about 720 MB from the mirror** to reach the first prompt, plus the page and JavaScript. [Browser requirements](docs/README.md#browser-compatibility) · **[Security before deployment](docs/security.md)**

From this checkout, use a temporary directory and Python 3 to serve the [example](examples/production/). The default mirror supplies Julia. You can skip npm and image builds for this check.

```sh
site=$(mktemp -d)
mkdir "$site/lab"
cp -R packages/juliaw/browser/. "$site/lab/"
cp packages/juliaw/LICENSE.md packages/juliaw/NOTICE.md "$site/lab/"
cp examples/production/index.html examples/production/main.mjs "$site/lab/"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$site"
```

Open [http://127.0.0.1:8000/lab/](http://127.0.0.1:8000/lab/). **Starting Julia…** changes to **2**. The loader starts an invisible interactive Julia session (the REPL). At the first prompt, `main.mjs` sends `println(1+1)` and displays the result.

The npm REPL example works with the 0.1.0 kit or later. Server distributions require 0.2.0 or later. Run `npm install @julialang/juliaw` and follow the [two-file website example](docs/hosting.md#add-julia-to-your-website).

## Choose a distribution

A distribution sets the Julia version, packages, starting files and launch options. Its **pin** identifies the exact release by URL, byte length and SHA-256 hash.

| What visitors use | Package and distribution | Included Julia packages |
| --- | --- | --- |
| A command, editor or terminal | `@julialang/juliaw` loads **`julia-repl`** by default. Add `@julialang/repl` for terminal attachment. | Julia 1.14.0-beta2, Revise 3.18.0, Plots 1.41.10 |
| A reactive Pluto notebook | [JuliaPluto/plutow](https://github.com/JuliaPluto/plutow) provides **`@plutojl/pluto`** for `pluto-welcome` and `pluto-plants`. | Julia 1.14.0-beta2, Pluto 1.1.0, DataFrames 1.8.3, PlutoUI 0.7.84 and PlutoPlotly 0.6.6. |

Only `julia-repl` is enabled in `juliaw.js`. The [notebook preview](docs/distributions.md#pluto-notebooks) uses its own `pluto.js` loader and requires a mirror serving the notebook pins. On a first Chromium visit, budget about 987 MB for Welcome or 990 MB for Plant growth from the mirror.

## How Julia reaches the browser

The build starts with [Julia’s WASI port](https://github.com/pankgeorg/julia/tree/juliaw-1.14) at `9eceee8f8f`, based on `release-1.14`. The [JavaScript host](https://github.com/pankgeorg/julia-wasi-host/tree/96ed33484389f603e2a3dc02f9bd06860627a6d0) supplies the system calls Julia uses in the browser.

The image build proceeds from a seed through lowered methods, kernel, compiler and Base to the standard libraries and project packages. The [REPL recipe](distributions/julia-repl/source.json) tells the distribution tool how to launch the finished image and which files to include. [Build stages, pins and sizes](docs/distributions.md) · [Full package list](docs/packages.md)

To build your own distribution from a `Project.toml` and `Manifest.toml`, run `node tools/build-distribution/build.mjs PROJECT --workdir DIR`. It clones every pinned repository, builds the toolchain and bakes the packages into the image. The [build tool guide](tools/build-distribution/README.md) lists each step, the host it needs and the measured times.

## Use Julia on your site

With the [browser files beside your page](docs/hosting.md), add one module tag. This starts the default REPL. Use a second module like [main.mjs](examples/production/main.mjs) to show its output.

```html
<script type="module" src="./juliaw.js" data-distribution="julia-repl"></script>
```

| Goal | Start here |
| --- | --- |
| Print a result and exit | [Command session](docs/api.md#run-a-command) |
| Show a terminal or run a selection | [Terminal widget](docs/hosting.md#add-a-repl-widget) · [Editor, plots and Revise](packages/repl/README.md) |
| Save the site or keep user files | [Offline use](docs/offline.md) · [Persistent home and packages](docs/api.md#files-persistence-and-packages) |
| Deploy or change a release | [Security](docs/security.md) · [Hosting and mirrors](docs/hosting.md) · [Pin a release](docs/distributions.md#pin-a-release) |
| Work on the kit | [Repository map and checks](docs/contributing.md) · [Local examples](examples/README.md) · [Release guide](docs/contributing.md#packages-and-releases) |

The two npm workspaces release together. The JavaScript packages and public distributions use the [MIT licence](LICENSE.md). Preserve the [host licence](packages/juliaw/browser/host/LICENSE.md) and each distribution’s third-party notices when mirroring. Julia packages, fonts, terminal assets and notebooks retain their own licences.
