import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { describe, expect, it } from 'vitest';
import { BrowserManager } from '../src/browser.js';
import { executeCommand } from '../src/actions.js';

function waitFor(socket: WebSocket, predicate: (data: any) => boolean) {
  return new Promise<any>((resolve, reject) => {
    const receive = (wire: Buffer) => {
      const message = JSON.parse(wire.toString());
      if (predicate(message)) {
        socket.off('message', receive);
        socket.off('close', closed);
        resolve(message);
      }
    };
    const closed = () => reject(new Error('DevTools connection closed before the expected message'));
    socket.on('message', receive);
    socket.once('close', closed);
  });
}

async function call(socket: WebSocket, id: number, method: string, params?: object, sessionId?: string) {
  const response = waitFor(socket, message => message.id === id);
  socket.send(JSON.stringify({ id, method, params, sessionId }));
  return response;
}

describe('DevTools inspection server', () => {
  it('serves the bundled frontend and relays isolated page and worker sessions', async () => {
    const fixture = createServer((request, response) => {
      if (request.url === '/worker.js') {
        response.writeHead(200, { 'Content-Type': 'application/javascript' }).end('self.onmessage = () => self.postMessage(42)');
      } else {
        response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Inspect fixture</title><h1>Active page</h1>');
      }
    });
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    const fixtureURL = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;
    const browser = new BrowserManager();
    const command = { action: 'inspect', noOpen: true } as const;
    const run = (id: string) => executeCommand(browser, { id, ...command });
    const ws = (url: string, origin?: string) => new WebSocket(url.replace('http:', 'ws:') + '/ws', { origin });
    try {
      expect(await run('missing')).toMatchObject({ ok: false, error: expect.stringContaining('Browser not launched') });
      await browser.launch();
      const page = browser.getPage();
      await page.goto(fixtureURL);
      const opened = await run('first');
      expect(opened).toMatchObject({ ok: true, data: { opened: true, url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/) } });
      if (!opened.ok) throw new Error(opened.error);
      const { url } = opened.data as { url: string };
      const redirect = await fetch(url, { redirect: 'manual' });
      expect(redirect.status).toBe(302);
      const location = redirect.headers.get('location')!;
      expect(location).toBe(`${url}/devtools/devtools_app.html?ws=${new URL(url).host}/ws`);
      expect(await (await fetch(location)).text()).toContain('<title>DevTools</title>');
      const module = await fetch(url + '/devtools/entrypoints/devtools_app/devtools_app.js');
      expect(module.status).toBe(200);
      expect(module.headers.get('content-type')).toContain('javascript');
      expect((await fetch(url + '/json/list')).status).toBe(404);

      const denied = ws(url, 'http://example.invalid');
      let forbidden: number | undefined;
      denied.on('unexpected-response', (_request, response) => {
        forbidden = response.statusCode;
        denied.terminate();
      });
      await once(denied, 'error').catch(error => { if (!forbidden) throw error; });
      expect(forbidden).toBe(403);

      const first = ws(url, url);
      const second = ws(url);
      try {
        await Promise.all([once(first, 'open'), once(second, 'open')]);
        const firstEvent = waitFor(first, event => event.method === 'Runtime.executionContextCreated');
        const secondEvent = waitFor(second, event => event.method === 'Runtime.executionContextCreated');
        expect(await call(first, 1, 'Runtime.enable')).toHaveProperty('result');
        expect(await call(second, 1, 'Runtime.enable')).toHaveProperty('result');
        await Promise.all([firstEvent, secondEvent]);
        expect(await call(first, 2, 'Runtime.evaluate', { expression: 'document.title' }))
          .toMatchObject({ result: { result: { value: 'Inspect fixture' } } });
        expect(await call(first, 3, 'Invalid.method')).toMatchObject({ error: { code: expect.any(Number) } });

        expect(await call(second, 2, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }))
          .toHaveProperty('result');
        const attached = waitFor(second, event => event.method === 'Target.attachedToTarget' && event.params.targetInfo.type === 'worker');
        await page.evaluate(() => new Promise<void>((resolve, reject) => {
          const worker = new Worker('/worker.js');
          worker.onmessage = () => resolve();
          worker.onerror = reject;
          worker.postMessage('ready');
          Object.assign(globalThis, { fixtureWorker: worker });
        }));
        const { params: { sessionId } } = await attached;
        const worker = await call(second, 3, 'Runtime.evaluate', { expression: 'self.location.protocol' }, sessionId);
        expect(worker.error, JSON.stringify(worker)).toBeUndefined();
        expect(worker).toMatchObject({ sessionId, result: { result: { value: 'http:' } } });

        const viewer = await page.context().newPage();
        await viewer.goto(url, { waitUntil: 'domcontentloaded' });
        await viewer.getByRole('tab', { name: 'Elements', exact: true }).waitFor({ timeout: 7000 });
        await viewer.close();

        const closed = [once(first, 'close'), once(second, 'close')];
        const replacement = await run('second');
        await Promise.all(closed);
        expect(replacement).toMatchObject({ ok: true, data: { opened: true, url: expect.any(String) } });
        if (!replacement.ok) throw new Error(replacement.error);
        const next = (replacement.data as { url: string }).url;
        expect(next).not.toBe(url);
        await expect(fetch(url)).rejects.toThrow();
        expect((await fetch(next, { redirect: 'manual' })).status).toBe(302);
        await browser.close();
        await expect(fetch(next)).rejects.toThrow();
      } finally {
        first.terminate();
        second.terminate();
      }
    } finally {
      await browser.close();
      fixture.closeAllConnections();
      await new Promise<void>(resolve => fixture.close(() => resolve()));
    }
  }, 30_000);
});
