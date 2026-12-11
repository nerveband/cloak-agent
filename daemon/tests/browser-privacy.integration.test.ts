import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { BrowserManager } from '../src/browser.js';

it('uses CloakBrowser, omits headless markers on the wire, and prevents proxied STUN in pages and frames', async () => {
  const observed: Record<string, string | string[] | undefined>[] = [];
  const proxy = createServer((request, response) => {
    if (!request.url?.startsWith('http://identity.localhost/')) return void response.writeHead(502).end();
    observed.push(request.headers);
    response.writeHead(200, { 'Content-Type': 'text/html', 'Accept-CH': 'Sec-CH-UA-Full-Version-List' })
      .end(request.url.endsWith('/frame') ? '<p>frame</p>' : '<iframe src="/frame"></iframe>');
  });
  const stun = createSocket('udp4');
  let udpPackets = 0;
  stun.on('message', () => { udpPackets++; });
  proxy.listen(0, '127.0.0.1');
  stun.bind(0, '127.0.0.1');
  await Promise.all([once(proxy, 'listening'), once(stun, 'listening')]);
  const browser = new BrowserManager();
  try {
    await browser.launch({ proxy: { server: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, bypass: '<-loopback>' },
      headless: true, args: ['--force-webrtc-ip-handling-policy=default'] });
    const page = browser.getPage();
    await page.goto('http://identity.localhost/');
    expect(browser.getBrowserIdentity()?.engine).toBe('cloakbrowser');
    for (const frame of page.frames()) {
      const result = await frame.evaluate(async stunPort => {
        const peerAvailable = typeof RTCPeerConnection !== 'undefined';
        if (peerAvailable) {
          const peer = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${stunPort}` }] });
          try {
            peer.createDataChannel('fixture');
            await peer.setLocalDescription(await peer.createOffer());
            await new Promise(resolve => setTimeout(resolve, 300));
          } finally { peer.close(); }
        }
        return { userAgent: navigator.userAgent, peerAvailable, transport: typeof WebTransport };
      }, stun.address().port);
      expect(result.userAgent).toMatch(/Chrome\/\d+/);
      expect(result.userAgent).not.toMatch(/headlesschrome/i);
      expect(result.peerAvailable).toBe(false);
      expect(result.transport).toBe('undefined');
    }
    expect(observed.length).toBeGreaterThanOrEqual(2);
    for (const headers of observed) {
      expect(headers['user-agent']).toMatch(/Chrome\/\d+/);
      for (const [key, value] of Object.entries(headers)) {
        if (key === 'user-agent' || key.startsWith('sec-ch-ua')) expect(String(value)).not.toMatch(/headlesschrome/i);
      }
    }
    expect(udpPackets).toBe(0);
  } finally {
    await browser.close();
    proxy.closeAllConnections();
    await Promise.all([new Promise<void>(resolve => proxy.close(() => resolve())),
      new Promise<void>(resolve => stun.close(() => resolve()))]);
  }
}, 30_000);
