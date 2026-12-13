import type { Frame, Page } from 'playwright-core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeCommand } from '../src/actions.js';
import { BrowserManager } from '../src/browser.js';

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  delete process.env.CLOAK_AGENT_INSTALL_DIR;
  delete process.env.CLOAK_AGENT_BACKEND;
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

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

  it('honors CLOAK_AGENT_BACKEND on profile_create and counts all backends in profile_list', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cloak-actions-prof-'));
    tempDirs.push(dir);
    process.env.CLOAK_AGENT_INSTALL_DIR = dir;
    process.env.CLOAK_AGENT_BACKEND = 'apostate';
    const browser = new BrowserManager();

    const created = await executeCommand(browser, { id: 'p1', action: 'profile_create', name: 'shop' });
    expect(created).toMatchObject({ ok: true, data: { name: 'shop', backend: 'apostate' } });
    expect(browser.isLaunched()).toBe(false);

    const listed = await executeCommand(browser, { id: 'p2', action: 'profile_list' });
    expect(listed).toMatchObject({
      ok: true,
      data: {
        profiles: ['shop'],
        count: 1,
        byBackend: { cloakbrowser: [], aliasmode: [], apostate: ['shop'] },
      },
    });
  });
});
