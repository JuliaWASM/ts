import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const blocked = 'http://127.0.0.1:9';

async function chromium(executablePath, profile) {
  const playwright = process.env.JULIAW_PLAYWRIGHT;
  const { chromium } = await import(playwright ? pathToFileURL(playwright).href : 'playwright');
  const browser = await chromium.launchPersistentContext(profile, {
    executablePath, headless: true, proxy: { server: blocked, bypass: '127.0.0.1,localhost' },
    args: ['--disable-background-networking', '--disable-component-update', '--disable-quic',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  const page = browser.pages()[0];
  return {
    async monitorWorker(origin) {
      const session = await browser.browser().newBrowserCDPSession();
      const tracked = new Set();
      const result = { requests: 0, encodedDataLength: 0 };
      session.on('Target.targetCreated', async ({ targetInfo: { targetId, type } }) => {
        if (type !== 'service_worker') return;
        const { sessionId } = await session.send('Target.attachToTarget', { targetId, flatten: false });
        await session.send('Target.sendMessageToTarget', {
          sessionId, message: JSON.stringify({ id: 1, method: 'Network.enable' }),
        });
      });
      session.on('Target.receivedMessageFromTarget', ({ message }) => {
        const { method, params } = JSON.parse(message);
        if (method === 'Network.requestWillBeSent' && params.request.url.startsWith(origin)) tracked.add(params.requestId);
        if (method === 'Network.loadingFinished' && tracked.delete(params.requestId)) {
          result.requests++;
          result.encodedDataLength += params.encodedDataLength;
        }
      });
      await session.send('Target.setDiscoverTargets', { discover: true });
      return result;
    },
    visit: (url) => page.goto(url),
    reload: () => page.reload(),
    eval: (fn, arg) => page.evaluate(fn, arg),
    async type(text) { await page.keyboard.type(text); await page.keyboard.press('Enter'); },
    close: () => browser.close(),
  };
}

async function firefox(executable, profile) {
  const prefs = {
    'network.proxy.type': 1,
    'network.proxy.http': '127.0.0.1',
    'network.proxy.http_port': 9,
    'network.proxy.ssl': '127.0.0.1',
    'network.proxy.ssl_port': 9,
    'network.proxy.no_proxies_on': 'localhost,127.0.0.1',
    'network.dns.disablePrefetch': true,
    'network.trr.mode': 5,
    'browser.sessionhistory.max_total_viewers': 0,
    'network.captive-portal-service.enabled': false,
    'network.connectivity-service.enabled': false,
    'app.update.enabled': false,
    'browser.safebrowsing.malware.enabled': false,
    'browser.safebrowsing.phishing.enabled': false,
    'datareporting.healthreport.uploadEnabled': false,
    'datareporting.policy.dataSubmissionEnabled': false,
    'toolkit.telemetry.enabled': false,
    'extensions.update.enabled': false,
  };
  await writeFile(join(profile, 'user.js'), Object.entries(prefs)
    .map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});\n`).join(''));
  const child = spawn(executable, ['--headless', '--no-remote', '--profile', profile,
    '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const closed = once(child, 'close');
  let socket;
  async function close() {
    socket?.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await closed;
  }
  try {
    const endpoint = await new Promise((resolve, reject) => {
      let stderr = '';
      const timer = setTimeout(() => reject(Error('Firefox BiDi listener did not start.')), 20000);
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', (code) => { clearTimeout(timer); reject(Error(`Firefox exited ${code}`)); });
      child.stderr.on('data', (data) => {
        stderr = (stderr + data).slice(-4096);
        const match = /WebDriver BiDi listening on (ws:\/\/127\.0\.0\.1:\d+)/.exec(stderr);
        if (match) { clearTimeout(timer); resolve(match[1] + '/session'); }
      });
    });
    socket = new WebSocket(endpoint);
    await once(socket, 'open');
    let next = 0;
    const pending = new Map();
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.type === 'success') entry.resolve(message.result);
      else entry.reject(Error(`${message.error}: ${message.message}`));
    });
    function send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++next;
        const timer = setTimeout(() => { pending.delete(id); reject(Error(`Firefox BiDi timed out: ${method}`)); }, 55000);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
    await send('session.new', { capabilities: { alwaysMatch: { browserName: 'firefox' } } });
    const [{ context }] = (await send('browsingContext.getTree')).contexts;
    return {
      visit: (url) => send('browsingContext.navigate', { context, url, wait: 'interactive' }),
      reload: () => send('browsingContext.reload', { context, wait: 'interactive' }),
      type: (text) => send('input.performActions', { context, actions: [{
        type: 'key', id: 'terminal-keyboard',
        actions: [...text, '\uE007'].flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]),
      }] }),
      async eval(fn, arg) {
        const expression = `(async () => JSON.stringify(await (${fn.toString()})(${JSON.stringify(arg)})))()`;
        const result = await send('script.evaluate', { expression, target: { context }, awaitPromise: true });
        if (result.type === 'exception') {
          throw Error(result.exceptionDetails.exception?.value?.message ?? result.exceptionDetails.text);
        }
        return result.result.type === 'undefined' ? undefined : JSON.parse(result.result.value);
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export const launch = (engine, executable, profile) =>
  (engine === 'firefox' ? firefox : chromium)(executable, profile);
