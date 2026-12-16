const status = document.querySelector('#status');
const result = document.querySelector('#result');

try {
  const { session, assets } = await window.juliaw;
  performance.mark('julia-first-prompt');
  status.textContent = 'Julia is ready';
  const decoder = new TextDecoder();
  let output = '';
  let running = false;
  session.on('running', () => { running = true; });
  session.on('output', ({ fd, bytes }) => {
    if (fd === 1) output += decoder.decode(bytes, { stream: true });
  });
  const unlisten = session.on('prompt', () => {
    if (running) {
      const evaluated = output.split(/\x1b\]133;C(?:\x07|\x1b\\)/).at(-1).split('\x1b]133;D')[0];
      result.textContent = evaluated.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim() + '\n';
      unlisten();
    }
  });
  const button = document.querySelector('#save');
  if (button) {
    button.disabled = false;
    button.addEventListener('click', async () => {
      button.disabled = true;
      const note = document.querySelector('#offline');
      try {
        await assets.saveOffline();
        const saved = await assets.offlineStatus();
        note.textContent = `Julia is ready offline (${saved.bytes.toLocaleString()} bytes saved).`;
      } catch (error) { note.textContent = error.message; }
      finally { button.disabled = false; }
    });
  }
  await session.stdin.write('\x1b[200~println(1+1)\x1b[201~\r');
} catch (error) {
  status.textContent = error.message;
}
