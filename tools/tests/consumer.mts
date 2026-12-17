import { createJulia, loadJulia, prepareDistribution, describe, probe, type Pin } from '@julialang/juliaw';
import type {} from '@julialang/juliaw/script';
import { validateDescriptor, type Descriptor } from '@julialang/juliaw/descriptor';
import { createRepl, type Terminal } from '@julialang/repl';

const pin: Pin = { url: 'distribution.json', size: 10, sha256: 'a'.repeat(64) };
const descriptor: Descriptor = validateDescriptor(await describe(pin));
await probe(descriptor, { mirror: new URL('/mirror/', location.href) });
const session = createJulia({ distribution: descriptor, mirror: '/mirror/', terminal: null });
session.on('output', ({ bytes, fd }) => console.log(new TextDecoder().decode(bytes), fd));
await session.boot();
await session.fs.writeFile('/home/web/input.jl', 'square(x) = x^2\n');
const entries: [string, 'file' | 'directory' | 'symlink' | 'other'][] | null = await session.fs.readdir('/home/web');
if (entries?.some(([name, type]) => name === 'input.jl' && type === 'file')) console.log(await session.fs.readFile('/home/web/input.jl'));
if (descriptor.features?.server) {
  const server = session.server({ socketPath: url => url.pathname, beforeMessage: () => session.fs.flush() });
  await server.fetch(new URL("/ping", location.href));
  new server.WebSocket("ws://127.0.0.1/");
}
const end = await session.done;
if (end.kind === 'crash') console.error(end.error.code, end.error.stage);

const prepared = await prepareDistribution({ assets: 'cache-only', mirror: new URL('/mirror/', location.href) });
const status: boolean = (await prepared.offlineStatus()).complete;
console.log(status);
const repl = createRepl({ ...prepared.options, size: { rows: 24, cols: 80 } });
declare const terminal: Terminal;
const detach = repl.attach(terminal);
const ready: 'prompt' = (await repl.boot()).kind;
console.log(ready, await repl.fs.exportHome());
detach();
await repl.close();
await prepared.release();

const loaded = await window.juliaw;
if (loaded.kind === 'repl') await loaded.session.stdin.write('1+1\r');
window.addEventListener('juliaw:progress', ({ detail }) => console.log(detail.cached));
window.addEventListener('juliaw:error', ({ detail }) => console.log(detail.code));
window.addEventListener('juliaw:ready', ({ detail }) => console.log(detail.kind));

// @ts-expect-error Cache policy is closed to two values.
await prepareDistribution({ assets: 'disk' });
// @ts-expect-error A headless first-prompt session requires a terminal.
await loadJulia({ session: { terminal: null } });
// @ts-expect-error Stdin accepts bytes or text.
await repl.stdin.write(42);
