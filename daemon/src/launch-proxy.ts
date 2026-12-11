import { Server } from 'proxy-chain';
import type { BrowserLaunchOptions } from './browser.js';

export type LaunchProxy = NonNullable<BrowserLaunchOptions['proxy']>;

export function proxyFromEnvironment(proxy?: LaunchProxy): LaunchProxy | undefined {
  const selected = proxy ?? process.env.CLOAK_AGENT_PROXY;
  if (!selected) return undefined;
  const settings = typeof selected === 'string' ? { server: selected } : selected;
  return {
    server: settings.server,
    username: settings.username ?? process.env.CLOAK_AGENT_PROXY_USERNAME,
    password: settings.password ?? process.env.CLOAK_AGENT_PROXY_PASSWORD,
    bypass: settings.bypass ?? process.env.CLOAK_AGENT_PROXY_BYPASS,
  };
}

export async function prepareProxy(proxy?: LaunchProxy) {
  if (!proxy) return undefined;
  const settings = typeof proxy === 'string' ? { server: proxy } : proxy;
  let url: URL;
  try {
    url = new URL(settings.server.includes('://') ? settings.server : `http://${settings.server}`);
    if (settings.username !== undefined) url.username = settings.username;
    if (settings.password !== undefined) url.password = settings.password;
    if (!['http:', 'https:', 'socks:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:'].includes(url.protocol)) throw new Error();
    if (url.pathname && url.pathname !== '/' || url.search || url.hash) throw new Error();
  } catch {
    throw new Error('Invalid proxy URL. Use an HTTP, HTTPS, or SOCKS server address.');
  }
  if (!url.username && !url.password && (url.protocol === 'http:' || url.protocol === 'https:')) {
    return { proxy: { server: url.origin, bypass: settings.bypass }, close: async () => {} };
  }
  // The wrapper normally puts native proxy credentials in Chromium flags.
  // Forward locally so stock Chrome and Playwright's request client share the
  // proxy and credentials remain in the daemon process.
  const origin = url.href;
  const relay = new Server({
    host: '127.0.0.1', port: 0,
    prepareRequestFunction: () => ({ upstreamProxyUrl: origin }),
  });
  try {
    await relay.listen();
  } catch {
    throw new Error('Could not start the local proxy relay.');
  }
  return {
    proxy: { server: `http://127.0.0.1:${relay.port}`, bypass: settings.bypass },
    close: () => relay.close(true),
  };
}
