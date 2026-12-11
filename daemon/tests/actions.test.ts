import type { Frame, Page } from 'playwright-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeCommand } from '../src/actions.js';
import { BrowserManager } from '../src/browser.js';

afterEach(() => vi.unstubAllGlobals());

describe('frame and storage actions', () => {
  it('enters a nested iframe by snapshot ref and evaluates in that frame', async () => {
    const browser = new BrowserManager();
    const child = {
      url: () => 'https://child.example/',
      evaluate: vi.fn().mockResolvedValue('child'),
    } as unknown as Frame;
    const dispose = vi.fn();
    const elementHandle = vi.fn().mockResolvedValue({ contentFrame: async () => child, dispose });
    const ref = vi.spyOn(browser, 'getLocatorForRef').mockReturnValue(
      { elementHandle } as unknown as ReturnType<BrowserManager['getLocatorForRef']>,
    );
    const page = { mainFrame: () => ({}) } as unknown as Page;
    vi.spyOn(browser, 'getPage').mockReturnValue(page);
    browser.setActiveFrame({} as Frame);

    const selected = await executeCommand(browser, { id: 'frame', action: 'frame', selector: '@e1' });
    expect(ref).toHaveBeenCalledWith('e1');
    expect(selected).toMatchObject({ ok: true, data: { url: 'https://child.example/' } });
    expect(dispose).toHaveBeenCalledOnce();
    expect(await executeCommand(browser, { id: 'eval', action: 'evaluate', expression: 'window.name' }))
      .toMatchObject({ ok: true, data: { result: 'child' } });
    expect(child.evaluate).toHaveBeenCalledWith('window.name');
  });

  it('preserves special keys in bulk reads and supports an empty key', async () => {
    const entries = new Map([['__proto__', 'value'], ['', 'empty key']]);
    vi.stubGlobal('localStorage', {
      length: entries.size,
      key: (i: number) => [...entries.keys()][i],
      getItem: (key: string) => entries.get(key) ?? null,
    });
    const browser = new BrowserManager();
    vi.spyOn(browser, 'getPage').mockReturnValue({
      evaluate: async (fn: (argument: unknown) => unknown, argument: unknown) => fn(argument),
    } as unknown as Page);

    const command = { id: 'storage', action: 'storage_get', type: 'local' } as const;
    expect(JSON.stringify(await executeCommand(browser, command))).toContain('"__proto__":"value"');
    expect(await executeCommand(browser, { ...command, key: '' }))
      .toMatchObject({ ok: true, data: { key: '', value: 'empty key' } });
  });
});
