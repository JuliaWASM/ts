import { parentPort, workerData } from 'node:worker_threads';

globalThis.self = globalThis;
globalThis.WorkerGlobalScope = class {};
globalThis.InternalError = Error;
globalThis.postMessage = message => parentPort.postMessage(message);
globalThis.fetch = async url => new Response(workerData.get(String(url)) ?? null, {
  status: workerData.has(String(url)) ? 200 : 404,
});
await import('../../packages/juliaw/browser/src/worker.mjs');
parentPort.on('message', data => self.onmessage({ data }));
