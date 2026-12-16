import { createRepl } from '@julialang/repl';

const status = document.querySelector('#status');
const button = document.querySelector('#run');
const input = document.querySelector('#code');

try {
  const assets = await window.juliaw;
  const term = new globalThis.Terminal({ cols: 80, rows: 24, scrollback: 1000 });
  term.open(document.querySelector('#terminal'));
  const repl = createRepl({ ...assets.options, richDisplay: true });
  const detach = repl.attach(term);
  window.exampleRepl = repl;
  repl.on('crash', (error) => { status.textContent = error.message; });
  repl.on('display', ({ mime, bytes }) => console.info(mime, bytes.length));
  if (button) {
    repl.on('running', () => { button.disabled = true; });
    repl.on('prompt', () => { button.disabled = false; });
    button.addEventListener('click', async () => {
      const selected = input.value.slice(input.selectionStart, input.selectionEnd);
      const line = selected || input.value.slice(0, input.selectionStart).split('\n').at(-1) +
        input.value.slice(input.selectionStart).split('\n')[0];
      if (!line.trim() || /[\r\n]/.test(line)) return;
      button.disabled = true;
      try { await repl.stdin.write('\x1b[200~' + line + '\x1b[201~\r'); }
      catch (error) { status.textContent = error.message; button.disabled = false; }
    });
  }
  try {
    await repl.boot();
    status.textContent = 'Julia is ready';
    if (!input) term.focus();
  } catch (error) {
    detach();
    term.dispose();
    await repl.terminate();
    await assets.release();
    throw error;
  }
} catch (error) {
  status.textContent = error.message;
}
