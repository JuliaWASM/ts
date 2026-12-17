# Host Julia on a website

For a single script tag, use the [CDN guide](sites.md). For self-hosting use the default mirror for a first deployment. You supply the page and the JavaScript kit. The mirror supplies the Julia release. Read **[Security and response headers](security.md)** before deploying.

## Add Julia to your website

Use a directory such as `/lab/` that no other service worker controls. Use HTTPS or loopback HTTP for local development. Serve `.js` and `.mjs` with JavaScript MIME types. With Node 24, copy the complete kit beside your page.

```sh
npm install @julialang/juliaw
mkdir -p public/lab
cp -R node_modules/@julialang/juliaw/browser/. public/lab/
cp node_modules/@julialang/juliaw/LICENSE.md node_modules/@julialang/juliaw/NOTICE.md public/lab/
```

Keep `src/`, `host/`, `juliaw.js`, `juliaw-sw.js` and `juliaw-site.js` together. From an unpacked npm-format tarball copy `package/browser/`. From a GitHub source archive copy `packages/juliaw/browser/`. In either case include the sibling `LICENSE.md` and `NOTICE.md` and retain `host/LICENSE.md`. [Package archives](contributing.md#packages-and-releases)

Save [index.html](../examples/production/index.html) as `public/lab/index.html`.

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Julia on my website</title>
<pre id="result" role="status">Starting Julia…</pre>
<script type="module" src="./juliaw.js"></script>
<script type="module" src="./main.mjs"></script>
</html>
```

Save [main.mjs](../examples/production/main.mjs) as `public/lab/main.mjs`. The loader starts the pinned REPL without a visible terminal. `window.juliaw` resolves at the first prompt. This example collects terminal bytes between evaluation markers for one known expression. For plain stdout and an exit code, use a [command](api.md#run-a-command).

```js
const result = document.querySelector('#result');

try {
  const { session } = await window.juliaw;
  const decoder = new TextDecoder();
  let output = '';
  let running = false;
  const stopRunning = session.on('running', () => { running = true; });
  const stopOutput = session.on('output', ({ fd, bytes }) => {
    if (fd === 1) output += decoder.decode(bytes, { stream: true });
  });
  const stop = session.on('prompt', () => {
    if (!running) return;
    const evaluated = output.split(/\x1b\]133;C(?:\x07|\x1b\\)/).at(-1).split('\x1b]133;D')[0];
    result.textContent = evaluated.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim();
    stopRunning();
    stopOutput();
    stop();
  });
  await session.stdin.write('println(1+1)\r');
} catch (error) {
  result.textContent = error.message;
}
```

From the project directory run `python3 -m http.server 8000 --bind 127.0.0.1 --directory public` for a local check. Open `http://127.0.0.1:8000/lab/` and wait for `2`. Use the directory URL, including the final slash. The service worker controls `/lab/` by default.

For a page at `/`, put the kit at the origin root and opt in explicitly.

```html
<script type="module" src="./juliaw.js" data-scope="/"></script>
```

For production, [configure the page and worker headers](security.md#content-security-policy), deploy the kit as a unit and [set cache headers](offline.md#deploy-an-update). [Save the page offline](offline.md#save-this-page-for-offline-use)

## Add a REPL widget

For the unbundled example, install matching versions of `@julialang/juliaw` and `@julialang/repl` plus `@xterm/xterm`. Put [repl.html](../examples/production/repl.html) and [terminal.mjs](../examples/production/terminal.mjs) beside the kit. From your project, copy the other files under these names.

```sh
npm install @julialang/juliaw @julialang/repl @xterm/xterm
cp node_modules/@julialang/repl/src/index.mjs public/lab/repl.mjs
cp node_modules/@julialang/repl/LICENSE.md public/lab/REPL-LICENSE.md
cp node_modules/@xterm/xterm/lib/xterm.js public/lab/xterm.js
cp node_modules/@xterm/xterm/css/xterm.css public/lab/xterm.css
```

Include the terminal asset licence. Apply the [widget page policy](security.md#terminal-template). The template asks the loader to prepare the distribution so the widget can attach a terminal before it starts Julia.

```html
<script type="module" src="./juliaw.js" data-start="prepare"></script>
```

Open `/lab/repl.html`. At `julia>` type `1+1` and press Enter. Expect `2`. [Bundled integration, plots and Revise](../packages/repl/README.md) · [Save both pages offline](offline.md#save-this-page-for-offline-use)

## Choose a mirror

A mirror serves the same release files from a different base URL. This tag selects the default explicitly.

```html
<script type="module" src="./juliaw.js" data-mirror="https://wasm-dist.julialang.workers.dev/"></script>
```

1. [Publish and verify your mirror](R2.md#serve-your-own-mirror). Serve the pinned descriptor under `v1/releases/` and the objects under `v1/sha256/`. Each object’s filename includes its hash. Use anonymous cross-origin reads.
2. In your copy of `juliaw-site.js` add the HTTPS directory URL to `mirrors`. Set `data-mirror` to that URL and allow the origin in [`connect-src`](security.md#content-security-policy). For a bare tag you can instead set `defaultMirror` to your URL and keep it in `mirrors`.
3. Keep the release pin unchanged. Use the same configuration in the page and service worker. A missing required file or integrity error prevents startup. [Change the release](distributions.md#pin-a-release) separately.

The [direct API](api.md#direct-browser-api) can also read a directory of original relative files. The kit expects the content-addressed layout above.
