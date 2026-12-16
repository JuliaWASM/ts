import { createJulia, prepareDistribution } from './src/index.mjs';

const status = document.querySelector('#status');
try {
  const assets = await prepareDistribution();
  const julia = createJulia({
    ...assets.options,
    terminal: null,
    files: { '/tmp/n.txt': '41' },
    args: ['-e', 'println(parse(Int, read("/tmp/n.txt", String)) + 1)'],
  });
  const out = new TextDecoder();
  julia.on('output', ({ fd, bytes }) => {
    if (fd === 1) document.querySelector('#result').textContent += out.decode(bytes, { stream: true });
  });
  try {
    await julia.boot();
    const end = await julia.done;
    if (end.kind !== 'exit' || end.code !== 0) throw Error(end.kind);
    status.textContent = 'Julia exited successfully';
  } finally {
    await julia.close();
    await assets.release();
  }
} catch (error) { status.textContent = error.message; }
