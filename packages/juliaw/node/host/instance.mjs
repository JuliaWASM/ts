import { E } from './kernel.mjs';
import { link as linkHost } from '../../browser/host/instance.mjs';
export * from '../../browser/host/instance.mjs';

export function packageFetch(server) {
  const base = new URL(server);
  const prefix = base.pathname.replace(/\/$/, '') + '/';
  return async (input, init = {}) => {
    const url = new URL(input);
    if (url.origin !== base.origin || !(url.pathname + '/').startsWith(prefix) ||
        !['GET', 'HEAD'].includes(init.method ?? 'GET')) {
      throw Error('Only GET and HEAD to the configured package server are enabled');
    }
    return fetch(url, { ...init, credentials: 'omit', redirect: 'error' });
  };
}

export function link(module, options) {
  const { sys, env } = options;
  const noDNS = (_, done) => queueMicrotask(() => done(-1003)); // EAI_FAIL in the host ABI.
  sys.socket = () => -E.ACCES;
  sys.getaddrinfo = sys.getnameinfo = noDNS;
  if (env.JULIA_PKG_OFFLINE === 'false') sys.fetch = packageFetch(env.JULIA_PKG_SERVER);
  return linkHost(module, options);
}
