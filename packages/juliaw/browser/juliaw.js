const loaderIntegrity = "sha256-5P0zyv7nhABImnAAdAIlejGQYoIJxqu2rhIbV5YvV3c=";

function api() {
  const url = new URL(import.meta.url);
  if (url.origin === location.origin) return import('./src/index.mjs');
  const github = url.pathname.match(/^\/gh\/JuliaWASM\/ts@v([0-9.]+)\/packages\/juliaw\/browser\//);
  const base = github ? new URL(`/npm/@julialang/juliaw@${github[1]}/browser/`, url) : url;
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('cdn-loader.js', base).href;
    script.crossOrigin = 'anonymous';
    script.integrity = loaderIntegrity;
    script.onload = () => resolve(script.api);
    script.onerror = () => reject(Object.assign(new Error('Could not load the verified Julia loader.'),
      { name: 'JuliaError', code: 'worker', stage: 'load' }));
    document.head.append(script);
  });
}

// A CDN can redirect a minor range to the exact release before module evaluation.
const rangeURL = import.meta.url.replace(/(\/juliaw@\d+\.\d+)\.\d+\/browser\//, '$1/browser/');
const tags = [...document.scripts].filter((script) => script.type === 'module' &&
  (script.src === import.meta.url || script.src === rangeURL));
const emit = (event, detail) => window.dispatchEvent(new CustomEvent('juliaw:' + event, { detail }));
const invalid = (message) => Object.assign(new Error(message), { name: 'JuliaError', code: 'contract', stage: 'load' });

if ('juliaw' in window) {
  emit('error', invalid('window.juliaw is already in use.'));
} else {
  const ready = Promise.resolve().then(async () => {
    if (tags.length !== 1) throw invalid('Install exactly one juliaw.js module tag.');
    const { distribution, mirror, sw, scope, start = 'repl', assets } = tags[0].dataset;
    const options = { distribution, mirror, sw, scope, assets };
    if (start !== 'prepare' && start !== 'repl') throw invalid(`Invalid data-start value: ${start}`);
    const { prepareDistribution, loadJulia } = await api();
    if (start === 'prepare') return prepareDistribution(options);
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
