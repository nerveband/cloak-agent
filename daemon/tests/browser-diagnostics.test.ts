import { afterEach, describe, expect, it } from 'vitest';
import { BrowserManager } from '../src/browser.js';
import { executeCommand } from '../src/actions.js';

describe('Chromium network and debugging', () => {
  const browser = new BrowserManager();
  afterEach(() => browser.close(), 30_000);

  it('fulfills a cross-origin preflight and captures the response body by request', async () => {
    await browser.launch();
    const context = browser.getContext();
    const page = browser.getPage();
    await context.route('https://fixture.invalid/', route => route.fulfill({ contentType: 'text/html', body: '<h1>Fixture</h1>' }));
    await page.goto('https://fixture.invalid/');
    expect(await executeCommand(browser, { id: 'cors', action: 'route', url: 'api.invalid/mock', resourceType: 'xhr,fetch',
      response: { body: '{"mocked":true}', allowOrigin: 'https://fixture.invalid' },
    })).toMatchObject({ ok: true });
    const response = executeCommand(browser, { id: 'response', action: 'responsebody', url: 'api.invalid/mock' });
    const fetched = page.evaluate(() => fetch('https://api.invalid/mock', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }).then(result => result.json()));
    expect(await fetched).toEqual({ mocked: true });
    expect(await response).toMatchObject({ ok: true, data: { body: '{"mocked":true}', status: 200 } });
    expect(await executeCommand(browser, { id: 'clear', action: 'requests', clear: true })).toMatchObject({ ok: true, data: { count: 0 } });
    expect(browser.getTrackedRequests()).toEqual([]);
  }, 30_000);

  it('audits a scoped document and its frame without replacing the page axe global', async () => {
    await browser.launch();
    const page = browser.getPage();
    await browser.getContext().route('https://fixture.invalid/', route => route.fulfill({
      contentType: 'text/html',
      body: '<div id="scope"><img src="/sample.png"><iframe title="child" src="https://child.invalid/"></iframe></div><script>window.axe = "site-owned"</script>',
    }));
    await browser.getContext().route('https://child.invalid/', route => route.fulfill({
      contentType: 'text/html', body: '<button></button>',
    }));
    await page.goto('https://fixture.invalid/');
    const audit = await executeCommand(browser, { id: 'audit', action: 'a11y', tags: 'wcag2a', selector: '#scope' });
    expect(audit, JSON.stringify(audit)).toMatchObject({ ok: true, data: { violations: expect.arrayContaining([
      expect.objectContaining({ id: 'image-alt' }), expect.objectContaining({ id: 'button-name' }),
    ]) } });
    expect(await page.evaluate('window.axe')).toBe('site-owned');
  }, 30_000);

  it('opts into React instrumentation and reports vitals after navigation', async () => {
    await browser.launch({ enable: ['react-devtools'] });
    const page = browser.getPage();
    await browser.getContext().route('https://fixture.invalid/', route => route.fulfill({
      contentType: 'text/html', body: '<h1>Vitals fixture</h1><script>window.installed = !!window.__REACT_DEVTOOLS_GLOBAL_HOOK__</script>',
    }));
    const result = await executeCommand(browser, { id: 'vitals', action: 'vitals', url: 'https://fixture.invalid/' });
    expect(result).toMatchObject({ ok: true, data: { url: 'https://fixture.invalid/', cls: { score: 0 }, ttfb: expect.any(Number) } });
    expect(await page.evaluate('window.installed')).toBe(true);
    expect(await executeCommand(browser, { id: 'tree', action: 'react_tree' }))
      .toMatchObject({ ok: false, error: expect.stringContaining('renderer') });
  }, 30_000);
});
