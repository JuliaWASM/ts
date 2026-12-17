import { JuliaError, VERSION, loadJulia, prepareDistribution } from './src/index.mjs';

// A CDN can redirect a minor range to the exact release before module evaluation.
const minor = VERSION.split('.').slice(0, 2).join('.');
const rangeURL = import.meta.url.replace(`/juliaw@${VERSION}/browser/`, `/juliaw@${minor}/browser/`);
const tags = [...document.scripts].filter((script) => script.type === 'module' &&
  (script.src === import.meta.url || script.src === rangeURL));
const emit = (event, detail) => window.dispatchEvent(new CustomEvent('juliaw:' + event, { detail }));
const invalid = (message) => new JuliaError('contract', message, { stage: 'load' });

if ('juliaw' in window) {
  emit('error', invalid('window.juliaw is already in use.'));
} else {
  const ready = Promise.resolve().then(() => {
    if (tags.length !== 1) throw invalid('Install exactly one juliaw.js module tag.');
    const { distribution, mirror, sw, scope, start = 'repl', assets } = tags[0].dataset;
    const options = { distribution, mirror, sw, scope, assets };
    if (start === 'prepare') return prepareDistribution(options);
    if (start !== 'repl') throw invalid(`Invalid data-start value: ${start}`);
    return loadJulia(options, (detail) => emit('progress', detail));
  }).then((result) => {
    emit('ready', result);
    return result;
  }, (error) => {
    emit('error', error);
    throw error;
  });
  Object.defineProperty(window, 'juliaw', { value: ready });
  ready.catch(() => {});
}
