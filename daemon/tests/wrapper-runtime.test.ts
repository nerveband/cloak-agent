import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserManager } from '../src/browser.js';
import { executeCommand } from '../src/actions.js';
import { parseCommand } from '../src/protocol.js';

describe('CloakBrowser launch contract', () => {
  const browser = new BrowserManager();
  const parse = (options: Record<string, unknown>) => parseCommand(JSON.stringify({ id: 'launch', action: 'launch', ...options }));
  const launch = async (options: Record<string, unknown>) => {
    const result = parse(options);
    if (!result.ok) throw new Error(result.error);
    return executeCommand(browser, result.command);
  };
  afterEach(async () => {
    await browser.close();
    vi.unstubAllEnvs();
  });

  it('rejects unsafe launch overrides and unavailable local build pins', async () => {
    expect(parse({ launchOptions: { chromiumSandbox: false } }).ok).toBe(false);
    expect(await launch({ args: ['--no-sandbox'] })).toMatchObject({ ok: false, error: expect.stringContaining('--no-sandbox') });
    expect(await launch({ browserVersion: '1.2.3.4' })).toMatchObject({ ok: false, error: expect.stringMatching(/not installed|does not match|older than/) });
    const binary = parseCommand('{"id":"binary","action":"stealth_binary"}');
    if (!binary.ok) throw new Error(binary.error);
    expect(await executeCommand(browser, binary.command)).toMatchObject({ ok: true, data: { eligible: true } });
    expect(browser.isLaunched()).toBe(false);
  });

  it('keeps persistent profile seeds and applies explicit locale, time zone and theme', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cloak-wrapper-'));
    try {
      const opts = {
        userDataDir: join(directory, 'profile'), url: 'data:text/html,fixture',
        timezoneId: 'America/Chicago', locale: 'fr-FR', geoip: true, colorScheme: 'dark',
        launchOptions: { timeout: 15_000 }, humanize: true, humanPreset: 'careful',
      };
      expect(await launch(opts)).toMatchObject({ ok: true });
      const readSettings = () => browser.getPage().evaluate(() => ({
        locale: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        dark: matchMedia('(prefers-color-scheme: dark)').matches,
      }));
      expect(await readSettings()).toEqual({ locale: 'fr-FR', timezone: 'America/Chicago', dark: true });
      const seed = join(opts.userDataDir, '.cloakbrowser-seed');
      const first = await readFile(seed, 'utf8');
      expect(await launch(opts)).toMatchObject({ ok: true });
      expect(await readFile(seed, 'utf8')).toBe(first);
      const file = join(directory, 'empty-license');
      await writeFile(file, '', { mode: 0o600 });
      expect(await launch({ licenseFile: file })).toMatchObject({ ok: false, error: expect.stringContaining('empty') });
    } finally {
      await browser.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 40_000);

  it.each([false, true])('runs launch scripts in isolated windows with a persistent profile set to %s', async persistent => {
    const directory = await mkdtemp(join(tmpdir(), 'cloak-launch-script-'));
    try {
      const script = join(directory, 'init.js');
      await writeFile(script, 'globalThis.bootstrapValue = 17;');
      const url = 'data:text/html,<script>globalThis.firstValue = globalThis.bootstrapValue</script>';
      expect(await launch({ url, initScripts: [script],
        ...(persistent ? { userDataDir: join(directory, 'profile') } : {}),
      })).toMatchObject({ ok: true });
      expect(await browser.getPage().evaluate('globalThis.firstValue')).toBe(17);
      const original = browser.getContext();
      await browser.newWindow();
      expect(browser.getContext()).not.toBe(original);
      expect(browser.getContext().browser()).toBe(original.browser());
      await browser.getPage().goto(url);
      expect(await browser.getPage().evaluate('globalThis.firstValue')).toBe(17);
    } finally {
      await browser.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it('routes browser requests through an authenticated proxy and honors bypass rules', async () => {
    const proxyAuthorization = 'Basic ' + Buffer.from('fixture:proxy').toString('base64');
    const proxied = 'http://cloak-proxy.invalid/';
    let authenticatedTunnel = false;
    const server = createServer((request, response) => {
      response.setHeader('Content-Type', 'text/plain');
      if (request.url === proxied && request.headers['proxy-authorization'] === proxyAuthorization) {
        response.end('authenticated upstream');
      } else if (request.url === '/' && request.headers.host === 'cloak-proxy.invalid' && authenticatedTunnel) {
        response.end('authenticated upstream');
      } else if (request.url === '/direct' && !request.headers['proxy-authorization']) {
        response.end('direct origin');
      } else {
        response.writeHead(403).end('unexpected request');
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing proxy fixture address');
    server.on('connect', (request, downstream, head) => {
      if (request.url !== 'cloak-proxy.invalid:80' || request.headers['proxy-authorization'] !== proxyAuthorization) {
        downstream.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      authenticatedTunnel = true;
      const upstream = connect(address.port, '127.0.0.1', () => {
        downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        downstream.pipe(upstream).pipe(downstream);
      });
      downstream.on('error', () => upstream.destroy());
      upstream.on('error', () => downstream.destroy());
    });
    const proxy = `http://127.0.0.1:${address.port}`;
    vi.stubEnv('CLOAK_AGENT_PROXY_USERNAME', 'fixture');
    vi.stubEnv('CLOAK_AGENT_PROXY_PASSWORD', 'proxy');
    try {
      expect(await launch({ proxy, proxyBypass: '127.0.0.1', url: proxied })).toMatchObject({ ok: true });
      expect(await browser.getPage().locator('body').innerText()).toBe('authenticated upstream');
      expect(await (await browser.getContext().request.get(proxied)).text()).toBe('authenticated upstream');
      expect(authenticatedTunnel).toBe(true);
      await browser.getPage().goto(`${proxy}/direct`);
      expect(await browser.getPage().locator('body').innerText()).toBe('direct origin');
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  }, 40_000);
});
