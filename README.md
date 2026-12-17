# Run Julia in WebAssembly

Run Julia in a browser tab or a Node terminal, with no Julia installation or Julia server.

**[Try the live REPL](https://pankgeorg.com/wasmrepl/)** · [Install with npm](#self-host-and-save-offline) · [Guides for your site](docs/sites.md) · [Browser support](docs/README.md#browser-compatibility) · **[Security](docs/security.md)**

## Terminal

```sh
npx @julialang/juliaw
```

On Node 24 (POSIX), the first run downloads about 184 MB from a gzip-enabled mirror and opens a `julia>` prompt. Enter `1+1` to see `2`. Julia can write to your current directory. [Terminal options](docs/terminal.md)

<a id="see-julia-print-2"></a>

## Your web page

Save this as `index.html` and open it on an HTTPS site in recent Chromium or Firefox. The tag starts Julia and the second script shows **2**. The first visit downloads about 720 MB.

To try it locally, run `python3 -m http.server 8000 --bind 127.0.0.1` beside `index.html` and open <http://127.0.0.1:8000/>.

```html
<!doctype html>
<meta charset="utf-8">
<title>Julia</title>
<output id="result">Starting Julia…</output>
<script type="module" src="https://cdn.jsdelivr.net/npm/@julialang/juliaw@0.2/browser/juliaw.js"></script>
<script type="module">
  const result = document.querySelector("#result")
  try {
    const { session } = await window.juliaw
    const decoder = new TextDecoder()
    let text = ""
    const stop = session.on("output", ({ bytes }) => {
      text += decoder.decode(bytes, { stream: true })
      const answer = text.match(/answer=(\d+)\r?\n/)
      if (answer) { result.textContent = answer[1]; stop() }
    })
    await session.stdin.write('println("answer=", 1+1)\r')
  } catch (error) {
    result.textContent = error.message
  }
</script>
```

CDN loading requires **0.2.2 or newer**. The `@0.2` URL follows patch releases. [Vite, Next.js and other sites](docs/sites.md) · [CDN choices and integrity checks](docs/sites.md#choose-a-cdn)

### Terminal widget

<details>
<summary>Add a terminal to your page with @julialang/repl and xterm.js</summary>

Save this as `index.html` in place of the result example. Run `python3 -m http.server 8000 --bind 127.0.0.1`, open <http://127.0.0.1:8000/> and type `1+1` at the prompt. The import map lets the terminal adapter find Julia. The loader prepares the files and `startRepl` starts the one session attached to xterm.js.

```html
<!doctype html>
<meta charset="utf-8">
<title>Julia terminal</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/css/xterm.css">
<p id="result">Starting Julia…</p>
<div id="terminal"></div>
<script src="https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/lib/xterm.js"></script>
<script type="importmap">
{"imports":{"@julialang/juliaw":"https://cdn.jsdelivr.net/npm/@julialang/juliaw@0.2/browser/src/index.mjs"}}
</script>
<script type="module" src="https://cdn.jsdelivr.net/npm/@julialang/juliaw@0.2/browser/juliaw.js" data-start="prepare"></script>
<script type="module">
  import { startRepl } from "https://cdn.jsdelivr.net/npm/@julialang/repl@0.2/src/index.mjs"
  const result = document.querySelector("#result")
  try {
    const term = new Terminal()
    term.open(document.querySelector("#terminal"))
    await startRepl(term, (await window.juliaw).options)
    result.textContent = "Ready"
    term.focus()
  } catch (error) {
    result.textContent = error.message
  }
</script>
```

</details>

## Self-host and save offline

```sh
npm install @julialang/juliaw
mkdir -p public/lab
cp -R node_modules/@julialang/juliaw/browser/. public/lab/
cp node_modules/@julialang/juliaw/LICENSE.md node_modules/@julialang/juliaw/NOTICE.md public/lab/
```

Save the same HTML as `public/lab/index.html`, changing the CDN address to `./juliaw.js`. The local script installs a service worker for that directory.

Run `python3 -m http.server 8000 --bind 127.0.0.1 --directory public` from your project and open <http://127.0.0.1:8000/lab/> to see **2**.

[Local server and terminal widget](docs/hosting.md) · [Save offline](docs/offline.md) · [API](docs/api.md)

## Distributions

| Use | Distribution | Includes |
| --- | --- | --- |
| Commands, editors and terminals | `julia-repl` (default) | Julia 1.14.0-beta2, Revise and Plots |
| Pluto notebooks | [Separate notebook loader](docs/distributions.md#pluto-notebooks) | Pluto, DataFrames, PlutoUI and PlutoPlotly |

[Build your own](tools/build-distribution/README.md) · [Package list](docs/packages.md) · [Documentation and licences](docs/README.md)
