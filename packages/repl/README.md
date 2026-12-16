# @julialang/repl

Connect a Julia session to an existing terminal. Julia runs in its own worker. Your page owns the terminal, keyboard shortcuts, layout and display policy.

## Open a terminal

Both packages are still unpublished on npm. Use the local workspaces or package tarballs. The hosted mirror is being brought up. Try the widget on loopback in the meantime. [Package archives](https://github.com/JuliaWASM/ts/blob/main/docs/README.md#packages-and-releases) · [Local examples](https://github.com/JuliaWASM/ts/blob/main/examples/README.md)

In a bundled page, use matching versions of `@julialang/repl` and its peer `@julialang/juliaw`, plus `@xterm/xterm`. Put `<div id="terminal"></div>` in the page and serve the [browser kit](https://github.com/JuliaWASM/ts/blob/main/packages/juliaw/README.md#serve-the-browser-kit) beside it. This example starts a single session. Omit the automatic loader tag.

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

`boot()` resolves at the first `julia>` prompt. Try `1 + 1` and press Enter. To use an existing direct mirror instead, replace `...assets.options` with `distribution: pin, mirror: "/images/repl/"` using a trusted descriptor pin. Skip preparing and releasing the kit in that case.

`startRepl(term, options)` is the short form if you need no listeners before the prompt. It resolves to `{repl, detach}`. Use `replSession(session)` to wrap an existing terminal session **before** its first prompt. Attach before boot so that no early output is lost. The adapter buffers up to roughly 1 MiB while detached. Detaching leaves Julia running.

## Send a selection

For a single trusted line in a code editor, send the same text a user would enter.

```js
await repl.stdin.write("sum(1:10)\r")
```

The result appears in the terminal. The write promise acknowledges input. To serialize editor submissions, wait for `running` followed by `prompt`. Julia may emit prompt markers while redrawing an input line. The [editor example](https://github.com/JuliaWASM/ts/tree/main/examples/editor) runs a selected line. Use `running` and `prompt` to update your UI. Treat terminal output as a stream with escape sequences. For structured results see the [program API proposal](https://github.com/JuliaWASM/ts/blob/main/packages/juliaw/README.md#program-api-proposal).

When the container changes size, resize the terminal using your layout code or the xterm fit addon. `attach` forwards terminal resize events to Julia. A custom terminal needs `cols`, `rows`, `write`, `onData` and `onResize`. It may also provide `onBinary`. Event subscriptions return objects with `dispose()`.

## Plot and edit

In the default REPL image, try these expressions one at a time.

```julia
using Plots
display(plot(1:5, [1, 4, 9, 16, 25], label="squares"))
```

With `richDisplay: true` the adapter emits a `display` frame containing a MIME type and bytes. The terminal example logs the type and size. To show raster images, put `<img id="plot" alt="Julia plot">` on the page and register this listener before plotting.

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

The default plot may arrive as SVG. Use an isolated renderer for SVG or HTML, and a compatible viewer for Plotly JSON. Avoid injecting arbitrary output into the page. Revoke the last object URL when the viewer closes.

The staged REPL includes Revise. This workflow refreshes a method across successive prompts.

```julia
using Revise
file = joinpath(homedir(), "demo.jl")
write(file, "twice(x) = 2x\n")
includet(file)
twice(21)
write(file, "twice(x) = 3x\n")
twice(21)
```

The first call returns 42. The edited method returns 63. Keep personal files under `homedir()`. The image already includes Revise. Installing additional packages requires a [package proxy](https://github.com/JuliaWASM/ts/blob/main/packages/juliaw/README.md#files-persistence-and-packages) or locally available dependencies.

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
