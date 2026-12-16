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
