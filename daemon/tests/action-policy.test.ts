import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ActionPolicy } from '../src/action-policy.js';
import { BrowserManager } from '../src/browser.js';
import { assertDomain, normalizeDomains } from '../src/domain-policy.js';
import { parseCommand, successResponse, type Command } from '../src/protocol.js';

it('parks compound actions, consumes confirmations, and reloads policy before running', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloak-policy-'));
  const path = join(directory, 'policy.json');
  try {
    await writeFile(path, '{"confirm":["navigate"],"deny":["click"]}');
    const policy = new ActionPolicy();
    policy.configure({ actionPolicy: path });
    const command: Command = { id: 'audit', action: 'a11y', url: 'http://127.0.0.1/' };
    const approved = new Set<string>();
    expect(await policy.evaluate(command, approved)).toMatchObject({ ok: true,
      data: { confirmation_required: true, confirmation_id: 'audit', action: 'navigate' } });
    await writeFile(path, '{"deny":["navigate"]}');
    const confirm = { id: 'confirm', action: 'confirm', confirmationId: 'audit' } as const;
    expect(await policy.resolve(confirm, async (saved, accepted) =>
      await policy.evaluate(saved, accepted) ?? successResponse(saved.id, {}))).toMatchObject({
      ok: true, data: { confirmed: true, result: { ok: false, error: expect.stringContaining('denied by policy') } },
    });
    expect(await policy.resolve(confirm, async () => { throw new Error('approval reused'); })).toBeUndefined();
    await rm(path);
    expect(await policy.evaluate(command, approved)).toMatchObject({ ok: false, error: expect.stringContaining('failed to load') });
    expect(await policy.evaluate({ id: 'close', action: 'close' }, approved)).toBeUndefined();
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

it('normalizes domain lists and matches only label boundaries', () => {
  const domains = normalizeDomains([' *.EXAMPLE.com, example.net ']);
  for (const url of ['about:blank', 'https://example.com/', 'https://sub.example.com/', 'http://example.net:3211/']) {
    expect(() => assertDomain(domains, url)).not.toThrow();
  }
  for (const url of ['https://noexample.com/', 'https://example.com.invalid/', 'file:///private/file']) {
    expect(() => assertDomain(domains, url)).toThrow();
  }
  expect(() => normalizeDomains([' , '])).toThrow();
});

it('recovers action controls from the last daemon and understands the upstream wire keys', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloak-policy-store-'));
  const path = join(directory, 'settings.json');
  try {
    const input = parseCommand(JSON.stringify({ id: 'test', action: 'title',
      settings: { 'allowed-domains': ['example.net'], 'confirm-actions': 'click' } }));
    if (!input.ok) throw new Error(input.error);
    const previous = new ActionPolicy();
    previous.configure(input.command.settings);
    await previous.save(path);
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
    const replacement = new ActionPolicy();
    await replacement.restore(path);
    expect(replacement.domains).toEqual(['example.net']);
    expect(await replacement.evaluate({ id: 'next', action: 'click', selector: 'button' }, new Set()))
      .toMatchObject({ ok: true, data: { confirmation_id: 'next' } });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('blocks document redirects and request-client traffic outside the allowed hosts', async () => {
  let deniedRequests = 0;
  const server = createServer((request, response) => {
    if (request.headers.host?.startsWith('localhost:')) deniedRequests++;
    if (request.url === '/redirect') {
      response.writeHead(302, { Location: `http://localhost:${port}/denied` }).end();
    } else response.end('fixture');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback fixture port.');
  const { port } = address;
  const browser = new BrowserManager();
  browser.allowedDomains = ['127.0.0.1'];
  try {
    await browser.launch();
    await browser.getPage().goto(`http://127.0.0.1:${port}/allowed`);
    expect(await browser.getPage().locator('body').innerText()).toBe('fixture');
    const response = await browser.getPage().goto(`http://127.0.0.1:${port}/redirect`).catch(() => null);
    expect(response?.ok() ?? false).toBe(false);
    const forbidden = await browser.getContext().request.get(`http://localhost:${port}/denied`);
    expect(forbidden.status()).toBe(403);
    await forbidden.dispose();
    expect(deniedRequests).toBe(0);
  } finally {
    await browser.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 30_000);
