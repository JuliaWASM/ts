import { startRepl } from './repl.mjs';

const status = document.querySelector('#status');
try {
  const assets = await window.juliaw;
  const terminal = new globalThis.Terminal();
  terminal.open(document.querySelector('#terminal'));
  await startRepl(terminal, assets.options);
  status.textContent = 'Julia is ready';
  terminal.focus();
} catch (error) {
  status.textContent = error.message;
}
