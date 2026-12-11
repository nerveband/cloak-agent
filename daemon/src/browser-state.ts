import fs from 'node:fs/promises';
import type { BrowserContext, Frame, Page } from 'playwright-core';
import { readStateJSON, resolveStateFile, stateDirectory, statePath, writeStateJSON } from './state-files.js';

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
type StorageItem = { name: string; value: string };
type PortableState = Omit<StorageState, 'origins'> & {
  origins: Array<StorageState['origins'][number] & { sessionStorage?: StorageItem[] }>;
};
type Target = { path?: string; sessionName?: string };
const initScripts = new WeakMap<BrowserContext, Awaited<ReturnType<BrowserContext['addInitScript']>>>();

export async function saveBrowserState(page: Page, target: Target) {
  if (target.sessionName) await fs.mkdir(stateDirectory(), { recursive: true, mode: 0o700 });
  const destination = statePath(target);
  const state: PortableState = await page.context().storageState({ indexedDB: true });
  const session = new Map<string, StorageItem[]>();
  for (const frame of page.frames()) {
    const values = await frame.evaluate(() => {
      const origin = location.origin;
      if (!/^https?:/.test(origin)) return undefined;
      try {
        const items = Object.keys(sessionStorage).map(name => ({ name, value: sessionStorage.getItem(name) ?? '' }));
        return { origin, items };
      } catch { return undefined; }
    }).catch(() => undefined);
    if (values && !session.has(values.origin)) session.set(values.origin, values.items);
  }
  for (const [origin, items] of session) {
    const entry = state.origins.find(entry => entry.origin === origin);
    if (entry) entry.sessionStorage = items;
    else if (items.length) state.origins.push({ origin, localStorage: [], sessionStorage: items });
  }
  return writeStateJSON(destination, state);
}

export async function loadBrowserState(page: Page, target: Target) {
  const { path, data } = await readStateJSON(statePath(target));
  const state = data as PortableState;
  if (!Array.isArray(state?.cookies) || !Array.isArray(state?.origins)) throw new Error('Invalid browser state file.');
  const session = state.origins.filter(entry => Array.isArray(entry?.sessionStorage)).map(entry =>
    ({ origin: entry.origin, items: entry.sessionStorage ?? [] }));
  const context = page.context();
  await context.setStorageState({ cookies: state.cookies,
    origins: state.origins.map(({ sessionStorage: _session, ...entry }) => entry) });
  await initScripts.get(context)?.dispose();
  initScripts.delete(context);
  if (session.length) {
    const script = await context.addInitScript(({ entries }) => {
      const entry = entries.find(item => item.origin === location.origin);
      if (!entry) return;
      try {
        for (const { name, value } of entry.items) {
          if (sessionStorage.getItem(name) === null) sessionStorage.setItem(name, value);
        }
      } catch { /* Chromium can deny storage access in a sandboxed frame. */ }
    }, { entries: session });
    initScripts.set(context, script);
    await Promise.all(page.frames().map((frame: Frame) => frame.evaluate(({ entries }) => {
      const entry = entries.find(item => item.origin === location.origin);
      if (!entry) return;
      try {
        sessionStorage.clear();
        for (const { name, value } of entry.items) sessionStorage.setItem(name, value);
      } catch { /* Chromium can deny storage access in a sandboxed frame. */ }
    }, { entries: session }).catch(() => {})));
  }
  return path;
}

export async function browserStateExists(target: Target) {
  try {
    return (await fs.lstat(await resolveStateFile(statePath(target)))).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
