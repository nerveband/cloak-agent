import type { BrowserContext } from 'playwright-core';
import type { BrowserManager } from './browser.js';
import { browserStateExists, loadBrowserState, saveBrowserState } from './browser-state.js';
import type { Command } from './protocol.js';

type RestoreOptions = NonNullable<Command['restore']>;
type ActiveRestore = RestoreOptions & { name: string; loadedInto?: BrowserContext; failed?: boolean; saved?: string };
const configurations = new WeakMap<BrowserManager, ActiveRestore>();

export async function configureRestore(browser: BrowserManager, options?: RestoreOptions) {
  const previous = configurations.get(browser);
  if (!options && !previous) return;
  const name = options?.name ?? previous?.name;
  if (!name) throw new Error('Restore options require --restore or an existing restore session.');
  const configuration: ActiveRestore = {
    ...(name === previous?.name ? previous : undefined), ...options, name,
  };
  configurations.set(browser, configuration);
  const context = browser.getContext();
  if (configuration.loadedInto === context) return;
  const target = { sessionName: name };
  try {
    if (await browserStateExists(target)) {
      await loadBrowserState(browser.getPage(), target);
      browser.invalidateSnapshotState();
    }
    configuration.failed = false;
  } catch {
    configuration.failed = true;
    throw new Error('Automatic restore could not load the saved browser state.');
  } finally {
    configuration.loadedInto = context;
    configuration.saved = undefined;
  }
}

export async function saveAutomaticRestore(browser: BrowserManager): Promise<string | undefined> {
  const config = configurations.get(browser);
  if (!config || config.save === 'never' || (config.save !== 'always' && config.failed) || !browser.isLaunched()) return;
  if (config.saved) return config.saved;
  const page = browser.getPage();
  // The configured snapshot belongs to its original browser context.
  if (config.loadedInto !== page.context()) return;
  if (config.save !== 'always') {
    if (config.checkURL) {
      const pattern = config.checkURL.split('*')
        .map(text => text.replace(/[.*+?^$${}()|[\]\\]/g, '\\$&')).join('.*');
      if (!new RegExp(`^${pattern}$`).test(page.url())) return;
    }
    if (config.checkText && !(await page.locator('body').innerText({ timeout: 5000 })).includes(config.checkText)) return;
    if (config.checkFunction && !await page.evaluate(async source => {
      const value: unknown = (0, eval)(source);
      return typeof value === 'function' ? !!(await value()) : !!(await value);
    }, config.checkFunction)) return;
  }
  config.saved = await saveBrowserState(page, { sessionName: config.name });
  return config.saved;
}
