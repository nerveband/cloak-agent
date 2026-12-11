import type { CDPSession, Page } from 'playwright-core';

export type TabKeep = 'live' | 'throttled' | 'frozen';

export class TabLifecycle {
  private readonly state = new WeakMap<Page, { mode: TabKeep; session: CDPSession }>();
  private readonly pending = new WeakMap<Page, Promise<void>>();

  async initialize(page: Page) {
    if (this.state.has(page)) return;
    const session = await page.context().newCDPSession(page);
    try {
      // Playwright enables focus emulation on every Chromium target by default.
      await this.apply(session, 'live', false);
      this.state.set(page, { mode: 'throttled', session });
    } catch (error) {
      await session.detach().catch(() => {});
      throw error;
    }
  }

  mode(page: Page): TabKeep {
    return this.state.get(page)?.mode ?? 'throttled';
  }

  set(page: Page, mode: TabKeep, isActive: () => boolean, headless = false): Promise<void> {
    const next = (this.pending.get(page) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const current = this.state.get(page);
      if (this.mode(page) === mode) return;
      if (mode === 'frozen' && isActive()) throw new Error('Cannot freeze the active tab. Switch to another tab first.');
      const session = current?.session ?? await page.context().newCDPSession(page);
      try {
        if (current) await this.apply(session, current.mode, false);
        if (mode === 'frozen' && !headless) {
          const deadline = Date.now() + 1000;
          for (;;) {
            if (isActive()) throw new Error('Cannot freeze the active tab.');
            if (await page.evaluate(() => document.visibilityState) === 'hidden') break;
            if (Date.now() >= deadline) throw new Error('Only a hidden background tab can be frozen.');
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        }
        await this.apply(session, mode, true);
        this.state.set(page, { session, mode });
      } catch (error) {
        if (current) await this.apply(session, current.mode, true).catch(() => {});
        else await session.detach().catch(() => {});
        throw error;
      }
    });
    this.pending.set(page, next);
    return next;
  }

  async thaw(page: Page) {
    if (this.mode(page) === 'frozen') await this.set(page, 'throttled', () => false);
  }

  private async apply(session: CDPSession, mode: TabKeep, enabled: boolean) {
    if (mode === 'live') await session.send('Emulation.setFocusEmulationEnabled', { enabled });
    if (mode === 'frozen') await session.send('Page.setWebLifecycleState', { state: enabled ? 'frozen' : 'active' });
  }
}
