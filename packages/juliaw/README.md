# @julialang/juliaw

Run Julia in a browser tab or a Node terminal, with no Julia installation or Julia server.

**[Try the live REPL](https://pankgeorg.com/wasmrepl/)** · [Install with npm](#self-host-and-save-offline) · [Guides for your site](https://github.com/JuliaWASM/ts/blob/main/docs/sites.md) · [Browser support](https://github.com/JuliaWASM/ts/blob/main/docs/README.md#browser-compatibility) · **[Security](https://github.com/JuliaWASM/ts/blob/main/docs/security.md)**

## Run Julia in your terminal

```sh
npx @julialang/juliaw
```

On Node 24 (POSIX), the first run downloads about 184 MB from a gzip-enabled mirror and opens a `julia>` prompt. Enter `1+1` to see `2`. Julia can write to your current directory. [Terminal options](https://github.com/JuliaWASM/ts/blob/main/docs/terminal.md)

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

CDN loading requires **0.2.2 or newer**. The `@0.2` URL follows patch releases. [Add an interactive terminal](https://github.com/JuliaWASM/ts#terminal-widget) or [use npm with Vite or the CDN with Next.js](https://github.com/JuliaWASM/ts/blob/main/docs/sites.md).

## Self-host and save offline

```sh
npm install @julialang/juliaw
mkdir -p public/lab
cp -R node_modules/@julialang/juliaw/browser/. public/lab/
cp node_modules/@julialang/juliaw/LICENSE.md node_modules/@julialang/juliaw/NOTICE.md public/lab/
```

Save the same HTML as `public/lab/index.html`, changing the CDN address to `./juliaw.js`. The local script installs a service worker for that directory.

Run `python3 -m http.server 8000 --bind 127.0.0.1 --directory public` from your project and open <http://127.0.0.1:8000/lab/> to see **2**.

[Local server and terminal widget](https://github.com/JuliaWASM/ts/blob/main/docs/hosting.md) · [Save offline](https://github.com/JuliaWASM/ts/blob/main/docs/offline.md) · [API](https://github.com/JuliaWASM/ts/blob/main/docs/api.md)

## Distributions

| Use | Distribution | Includes |
| --- | --- | --- |
| Commands, editors and terminals | `julia-repl` (default) | Julia 1.14.0-beta2, Revise and Plots |
| Pluto notebooks | [Separate notebook loader](https://github.com/JuliaWASM/ts/blob/main/docs/distributions.md#pluto-notebooks) | Pluto, DataFrames, PlutoUI and PlutoPlotly |

[Build your own](https://github.com/JuliaWASM/ts/blob/main/tools/build-distribution/README.md) · [Package list](https://github.com/JuliaWASM/ts/blob/main/docs/packages.md) · [Documentation and licences](https://github.com/JuliaWASM/ts/blob/main/docs/README.md)
