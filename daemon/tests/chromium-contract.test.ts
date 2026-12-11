import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserManager } from '../src/browser.js';
import { executeCommand } from '../src/actions.js';
import { observeFlow } from '../src/flows.js';
import { parseCommand, type Command } from '../src/protocol.js';

describe('Chromium command aliases', () => {
  const browser = new BrowserManager();
  const execute = (value: Record<string, unknown>) => {
    const parsed = parseCommand(JSON.stringify({ id: 'test', ...value }));
    if (!parsed.ok) throw new Error(parsed.error);
    return executeCommand(browser, parsed.command);
  };
  afterEach(async () => {
    vi.unstubAllEnvs();
    await browser.close();
  }, 30_000);

  it('returns a compact text tree with stable and distinct refs', async () => {
    await browser.launch();
    const page = browser.getPage();
    await browser.setContent(`<div id="scope"><button aria-label='Say "hi"'>One</button>
      <button aria-label='Say "hi"'>Two</button><button aria-label="Other">Three</button>
      <button id="unnamed"></button></div>`);
    const opts = { action: 'snapshot', interactive: true, textOnly: true, selector: '#scope' };
    const first = await execute(opts);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.error);
    const refs = [...String(first.data).matchAll(/\[ref=(e\d+)\]/g)].map(match => match[1]);
    expect(refs).toHaveLength(4);
    expect(await Promise.all(refs.map(ref => browser.getLocatorForRef(ref).textContent()))).toEqual(['One', 'Two', 'Three', '']);
    expect(await execute(opts)).toEqual(first);
    await page.locator('#unnamed').evaluate(node => node.replaceWith(node.cloneNode(true)));
    const second = await execute(opts);
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error(second.error);
    expect(String(second.data)).not.toContain(`[ref=${refs[3]}]`);
    expect(await browser.getLocatorForRef(refs[0]).textContent()).toBe('One');
  }, 30_000);

  it('uses the installed Chromium to execute document, input, and setting aliases', async () => {
    await browser.launch();
    expect(await execute({ action: 'setcontent', html: '<input id="field"><div id="target">Fixture</div>' }))
      .toMatchObject({ ok: true, data: { set: true } });
    expect(await execute({ action: 'setvalue', selector: '#field', value: 'given' })).toMatchObject({ ok: true });
    expect(await execute({ action: 'selectall', selector: '#field' })).toMatchObject({ ok: true });
    expect(await execute({ action: 'keyboard', subaction: 'insertText', text: 'replaced' })).toMatchObject({ ok: true });
    expect(await execute({ action: 'inputvalue', selector: '#field' })).toMatchObject({ data: { value: 'replaced' } });
    expect(await execute({ action: 'innertext', selector: '#target' })).toMatchObject({ data: { text: 'Fixture' } });
    expect(await execute({ action: 'content' })).toMatchObject({ data: { html: expect.stringContaining('Fixture') } });
    const created = await execute({ action: 'evalhandle', script: '({value: 17})' });
    if (!created.ok) throw new Error(created.error);
    const { handle } = created.data as { handle: string };
    expect(await execute({ action: 'cdp', method: 'Runtime.callFunctionOn', params: {
      objectId: handle, functionDeclaration: 'function () { return this.value; }', returnByValue: true,
    } })).toMatchObject({ data: { result: { result: { value: 17 } } } });
    expect(await execute({ action: 'timezone', timezoneId: 'America/Chicago' })).toMatchObject({ ok: true });
    await browser.newTab();
    expect(await browser.getPage().evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('America/Chicago');
  }, 30_000);

  it('removes an init script across tabs and preserves batch output ordering', async () => {
    await browser.launch();
    const add = await execute({ action: 'addinitscript', script: 'globalThis.cloakFixture = 19' });
    if (!add.ok) throw new Error(add.error);
    const { identifier } = add.data as { identifier: string };
    await browser.newTab('data:text/html,fixture');
    expect(await browser.getPage().evaluate('globalThis.cloakFixture')).toBe(19);
    expect(await execute({ action: 'removeinitscript', identifier })).toMatchObject({ ok: true });
    await browser.getPage().reload();
    expect(await browser.getPage().evaluate('globalThis.cloakFixture')).toBeUndefined();
    expect(await execute({ action: 'batch', omitCommand: true, bail: true, commands: [
      { args: ['eval'], command: { action: 'evaluate', script: '4 + 5' } },
      { args: ['bad'], error: 'fixture parse error' },
      { args: ['url'], command: { action: 'url' } },
    ] })).toEqual({ id: 'test', ok: true, data: [
      { index: 0, success: true, result: { result: 9 }, error: null },
      { index: 1, success: false, result: null, error: 'fixture parse error' },
    ] });
  }, 30_000);

  it('captures and saves same-origin requests without replaying writes by default', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cloak-flow-'));
    vi.stubEnv('CLOAK_AGENT_INSTALL_DIR', directory);
    try {
      await browser.launch();
      const origin = 'https://fixture.invalid';
      await browser.getContext().route(`${origin}/**`, route => route.fulfill({ contentType: 'application/json', body: '{"ok":true}' }));
      const navigate: Command = { id: 'nav', action: 'navigate', url: origin, captureFlow: true };
      const fetch: Command = { id: 'eval', action: 'evaluate', expression: 'fetch("/submit",{method:"POST"}).then(r=>r.json())' };
      await observeFlow(browser, navigate, () => executeCommand(browser, navigate));
      await observeFlow(browser, fetch, () => executeCommand(browser, fetch));
      expect(await execute({ action: 'flow_steps' })).toMatchObject({ ok: true, data: { steps: expect.arrayContaining([
        expect.objectContaining({ seq: 2, command: 'evaluate', requests: 1 }),
      ]) } });
      expect(await execute({ action: 'flow_save', name: 'review' })).toMatchObject({ ok: true, data: { writes: [
        expect.objectContaining({ method: 'POST' }),
      ] } });
      expect(await execute({ action: 'flow_run', name: 'review' })).toMatchObject({ ok: false, error: expect.stringContaining('--allow-write') });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);
});
