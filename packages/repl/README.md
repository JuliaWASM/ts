# @julialang/repl

Attach Julia’s interactive prompt to a terminal you supply. Julia runs in its own browser worker. Your page owns the terminal, keyboard shortcuts, layout and display policy.

## Choose a distribution

Use **`julia-repl`**, the default in `@julialang/juliaw`. It includes Julia 1.14.0-beta2, Revise 3.18.0 and Plots 1.41.10. Allow **about 720 MB** from the mirror for the first prompt. Use Chromium or Firefox with JSPI, Memory64 and Table64. [Security and terminal headers](https://github.com/JuliaWASM/ts/blob/main/docs/security.md)

For Welcome or Plant growth notebooks, see [JuliaPluto/plutow](https://github.com/JuliaPluto/plutow) and its `@plutojl/pluto` package in development. The separate loader opens `pluto-welcome` or `pluto-plants` with Pluto 1.1.0, PlutoUI 0.7.84, PlutoPlotly 0.6.6 and DataFrames 1.8.3.

The REPL build uses Julia’s `juliaw-1.14` branch at `9eceee8f8f` and WASI host `96ed334`. The image stages add lowered methods, kernel, compiler, Base, standard libraries and project packages to a seed. [Build recipe](https://github.com/JuliaWASM/ts/blob/main/docs/distributions.md) · [Package versions](https://github.com/JuliaWASM/ts/blob/main/docs/packages.md)

## Open a terminal

For a page without a bundler, use the [widget template](https://github.com/JuliaWASM/ts/blob/main/docs/hosting.md#add-a-repl-widget) with `data-start="prepare"`. For a bundled page, use matching versions of this adapter and its peer `@julialang/juliaw`. Install xterm.js separately.

```sh
npm install @julialang/juliaw @julialang/repl @xterm/xterm
mkdir -p public/lab
cp -R node_modules/@julialang/juliaw/browser/. public/lab/
cp node_modules/@julialang/juliaw/LICENSE.md node_modules/@julialang/juliaw/NOTICE.md public/lab/
cp node_modules/@julialang/repl/LICENSE.md public/lab/REPL-LICENSE.md
```

Serve the [complete kit](https://github.com/JuliaWASM/ts/blob/main/docs/hosting.md) beside the page at `/lab/`. Put `<div id="terminal"></div>` on the page and run this module after the element exists. Omit the automatic loader tag. This code starts one session.

```js
import { Terminal } from "@xterm/xterm"
import "@xterm/xterm/css/xterm.css"
import { prepareDistribution } from "@julialang/juliaw"
import { createRepl } from "@julialang/repl"

const assets = await prepareDistribution({distribution: "julia-repl"})
const term = new Terminal({cols: 80, rows: 24, scrollback: 1000})
term.open(document.getElementById("terminal"))
const repl = createRepl({
  ...assets.options,
  home: {kind: "indexeddb", name: "workshop"},
  richDisplay: true
})
const detach = repl.attach(term)
repl.on("crash", error => console.error(error.stage, error.message))
repl.on("display", frame => console.log(frame.mime, frame.bytes.length))
try {
  await repl.boot()
  term.focus()
} catch (error) {
  detach()
  term.dispose()
  await repl.terminate()
  await assets.release()
  throw error
}
```

`boot()` resolves at the first `julia>` prompt. Try `1 + 1` and press Enter. Expect `2`.

To use an existing direct mirror instead, replace `...assets.options` with `distribution: pin, mirror: "/images/repl/"` using a trusted descriptor pin. Skip preparing and releasing the kit in that case.

`startRepl(term, options)` is the short form if you need no listeners before the prompt. It resolves to `{repl, detach}`. Use `replSession(session)` to wrap an existing terminal session **before** its first prompt. Attach before boot to capture early output. The adapter buffers up to roughly 1 MiB while detached. Detaching leaves Julia running.

## Send a selection

For a single trusted line in a code editor, send the same text a user would enter.

```js
await repl.stdin.write("sum(1:10)\r")
```

Expect `55` in the terminal. The write promise acknowledges input. Before sending the next selection, wait for `running` followed by `prompt`. Julia can also emit `prompt` while redrawing a line. Use the event pair to update your UI. [Editor example](https://github.com/JuliaWASM/ts/tree/main/examples/editor)

Terminal output includes escape sequences. For structured results see the [program API proposal](https://github.com/JuliaWASM/ts/blob/main/docs/api.md#program-api-proposal).

When the container changes size, resize the terminal using your layout code or the xterm fit addon. `attach` forwards terminal resize events to Julia. A custom terminal needs `cols`, `rows`, `write`, `onData` and `onResize`. It may also provide `onBinary`. Event subscriptions return objects with `dispose()`.

## Plot and edit

In the default REPL image, try these expressions one at a time.

```julia
using Plots
display(plot(1:5, [1, 4, 9, 16, 25], label="squares"))
```

With `richDisplay: true` the adapter emits a `display` frame containing a MIME type and bytes. The terminal example logs the type and size. The default plot may arrive as SVG. The listener below accepts only PNG and JPEG. To show those raster images, put `<img id="plot" alt="Julia plot">` on the page and register this listener before plotting.

```js
let current
repl.on("display", ({mime, bytes}) => {
  if (mime !== "image/png" && mime !== "image/jpeg") return
  const next = URL.createObjectURL(new Blob([bytes.slice()], {type: mime}))
  document.getElementById("plot").src = next
  if (current) URL.revokeObjectURL(current)
  current = next
})
```

Use an isolated renderer for SVG or HTML, and a compatible viewer for Plotly JSON. Avoid injecting arbitrary output into the page. Revoke the last object URL when the viewer closes.

Run these lines at successive prompts to try Revise.

```julia
using Revise
file = joinpath(homedir(), "demo.jl")
write(file, "twice(x) = 2x\n")
includet(file)
twice(21)
write(file, "twice(x) = 3x\n")
twice(21)
```

The first call returns 42. The edited method returns 63. Keep personal files under `homedir()`. Installing additional packages requires a [package proxy](https://github.com/JuliaWASM/ts/blob/main/docs/api.md#files-persistence-and-packages) or locally available dependencies.

## Save and close

At an idle prompt, inspect `await repl.fs.status()` for a writable home. A second tab may have a read-only snapshot. For a persistent home, save and close explicitly.

```js
await repl.fs.flush()
const backup = await repl.fs.exportHome()
console.log("Backup bytes", backup.length)
detach()
await repl.close()
term.dispose()
await assets.release()
```

Offer the tar bytes as a download before discarding important work. If flushing fails, keep the session open for export. Use `repl.interrupt()` for cooperative interruption. A computation that never yields may require `repl.terminate()`, which discards uncommitted changes.

[Package archives](https://github.com/JuliaWASM/ts/blob/main/docs/contributing.md#packages-and-releases) · [Run the widget on loopback](https://github.com/JuliaWASM/ts/blob/main/examples/README.md)
