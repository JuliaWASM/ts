# Browser examples

Stage the REPL image using the [release recipe](../docs/R2.md#stage-the-first-release). Start the local servers with Node 24.

```sh
npm run example -- --stage "$STAGE" --xterm "$XTERM_DIR"
```

`XTERM_DIR` can point to an installed `@xterm/xterm` package directory with `lib/xterm.js` and `css/xterm.css`. It can also point to a directory with `xterm.js` and `xterm.css` beside each other. Supply the asset licence alongside xterm.js if you deploy it. Only the terminal pages require xterm.js.

The server mounts the browser kit in each example's directory and configures the unnamed loopback mirror and its replica. The app and assets use different ports. These routes exercise the kit.

| Route | What to try |
| --- | --- |
| `production/` | Run the [website integration](../README.md#add-julia-to-your-website) with its CSP and the loopback mirror. Follow the [offline steps](../README.md#save-this-page-for-offline-use), stop the server with Ctrl+C, and reload to see `2` again. |
| `production/?mirror=replica` | Select the replica explicitly on the production loader tag. |
| `production/repl.html` | Type `1+1` in the website's REPL widget. |
| `plain/` | Look for `2` after the headless REPL's first prompt. |
| `mirror/` | Load the same pin through the explicitly selected replica. |
| `repl/` | Type `1+1` and try the [Revise sequence](../packages/repl/README.md#plot-and-edit). |
| `editor/` | Select `sum(1:10)` and run it. The terminal prints `55`. |
| `offline/` | Click **Save this page and Julia for offline use**, stop the server with Ctrl+C, and reload normally. The calculation runs in a new guest. |
| `command/` | Read `41` from a guest file supplied at boot, print `42` and exit. |

For the Storybook wrapper, start the example server on port 8000, then install `storybook@10.6.9`, `@storybook/html-vite@10.6.9` and `vite@7.3.8` in your development checkout and run `npx storybook dev -p 6006 --host 127.0.0.1`. The story embeds the REPL example.

The browser fixture accepts explicit local browser binaries and an image staged by the same CLI. With a local Playwright installation available to the test process, run

```sh
npm run test:browser -- --stage "$STAGE" --xterm "$XTERM_DIR" \
  --chromium "$CHROMIUM" --firefox "$FIREFOX"
```

Use `JULIAW_PLAYWRIGHT` to point to a separately installed Playwright module entry. Firefox uses the browser's WebDriver BiDi and needs no Playwright module. Both drivers limit test connections to loopback.

To run the same browser checks with the Cloudflare Worker as the mirror, append `--miniflare "$MINIFLARE"`. Set `MINIFLARE` to the Miniflare 5 module entry from Wrangler’s dependencies. The fixture seeds local R2 from the staged planner rows and starts two loopback mirror origins.
