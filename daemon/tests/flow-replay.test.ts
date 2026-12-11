import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeCommand } from '../src/actions.js';
import { BrowserManager } from '../src/browser.js';
import { observeFlow } from '../src/flows.js';
import { shapeMismatch, signature } from '../src/flow-response.js';
import { parseCommand } from '../src/protocol.js';

afterEach(() => vi.unstubAllEnvs());

describe('saved flow tiers', () => {
  it('compares recorded types and keys without retaining their values', () => {
    const expected = signature({ rows: [{ label: 'value' }], count: 1 });
    expect(JSON.stringify(expected)).not.toContain('value');
    expect(shapeMismatch(expected, signature({ rows: [{ label: 'another', extra: 1 }], count: 2 }))).toBeUndefined();
    expect(shapeMismatch(expected, signature({ rows: [], count: 0 }))).toBeUndefined();
    expect(shapeMismatch(expected, signature({ rows: [{ label: true }], count: 1 }))).toContain('rows[].label changed');
    expect(shapeMismatch(expected, signature({ count: 0 }), 'response', true)).toContain('rows');
  });

  it('falls back from HTTP to page to UI, projects results, and detects drift', async () => {
    let mode: 'http' | 'page' | 'replay' | 'drift' = 'http';
    let requests = 0;
    const server = createServer((request, response) => {
      if (request.url !== '/items') {
        response.setHeader('content-type', 'text/html');
        response.end(`<button id="load">Load</button><output></output><script>
          load.onclick = async () => {
            const body = await (await fetch('/items', {headers: {'x-csrf-token': 'loopback-fixture'}})).json();
            document.querySelector('output').textContent = Object.keys(body[0])[0];
          };
        </script>`);
        return;
      }
      requests++;
      const accepted = mode === 'http' || mode === 'drift'
        || (mode === 'page' && requests > 1) || request.headers['x-csrf-token'] === 'loopback-fixture';
      response.setHeader('content-type', accepted ? 'application/json' : 'text/html');
      response.end(!accepted ? '<p>Unexpected page</p>' : mode === 'drift' ? '[{"changed":true}]'
        : '[{"name":"fixture","extra":1}]');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture port');
    const root = await mkdtemp(join(tmpdir(), 'cloak-flow-tiers-'));
    vi.stubEnv('CLOAK_AGENT_INSTALL_DIR', root);
    const browser = new BrowserManager();
    const run = async (payload: Record<string, unknown>) => {
      const parsed = parseCommand(JSON.stringify({ id: 'test', ...payload }));
      if (!parsed.ok) throw new Error(parsed.error);
      return observeFlow(browser, parsed.command, () => executeCommand(browser, parsed.command));
    };
    try {
      await browser.launch();
      expect(await run({ action: 'navigate', url: `http://127.0.0.1:${address.port}`, captureFlow: true })).toMatchObject({ ok: true });
      expect(await run({ action: 'snapshot', interactive: true })).toMatchObject({ ok: true });
      expect(await run({ action: 'click', selector: '@e1' })).toMatchObject({ ok: true });
      await browser.getPage().getByText('name', { exact: true }).waitFor();
      for (const name of ['http', 'page', 'replay', 'drift']) {
        expect(await run({ action: 'flow_save', name, from: 1 })).toMatchObject({ ok: true });
      }
      for (const tier of ['http', 'page', 'replay'] as const) {
        mode = tier;
        requests = 0;
        expect(await run({ action: 'flow_run', name: tier, fields: 'name', where: { name: 'FIX' }, limit: 1 })).toMatchObject({
          ok: true, data: { verified: true, steps: [{ tier }], data: { total: 1, matched: 1, items: [{ name: 'fixture' }] } },
        });
        expect(requests).toBe(({ http: 1, page: 2, replay: 3 })[tier]);
      }
      const previous = await run({ action: 'flow_run', name: 'drift' });
      expect(previous).toMatchObject({ ok: true, data: { verified: true } });
      mode = 'drift';
      expect(await run({ action: 'flow_run', name: 'drift' })).toMatchObject({
        ok: false, error: expect.stringContaining('response shape changed'),
      });
      expect(await run({ action: 'flow_list' })).toMatchObject({ ok: true, data: { flows: expect.arrayContaining([
        expect.objectContaining({ name: 'drift', verified: false }),
      ]) } });
    } finally {
      await browser.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});
