import { parentPort, workerData } from 'node:worker_threads';

globalThis.self = globalThis;
globalThis.WorkerGlobalScope = class {};
globalThis.InternalError = Error;
globalThis.postMessage = message => parentPort.postMessage(message);
globalThis.fetch = async url => new Response(workerData.get(String(url)) ?? null, {
  status: workerData.has(String(url)) ? 200 : 404,
});
// Browsers report a failed body stream with errors of their own. Node passes the stream's error on.
const { compileStreaming, instantiate } = WebAssembly, { arrayBuffer } = Response.prototype;
WebAssembly.compileStreaming = (source) => compileStreaming(source).catch(() => {
  throw new WebAssembly.CompileError('WebAssembly compilation aborted');
});
if (workerData.has('refuse memory')) WebAssembly.instantiate = (module, imports) =>
  module instanceof WebAssembly.Module && imports
    ? Promise.reject(new RangeError('WebAssembly.instantiate(): Out of memory: Cannot allocate Wasm memory for new instance'))
    : instantiate(module, imports);
Response.prototype.arrayBuffer = function () {
  return arrayBuffer.call(this).catch(() => { throw new TypeError('network error'); });
};
await import('../../packages/juliaw/browser/src/worker.mjs');
parentPort.on('message', data => self.onmessage({ data }));
