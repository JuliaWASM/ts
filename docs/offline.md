# Save a page and Julia for offline use

| What you want to keep | Where it lives |
| --- | --- |
| The page, scripts, styles, fonts and other public UI files (the **shell**) | The service worker saves the exact URLs you list. |
| Julia code, initial data, guest files and notices | The service worker saves the pinned release in Cache Storage. |
| Files you create in Julia | The default home lives in memory. Configure an [IndexedDB home](api.md#files-persistence-and-packages) and flush changes to keep home files. |

A reload starts a fresh Julia session. Package downloads have their own policy. Saving the page and distribution does not preserve live Julia variables.

## Save this page for offline use

Start with the [/lab/ example](hosting.md#add-julia-to-your-website). The default shell includes the directory’s index route and the kit modules. Replace the two exports in your copied `juliaw-site.js`.

```js
export const shellRevision = 'lab-1';
export const shell = ['', ...kitFiles, 'main.mjs'];
```

The empty string stands for the directory URL. Use exact paths relative to the service worker scope. Include every public script, stylesheet, font and UI asset the page needs. For the README’s self-hosted HTML with inline code, omit `main.mjs`. Leave out personalised and authenticated routes.

For the [terminal widget](hosting.md#add-a-repl-widget), also add `repl.html`, `terminal.mjs`, `repl.mjs`, `xterm.js` and `xterm.css` after copying them. One save from `/lab/` then covers both pages.

Open `/lab/` online. Wait for `2`, then run this in the console or a later module. It handles both the default loader and `data-start="prepare"`.

```js
const loaded = await window.juliaw
const assets = loaded.kind === "prepared" ? loaded : loaded.assets
await assets.saveOffline()
const status = await assets.offlineStatus()
console.log(status.complete, status.bytes, status.missing)
```

For the default loader, `const { assets } = await window.juliaw` also works. Expect `complete: true` and an empty `missing` list. For the pinned REPL, `bytes` counts 722,045,552 bytes of release data, separate from the shell. Disconnect the network (or stop both local servers) and reload normally. Expect `2` again.

## Caching and storage

Offline startup requires a controlling service worker, the complete release and the page shell. The service worker checks the kit pin and verifies the full size and SHA-256 of every requested object. The Julia worker checks the descriptor and file bytes again before use. The service worker reconstructs single byte-range responses from complete objects.

With verified bytes in Cache Storage, the same pin can start a fresh session with zero mirror downloads. Online, the kit fetches new or evicted objects as needed. Clearing site data, private browsing and eviction can remove saved data. An online session can continue with verified bytes if storage runs out. `saveOffline()` reports incomplete saves. Check `offlineStatus()` again before disconnecting. `data-assets="cache-only"` rejects missing or corrupt bytes without fetching replacements.

## Deploy an update

1. Serve HTML and kit files with `Cache-Control: no-cache` so browsers can revalidate unversioned paths. Use [immutable headers](R2.md#keys-and-headers) for runtime objects.
2. Bump `shellRevision` whenever the page or kit changes. Deploy the complete kit and its [reviewed pin](distributions.md#pin-a-release) together. The old service worker can finish active sessions. Close its tabs before opening a page that needs the new revision.
3. Save and check the new version online. For rollback, retain the previous immutable objects and redeploy the previously reviewed kit.

Since 0.1.0 the kit has retained verified objects and revisioned shells in origin Cache Storage. Automated pin updates, old-release garbage collection and integration with an existing service worker are future work.
