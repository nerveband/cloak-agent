import type { BrowserContext, Page } from 'playwright-core';

const proxySwitches = new Set(['--proxy-server', '--proxy-bypass-list', '--proxy-pac-url', '--proxy-auto-detect', '--no-proxy-server']);
const rtcSwitches = [
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--enforce-webrtc-ip-permission-check',
  '--disable-quic',
];

export function browserPrivacyArgs(args: string[], protectWebRTC: boolean): string[] {
  if (args.some(arg => proxySwitches.has(arg.split('=')[0]))) {
    throw new Error('Configure browser proxies with --proxy or CLOAK_AGENT_PROXY.');
  }
  if (!protectWebRTC) return args;
  const protectedKeys = new Set(rtcSwitches.map(arg => arg.split('=')[0]));
  return [...args.filter(arg => !protectedKeys.has(arg.split('=')[0])), ...rtcSwitches];
}

export async function protectPeerConnections(context: BrowserContext) {
  await context.addInitScript(() => {
    for (const key of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) {
      Object.defineProperty(globalThis, key, { value: undefined, writable: false, configurable: false });
    }
  });
}

export function sanitizeBrowserIdentity(value: string): string {
  return value.replace(/headlesschrome/gi, 'Chrome');
}

export function headlessUserAgent(version: string, platform: 'macos' | 'windows' | 'linux') {
  const system = {
    macos: 'Macintosh; Intel Mac OS X 10_15_7',
    windows: 'Windows NT 10.0; Win64; x64',
    linux: 'X11; Linux x86_64',
  }[platform];
  return `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version.split('.')[0]}.0.0.0 Safari/537.36`;
}

export function sanitizeIdentityHeaders(headers: Record<string, string>) {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) =>
    [key,
      /^(user-agent|sec-ch-ua(?:-.+)?)$/i.test(key) ? sanitizeBrowserIdentity(value) : value]));
}

export async function verifyHeadlessIdentity(page: Page) {
  const identity = await page.evaluate(() => {
    const data = navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } };
    return [data.userAgent, ...(data.userAgentData?.brands.map(({ brand }) => brand) ?? [])];
  });
  if (identity.some(value => /headlesschrome/i.test(value))) {
    throw new Error('CloakBrowser exposed a headless browser identity before navigation.');
  }
}
