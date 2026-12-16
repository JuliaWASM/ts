# Julia in a web page

Run Julia in a dedicated Web Worker. Send a command, attach a terminal, or build an editor that loads a pinned Julia environment. Computation stays in the tab. A service worker can save the runtime and page for offline use.

## Hosted one-tag example (pending deployment)

`@julialang/juliaw` and `@julialang/repl` are not yet published to npm. Use the local workspaces or [build package tarballs](docs/README.md#packages-and-releases). The kit’s default mirror is a placeholder until the hosted mirror is live. Configure a mirror or use the loopback example below.

Copy the [browser kit](packages/juliaw/README.md#serve-the-browser-kit) beside your page in an app directory such as `/lab/` and serve it over HTTPS or loopback HTTP.

```html
<script type="module" src="./juliaw.js"></script>
```

The tag starts `julia-repl` headlessly and resolves `window.juliaw` at its first prompt. A later module can send a command.

```html
<script type="module">
  const { session } = await window.juliaw
  const decode = new TextDecoder()
  session.on("output", ({fd, bytes}) => {
    if (fd === 1) console.log(decode.decode(bytes, {stream: true}))
  })
  await session.stdin.write("println(1+1)\r")
</script>
```

The REPL image, descriptor and notices total about 722 MB. The mirror serves distributions from Cloudflare R2 through a Worker on `workers.dev`. The app serves its own browser kit and service worker. See the [mirror runbook](docs/R2.md).

| Goal | Where to start |
| --- | --- |
| Print a result and exit | [Command session](packages/juliaw/README.md#run-a-command) |
| Attach a terminal or run an editor selection | [Terminal and editor](packages/repl/README.md) |
| Use a replica or save a page for offline use | [Mirror and offline setup](packages/juliaw/README.md#choose-a-mirror) |
| Inspect the Pluto starter descriptors | [Pluto distributions](packages/juliaw/README.md#pluto-distributions) |
| Build, mirror, or verify a distribution | [Distribution format and delivery](docs/README.md) |

Use recent Chromium or Firefox with WebAssembly JSPI, Memory64 and Table64 for this image. The loader probes support in a worker before downloading the large files. The [browser guide](docs/README.md#browser-compatibility) lists the tested engines.

## Try the examples locally

Use Node 24 and run `npm ci`. Stage a reviewed Julia REPL image as described in the [R2 runbook](docs/R2.md#stage-the-first-release), then start both loopback servers.

```sh
npm run example -- --stage "$STAGE"
```

Open the printed `plain/`, `mirror/`, `offline/` or `command/` route. To run `repl/` or `editor/`, provide an installed [xterm.js](https://github.com/xtermjs/xterm.js) package directory as `--xterm "$XTERM_DIR"`. The [example instructions](examples/README.md) give the expected inputs and steps. The packages and examples include no Julia image carriers.

## Packages and licensing

The two workspaces release together as `@julialang/juliaw` and `@julialang/repl`. For local integration use the workspaces or install both generated tarballs. The [package guide](docs/README.md#packages-and-releases) describes what each tarball contains.

The JavaScript packages and public distributions are MIT licensed. Preserve the [host licence](packages/juliaw/browser/host/LICENSE.md) and each distribution's third-party notices when mirroring. Julia packages, fonts, terminal assets and notebooks retain their own licences.
