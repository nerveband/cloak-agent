import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserManager } from '../src/browser.js';
import type { Backend } from '../src/backends.js';

const live = process.env.CLOAK_AGENT_LIVE_BACKENDS === '1';
const backend = (process.env.CLOAK_AGENT_LIVE_BACKEND ?? 'aliasmode') as Backend;
const suite = live ? describe : describe.skip;

const directories: string[] = [];
const servers: http.Server[] = [];
const managers: BrowserManager[] = [];

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'cloak-agent-live-'));
  directories.push(dir);
  return dir;
}

function listen(handler: http.RequestListener): Promise<{ server: http.Server; port: number; origin: string }> {
  const { promise, resolve, reject } = Promise.withResolvers<{ server: http.Server; port: number; origin: string }>();
  const server = http.createServer(handler);
  servers.push(server);
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const port = (server.address() as { port: number }).port;
    resolve({ server, port, origin: `http://127.0.0.1:${port}` });
  });
  return promise;
}

async function fixture() {
  return listen((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/set') {
      const cookie = url.searchParams.get('cookie') ?? 'default';
      response.writeHead(200, { 'Set-Cookie': `session=${cookie}; Path=/`, 'Content-Type': 'text/html' });
      response.end(`<html><body><p id="value">${cookie}</p></body></html>`);
      return;
    }
    if (url.pathname === '/cookie') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ cookie: request.headers.cookie ?? '' }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<html><body><p id="value">fixture</p></body></html>');
  });
}

async function start(manager: BrowserManager, options: Record<string, unknown>) {
  managers.push(manager);
  await manager.launch({ backend, ...options });
  return manager;
}

suite(`live ${backend} backend`, () => {
  afterEach(async () => {
    await Promise.all(managers.splice(0).map(manager => manager.close().catch(() => {})));
  }, 60_000);

  afterAll(async () => {
    await Promise.all(servers.splice(0).map(server => {
      const { promise, resolve } = Promise.withResolvers<void>();
      server.close(() => resolve());
      return promise;
    }));
    await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
  });

  it('runs two keyless sessions at once with isolated cookies', async () => {
    const site = await fixture();
    const [first, second] = await Promise.all([
      start(new BrowserManager(), {}),
      start(new BrowserManager(), {}),
    ]);
    const status = await first.getRuntimeStatus();
    expect(status.backend).toBe(backend);
    expect(status.executablePath).toBeTruthy();
    await first.getPage().goto(`${site.origin}/set?cookie=first`);
    await second.getPage().goto(`${site.origin}/set?cookie=second`);
    expect(await first.getPage().evaluate(() => document.cookie)).toContain('session=first');
    expect(await second.getPage().evaluate(() => document.cookie)).toContain('session=second');
    expect(await second.getPage().evaluate(() => document.cookie)).not.toContain('session=first');
  }, 120_000);

  it('keeps a persistent profile across a restart', async () => {
    const site = await fixture();
    const profile = await tempDir();
    const first = await start(new BrowserManager(), { userDataDir: profile });
    await first.getPage().goto(`${site.origin}/`);
    await first.getPage().evaluate(() => localStorage.setItem('session', 'persisted'));
    await first.close();

    const second = await start(new BrowserManager(), { userDataDir: profile });
    await second.getPage().goto(`${site.origin}/`);
    expect(await second.getPage().evaluate(() => localStorage.getItem('session'))).toBe('persisted');
  }, 120_000);

  it('refuses a second writer on one persistent profile', async () => {
    const profile = await tempDir();
    await start(new BrowserManager(), { userDataDir: profile });
    await expect(new BrowserManager().launch({ backend, userDataDir: profile }))
      .rejects.toThrow(/in use by process/);
  }, 120_000);

  it('routes through an authenticated proxy', async () => {
    let authorization = '';
    const proxy = await listen((request, response) => {
      authorization = String(request.headers['proxy-authorization'] ?? '');
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end('<html><body><p id="value">proxied</p></body></html>');
    });
    const manager = await start(new BrowserManager(), {
      proxy: { server: proxy.origin, username: 'user', password: 'secret' },
    });
    await manager.getPage().goto('http://fixture.invalid/hello');
    expect(await manager.getPage().textContent('#value')).toBe('proxied');
    expect(authorization).toBe(`Basic ${Buffer.from('user:secret').toString('base64')}`);
  }, 120_000);

  it('replays extra HTTP headers across relaunch and resets backend on close', async () => {
    const site = await fixture();
    const manager = await start(new BrowserManager(), {});
    await manager.setExtraHTTPHeaders({ 'X-Backend-Test': 'kept' });
    await manager.launch({ backend });
    let seenHeader = '';
    await manager.getContext().route(`${site.origin}/**`, route => {
      seenHeader = route.request().headers()['x-backend-test'] ?? '';
      return route.fulfill({ contentType: 'text/html', body: '<p id="ok">yes</p>' });
    });
    await manager.getPage().goto(`${site.origin}/check`);
    expect(seenHeader).toBe('kept');
    await manager.close();
    expect((await manager.getRuntimeStatus()).backend).toBe('unset');
  }, 120_000);
});
