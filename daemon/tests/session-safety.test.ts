import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserManager } from '../src/browser.js';
import { executeCommand } from '../src/actions.js';
import { loadBrowserState, saveBrowserState } from '../src/browser-state.js';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Native browser regressions, run in the browser integration job.
describe('session page safety', () => {
  let browser: BrowserManager;
  beforeEach(async () => {
    browser = new BrowserManager();
    await browser.launch({ webmcp: true, viewport: { width: 320, height: 240 } });
    await browser.getContext().route('https://review.invalid/**', route => route.fulfill({ contentType: 'text/html', body:
      '<button style="position:absolute;left:0;top:0;width:100px;height:60px" onclick="document.body.dataset.clicked=1">Same</button>' }));
    await browser.getPage().goto('https://review.invalid/');
  }, 60000);
  afterEach(async () => { await browser.close(); }, 60000);

  it('restores saved cookies and local storage in the running browser context', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cloak-state-test-'));
    const path = join(directory, 'state.json');
    const page = browser.getPage();
    try {
      await page.evaluate(() => {
        document.cookie = 'test_session=saved; Secure';
        localStorage.setItem('resume', 'saved');
      });
      expect(await executeCommand(browser, { id: 'save', action: 'state_save', path })).toMatchObject({ ok: true });
      if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
      await browser.getContext().clearCookies();
      await page.evaluate(() => localStorage.clear());

      expect(await executeCommand(browser, { id: 'load', action: 'state_load', path }))
        .toMatchObject({ ok: true, data: { loaded: true } });
      await page.reload();
      expect(await page.evaluate(() => localStorage.getItem('resume'))).toBe('saved');
      expect(await browser.getContext().cookies()).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'test_session', value: 'saved' })]),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('round-trips encrypted cookies and sessionStorage through a fresh daemon browser context', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cloak-encrypted-state-'));
    vi.stubEnv('CLOAK_AGENT_ENCRYPTION_KEY', 'fixture encryption key');
    try {
      const page = browser.getPage();
      await page.evaluate(() => {
        sessionStorage.setItem('restored', 'session fixture');
        document.cookie = 'restore_cookie=fixture; Secure';
      });
      const path = await saveBrowserState(page, { path: join(dir, 'saved.json') });
      expect(path).toMatch(/saved\.json\.enc$/);
      expect((await readFile(path)).includes('session fixture')).toBe(false);
      await browser.launch();
      await loadBrowserState(browser.getPage(), { path: join(dir, 'saved.json') });
      await browser.getContext().route('https://review.invalid/**', route => route.fulfill({ contentType: 'text/html',
        body: '<script>window.seenOnLoad = sessionStorage.getItem("restored")</script>' }));
      const current = browser.getPage();
      await current.goto('https://review.invalid/');
      expect(await current.evaluate(() => (window as unknown as {seenOnLoad: string}).seenOnLoad)).toBe('session fixture');
      expect(await browser.getContext().cookies('https://review.invalid')).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'restore_cookie', value: 'fixture' })]));
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('saves automatic restore only after checks and imports a scoped cURL cookie without executing it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cloak-auto-state-'));
    vi.stubEnv('CLOAK_AGENT_INSTALL_DIR', dir);
    try {
      const file = join(dir, 'cookies.txt');
      await writeFile(file, 'curl https://review.invalid/ -H "Cookie: imported=fixture; separator=a=b"');
      const imported = await executeCommand(browser, { id: 'import', action: 'cookies_import', path: file });
      expect(imported).toMatchObject({ ok: true, data: { set: 2 } });
      const configured = await executeCommand(browser, { id: 'restore', action: 'title', restore: { name: 'checked', checkURL: 'https://review.invalid/*', checkText: 'Same' } });
      expect(configured).toMatchObject({ ok: true });
      const closed = await executeCommand(browser, { id: 'close', action: 'close' });
      expect(closed).toMatchObject({ ok: true, data: { restoreSavedPath: join(dir, 'sessions', 'checked.json') } });
      await browser.launch();
      await executeCommand(browser, { id: 'restore-again', action: 'title', restore: { name: 'checked', save: 'never' } });
      expect(await browser.getContext().cookies('https://review.invalid')).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'separator', value: 'a=b' })]));
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('uses an encrypted named profile without exposing the password in profile metadata', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cloak-auth-profile-'));
    vi.stubEnv('CLOAK_AGENT_INSTALL_DIR', dir);
    vi.stubEnv('CLOAK_AGENT_ENCRYPTION_KEY', 'fixture encryption key');
    try {
      const url = 'https://review.invalid/login';
      await browser.getContext().route(url, route => route.fulfill({ contentType: 'text/html',
        body: '<form><input name="username"><input type="password"><button>Submit</button></form><script>document.querySelector("form").onsubmit=e=>{e.preventDefault();document.body.dataset.sent="yes"}</script>' }));
      await browser.getPage().goto(url);
      const save = await executeCommand(browser, { id: 'save-auth', action: 'auth_save', name: 'review', url,
        username: 'fixture account', password: 'fixture password', submitSelector: 'button' });
      expect(save).toMatchObject({ ok: true, data: { saved: 'review' } });
      const show = await executeCommand(browser, { id: 'show-auth', action: 'auth_show', name: 'review' });
      expect(show).toMatchObject({ ok: true, data: { hasPassword: true } });
      expect(JSON.stringify(show)).not.toContain('fixture password');
      const login = await executeCommand(browser, { id: 'login', action: 'auth_login', name: 'review', noNavigate: true });
      expect(login, JSON.stringify(login)).toMatchObject({ ok: true, data: { loggedIn: true } });
      expect(await browser.getPage().locator('body').getAttribute('data-sent')).toBe('yes');
      const rejected = await executeCommand(browser, { id: 'cross-origin', action: 'auth_login', name: 'review', url: 'https://other.invalid/' });
      expect(rejected).toMatchObject({ ok: false, error: expect.stringContaining('origin') });
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('finds and interacts with elements in the selected frame', async () => {
    const page = browser.getPage();
    await browser.setContent('<iframe id="inner"></iframe>');
    const frame = page.frames()[1];
    await browser.setContent(`
      <label>Editable<input placeholder="Enter account"></label>
      <strong title="Marker">Title match</strong>
      <img alt="Preview">
      <p data-testid="confirmation">Confirmed</p>
      <p class="item">First</p><p class="item">Last</p>
      <select multiple><option value="a">Alpha</option><option value="b">Beta</option></select>
      <button ontouchend="document.body.dataset.tapped='yes'">Tap</button>`, frame);
    expect(await executeCommand(browser, { id: 'frame', action: 'frame', selector: '#inner' })).toMatchObject({ ok: true });
    expect(await executeCommand(browser, { id: 'fill', action: 'getbyplaceholder', placeholder: 'Enter account', subaction: 'fill', value: 'saved' })).toMatchObject({ ok: true });
    expect(await frame.locator('input').inputValue()).toBe('saved');
    for (const [command, result] of [
      [{ action: 'getbylabel', text: 'Editable', subaction: 'count' }, { count: 1 }],
      [{ action: 'getbytitle', text: 'Marker', subaction: 'text' }, { text: 'Title match' }],
      [{ action: 'getbyalttext', text: 'Preview', subaction: 'count' }, { count: 1 }],
      [{ action: 'getbytestid', testId: 'confirmation', subaction: 'text' }, { text: 'Confirmed' }],
      [{ action: 'nth', selector: '.item', index: -1, subaction: 'text' }, { text: 'Last' }],
      [{ action: 'select', selector: 'select', by: 'label', values: ['Alpha', 'Beta'] }, { selected: ['a', 'b'] }],
      [{ action: 'tap', selector: 'button' }, { tapped: 'button' }],
    ] as const) {
      const response = await executeCommand(browser, { id: command.action, ...command } as Parameters<typeof executeCommand>[1]);
      expect(response, JSON.stringify(response)).toMatchObject({ ok: true, data: result });
    }
    expect(await frame.evaluate(() => document.body.dataset.tapped)).toBe('yes');
  });

  it('includes absolute link destinations when requested in interactive snapshots', async () => {
    const page = browser.getPage();
    await browser.setContent('<a href="/detail">Details</a>');
    expect((await browser.getSnapshot({ interactive: true })).tree).not.toContain('url=');
    const snapshot = await browser.getSnapshot({ interactive: true, urls: true });
    expect(snapshot.tree).toMatch(/ref=e[0-9]+, url=https:\/\/review\.invalid\/detail/);
    expect(await browser.getLocatorForRef(Object.keys(snapshot.refs)[0]).count()).toBe(1);
  });

  it('binds cursor hints to actionable refs and draws temporary screenshot annotations', async () => {
    const page = browser.getPage();
    await browser.setContent('<div style="cursor:pointer" onclick="this.dataset.hit=1">Custom control</div><button>Native</button>');
    const { tree, refs } = await browser.getSnapshot({ interactive: true, cursor: true });
    expect(tree).toContain('clickable [cursor:pointer, onclick]');
    const ref = Object.keys(refs).find(ref => refs[ref].name === 'Custom control')!;
    await browser.getLocatorForRef(ref).click();
    expect(await page.locator('div').getAttribute('data-hit')).toBe('1');
    const dir = await mkdtemp(join(tmpdir(), 'cloak-annotation-'));
    try {
      const path = join(dir, 'shot.png');
      const response = await executeCommand(browser, { id: 'annotate', action: 'screenshot', path, annotate: true });
      expect(response, JSON.stringify(response)).toMatchObject({ ok: true, data: { path, annotations: expect.arrayContaining([
        expect.objectContaining({ ref, name: 'Custom control', box: expect.objectContaining({ width: expect.any(Number) }) }),
      ]) } });
      expect((await stat(path)).size).toBeGreaterThan(100);
      expect(await page.locator('[aria-hidden=true]').count()).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('compares previous snapshots and images and leaves a URL comparison on the second page', async () => {
    const page = browser.getPage();
    const dir = await mkdtemp(join(tmpdir(), 'cloak-diff-'));
    try {
      const baseline = join(dir, 'before.png');
      const output = join(dir, 'diff.png');
      await browser.setContent('<body style="background:#fff"><button>Before</button></body>');
      expect(await executeCommand(browser, { id: 'snap', action: 'snapshot', interactive: true })).toMatchObject({ ok: true });
      await page.screenshot({ path: baseline });
      await browser.setContent('<body style="background:#000"><button>After</button></body>');
      const text = await executeCommand(browser, { id: 'diff', action: 'diff_snapshot' });
      expect(text, JSON.stringify(text)).toMatchObject({ ok: true, data: { changed: true, additions: 1, removals: 1 } });
      const image = await executeCommand(browser, { id: 'img', action: 'diff_screenshot', baseline, output });
      expect(image, JSON.stringify(image)).toMatchObject({ ok: true, data: { match: false, diffPath: output } });
      expect((await stat(output)).size).toBeGreaterThan(100);
      const context = browser.getContext();
      await context.route('https://review.invalid/diff/*', route => route.fulfill({ contentType: 'text/html',
        body: `<button>${route.request().url().endsWith('/second') ? 'After' : 'Before'}</button>` }));
      const url1 = 'https://review.invalid/diff/first';
      const url2 = 'https://review.invalid/diff/second';
      const result = await executeCommand(browser, { id: 'urls', action: 'diff_url', url1, url2, screenshot: true });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, data: { url1, url2, snapshot: { changed: true }, screenshot: { match: expect.any(Boolean) } } });
      expect(page.url()).toBe(url2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('exports a HAR with text bodies and can retry after an invalid output directory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cloak-har-test-'));
    try {
      const context = browser.getContext();
      await context.route('https://review.invalid/body.txt', route => route.fulfill({ contentType: 'text/plain', body: 'recorded text' }));
      await context.route('https://review.invalid/body.bin', route => route.fulfill({ contentType: 'application/octet-stream', body: Buffer.from([0, 255, 1]) }));
      expect(await executeCommand(browser, { id: 'start', action: 'har_start', content: 'text' })).toMatchObject({ ok: true });
      expect(await executeCommand(browser, { id: 'duplicate', action: 'har_start' })).toMatchObject({ ok: false });
      await browser.getPage().evaluate(async () => {
        for (const file of ['body.txt', 'body.bin']) {
          await (await fetch(`/${file}`)).arrayBuffer();
        }
      });
      const failed = await executeCommand(browser, { id: 'fail', action: 'har_stop', path: join(directory, 'missing', 'out.har') });
      expect(failed, JSON.stringify(failed)).toMatchObject({ ok: false });
      const path = join(directory, 'out.har');
      const stopped = await executeCommand(browser, { id: 'stop', action: 'har_stop', path });
      expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, data: { path, requestCount: 2 } });
      const { log } = JSON.parse(await readFile(path, 'utf8'));
      expect(log.entries[0].response.content.text).toBe('recorded text');
      expect(log.entries[1].response.content.text).toBeUndefined();
      if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects refs on tab creation, switching, closing, and navigation', async () => {
    const first = browser.getPage();
    const snapshot = await browser.getSnapshot({ interactive: true });
    const ref = Object.keys(snapshot.refs)[0];
    await browser.newTab('https://review.invalid/second');
    expect(() => browser.getLocatorForRef(ref)).toThrow('Unknown ref');
    await browser.getSnapshot({ interactive: true });
    await browser.switchTab(0);
    expect(() => browser.getLocatorForRef(ref)).toThrow('Unknown ref');
    await browser.getSnapshot({ interactive: true });
    await first.goto('https://review.invalid/next');
    expect(() => browser.getLocatorForRef(ref)).toThrow('Unknown ref');
    await browser.getSnapshot({ interactive: true });
    await browser.closeTab(0);
    expect(() => browser.getLocatorForRef(ref)).toThrow('Unknown ref');
  });

  it('manages background tabs, thaws selected tabs, and isolates window cookies', async () => {
    const original = browser.getPage();
    const first = browser.getTabId(original)!;
    await original.evaluate(() => { document.cookie = 'only_first=1; Secure'; });
    const originalContext = browser.getContext();
    const second = await browser.newTab('https://review.invalid/second', 'test-tab');
    const response = await executeCommand(browser, { id: 'freeze', action: 'tab_keep', tabId: first, keep: 'frozen' });
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, data: { tabId: first, keep: 'frozen' } });
    expect(browser.getTabList()[0].keep).toBe('frozen');
    await browser.switchTabTarget(first);
    expect(await original.title()).toBe('');
    expect(browser.getTabList()[0].keep).toBe('throttled');
    const cannotFreeze = await executeCommand(browser, { id: 'active', action: 'tab_keep', keep: 'frozen' });
    expect(cannotFreeze).toMatchObject({ ok: false, error: expect.stringContaining('active tab') });
    await browser.switchTabTarget('test-tab');
    expect(browser.getPage()).toBe(second);
    const isolated = await executeCommand(browser, { id: 'window', action: 'window_new' });
    expect(isolated, JSON.stringify(isolated)).toMatchObject({ ok: true, data: { total: 3 } });
    expect(browser.getContext()).not.toBe(originalContext);
    expect(await browser.getContext().cookies('https://review.invalid')).toEqual([]);
    await browser.switchTabTarget(first);
    expect(browser.getContext()).toBe(originalContext);
    expect(await originalContext.cookies('https://review.invalid')).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'only_first' })]));
  });

  it('replays viewport, media, permissions, and headers after relaunch', async () => {
    // CloakBrowser's fingerprint can supply its own page-visible pixel ratio.
    const passthrough = { args: ['--fingerprint=off'] };
    await browser.launch(passthrough);
    await browser.setViewport({ width: 512, height: 460, deviceScaleFactor: 2 });
    await browser.setMediaEmulation({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await browser.setExtraHTTPHeaders({ 'X-Session-Test': 'present' });
    await browser.grantPermissions(['geolocation'], 'https://review.invalid');
    await browser.launch(passthrough);
    await browser.getContext().route('https://review.invalid/**', route => {
      expect(route.request().headers()['x-session-test']).toBe('present');
      return route.fulfill({ contentType: 'text/html', body: '<input id="text">' });
    });
    await browser.getPage().goto('https://review.invalid/');
    expect(await browser.getPage().evaluate(async () => ({
      width: innerWidth, scale: devicePixelRatio, dark: matchMedia('(prefers-color-scheme: dark)').matches,
      motion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      permission: (await navigator.permissions.query({ name: 'geolocation' })).state,
    }))).toEqual({ width: 512, scale: 2, dark: true, motion: true, permission: 'granted' });
  });

  it('reads and writes the isolated headless Chromium clipboard', async () => {
    await browser.grantPermissions(['clipboard-read', 'clipboard-write'], 'https://review.invalid');
    const starting = await browser.getPage().evaluate(() => navigator.clipboard.readText());
    try {
      const write = await executeCommand(browser, { id: 'write', action: 'clipboard', operation: 'write', text: 'fixture clipboard' });
      expect(write, JSON.stringify(write)).toMatchObject({ ok: true, data: { written: 'fixture clipboard' } });
      const read = await executeCommand(browser, { id: 'read', action: 'clipboard', operation: 'read' });
      expect(read, JSON.stringify(read)).toMatchObject({ ok: true, data: { text: 'fixture clipboard' } });
    } finally {
      await browser.getPage().evaluate(value => navigator.clipboard.writeText(value), starting);
    }
  });

  it('merges sequential media settings on new pages', async () => {
    await browser.setMediaEmulation({ colorScheme: 'dark' });
    await browser.setMediaEmulation({ media: 'print' });
    const page = await browser.newTab('https://review.invalid/media');
    expect(await page.evaluate(() => ({ dark: matchMedia('(prefers-color-scheme:dark)').matches, print: matchMedia('print').matches }))).toEqual({ dark: true, print: true });
  });

  it('sends streamed input to the pictured page even after active-tab changes', async () => {
    const first = browser.getPage();
    await browser.startScreencast(() => {});
    const second = await browser.newTab('https://review.invalid/second');
    await browser.injectMouseEvent({ action: 'click', x: 40, y: 30 });
    expect(await first.evaluate(() => document.body.dataset.clicked)).toBe('1');
    expect(await second.evaluate(() => document.body.dataset.clicked)).toBeUndefined();
    await browser.stopScreencast();
    await expect(browser.injectMouseEvent({ action: 'click', x: 40, y: 30 })).rejects.toThrow('No streamed page');
  });

  it('discovers and invokes real WebMCP tools on a secure frame', async (test) => {
    if (!await browser.getPage().evaluate(() => 'modelContext' in navigator)) {
      expect(await executeCommand(browser, { id: 'unsupported', action: 'webmcp_list' })).toMatchObject({ ok: false, error: expect.stringContaining('WebMCP unsupported') });
      test.skip('Installed browser does not expose WebMCP');
    }
    await browser.getPage().evaluate(`navigator.modelContext.registerTool({name:'echo',description:'Echo input',inputSchema:{type:'object',properties:{value:{type:'string'}}},execute:async({value})=>({content:[{type:'text',text:value}]})})`);
    const list = await executeCommand(browser, { id: 'list', action: 'webmcp_list' });
    expect(list.ok).toBe(true);
    if (!list.ok) throw new Error(list.error);
    expect(list.data).toMatchObject({ origin: 'https://review.invalid', tools: [{ name: 'echo' }] });
    const call = await executeCommand(browser, { id: 'call', action: 'webmcp_call', name: 'echo', arguments: { value: 'proof' } });
    expect(call.ok).toBe(true);
    if (!call.ok) throw new Error(call.error);
    expect(JSON.parse((call.data as { output: string }).output)).toEqual({ content: [{ type: 'text', text: 'proof' }] });
  });

  it('bounds non-resolving WebMCP tools and rejects unknown tools', async (test) => {
    if (!await browser.getPage().evaluate(() => 'modelContext' in navigator)) {
      expect(await executeCommand(browser, { id: 'unsupported', action: 'webmcp_list' })).toMatchObject({ ok: false, error: expect.stringContaining('WebMCP unsupported') });
      test.skip('Installed browser does not expose WebMCP');
    }
    await browser.getPage().evaluate(`navigator.modelContext.registerTool({name:'never',description:'Never resolves',inputSchema:{type:'object'},execute:()=>new Promise(()=>{})})`);
    const missing = await executeCommand(browser, { id: 'missing', action: 'webmcp_call', name: 'missing' });
    expect(missing.ok).toBe(false);
    const timed = await executeCommand(browser, { id: 'timeout', action: 'webmcp_call', name: 'never', timeout: 50 });
    expect(timed.ok).toBe(false);
    if (!timed.ok) expect(timed.error).toContain('timed out');
  });
  it('keeps refs on surviving nodes and never retargets a replaced element', async () => {
    const first = await browser.getSnapshot({ interactive: true });
    const ref = Object.keys(first.refs)[0];
    expect(await executeCommand(browser, { id: 'count-live', action: 'count', selector: `@${ref}` })).toMatchObject({ ok: true, data: { count: 1 } });
    await browser.getPage().evaluate(() => document.body.append(document.createElement('p')));
    expect(Object.keys((await browser.getSnapshot({ interactive: true })).refs)).toContain(ref);
    await browser.getPage().evaluate(() => {
      const button = document.querySelector('button')!;
      button.replaceWith(button.cloneNode(true));
    });
    expect(await executeCommand(browser, { id: 'count-detached', action: 'count', selector: `@${ref}` })).toMatchObject({ ok: true, data: { count: 0 } });
    const fresh = await browser.getSnapshot({ interactive: true });
    expect(Object.keys(fresh.refs)).not.toContain(ref);
  });

  it('scopes snapshots to the selected root including shadow content', async () => {
    await browser.getPage().evaluate(html => { document.body.innerHTML = html; }, '<button>Outside</button><main id="scope"><div><button>Inside</button></div><x-test></x-test></main>');
    await browser.getPage().evaluate(() => document.querySelector('x-test')!.attachShadow({ mode: 'open' }).innerHTML = '<button>Shadow</button>');
    const result = await browser.getSnapshot({ selector: '#scope', interactive: true });
    expect(result.tree).not.toContain('Outside');
    expect(result.tree.match(/Inside/g)).toHaveLength(1);
    expect(result.tree.match(/Shadow/g)).toHaveLength(1);
    const shadowRef = Object.entries(result.refs).find(([, data]) => data.name === 'Shadow')![0];
    expect(await browser.getLocatorForRef(shadowRef).count()).toBe(1);
    const root = await browser.getSnapshot({ selector: '#scope > div > button', interactive: true });
    expect(root.tree).toContain('Inside');
    expect(Object.keys(root.refs)).toHaveLength(1);
  });

  it('assigns distinct stable refs to equally named controls in multiple scopes', async () => {
    await browser.getPage().evaluate(() => {
      document.body.innerHTML = '<section class="scope"><button id="a">Same</button></section><section class="scope"><button id="b">Same</button></section>';
    });
    const options = { selector: '.scope', interactive: true };
    const first = await browser.getSnapshot(options);
    const refs = Object.keys(first.refs);
    expect(refs).toHaveLength(2);
    const ids = await Promise.all(refs.map(ref => browser.getLocatorForRef(ref).getAttribute('id')));
    expect(ids).toEqual(['a', 'b']);
    expect(await browser.getSnapshot(options)).toEqual(first);
  });

  it('sets a scoped cookie with HTTP-only and SameSite attributes', async () => {
    const response = await executeCommand(browser, {
      id: 'cookie',
      action: 'cookies_set',
      cookies: [{ name: 'parity_test', value: 'fixture', secure: true, httpOnly: true, sameSite: 'Strict' }],
    });
    expect(response).toMatchObject({ ok: true, data: { set: 1 } });
    expect(await browser.getContext().cookies('https://review.invalid/')).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'parity_test', httpOnly: true, sameSite: 'Strict', secure: true })]),
    );
  });

  it('saves a download triggered by a command and another completed before the wait', async () => {
    const page = browser.getPage();
    await page.evaluate(() => {
      const link = document.createElement('a');
      link.href = 'data:text/plain,download-proof';
      link.download = 'proof.txt';
      link.id = 'download-proof';
      link.textContent = 'Download proof';
      document.body.replaceChildren(link);
    });
    const directory = await mkdtemp(join(tmpdir(), 'cloak-download-test-'));
    const direct = join(directory, 'direct.txt');
    const delayed = join(directory, 'delayed.txt');
    try {
      const triggered = await executeCommand(browser, {
        id: 'direct', action: 'download', selector: '#download-proof', path: direct, timeout: 5_000,
      });
      expect(triggered.ok, triggered.ok ? undefined : triggered.error).toBe(true);
      const [completed] = await Promise.all([
        page.waitForEvent('download'), page.locator('#download-proof').click(),
      ]);
      await completed.path();
      expect(await executeCommand(browser, {
        id: 'delayed', action: 'waitfordownload', path: delayed,
      })).toMatchObject({ ok: true, data: { path: delayed } });
      expect(await readFile(direct, 'utf8')).toBe('download-proof');
      expect(await readFile(delayed, 'utf8')).toBe('download-proof');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('returns a delta baseline, unchanged revision, reconstructible patch, and forced full tree', async () => {
    const capture = async (extra = {}) => {
      const result = await executeCommand(browser, { id: 'delta', action: 'snapshot', interactive: true, delta: true, ...extra });
      if (!result.ok) throw new Error(result.error);
      return result.data as any;
    };
    const baseline = await capture();
    expect(baseline.baseline).toBe(true);
    const unchanged = await capture();
    expect(unchanged.unchanged).toBe(true);
    expect(unchanged.revision).toBe(baseline.revision);
    expect(unchanged.tree).toBeUndefined();
    await browser.getPage().evaluate(() => document.querySelector('button')!.textContent = 'Changed');
    const changed = await capture();
    const lines = baseline.tree.split('\n');
    lines.splice(changed.delta.start, changed.delta.deleteCount, ...changed.delta.lines);
    expect(lines.join('\n')).toBe((await browser.getSnapshot({ interactive: true })).tree);
    expect((await capture({ full: true })).baseline).toBe(true);
    await browser.getPage().goto('https://review.invalid/next');
    expect((await capture()).baseline).toBe(true);
  });

  it('skips unchanged screenshots without writing a file and isolates capture modes and tabs', async () => {
    const capture = async (extra = {}) => {
      const result = await executeCommand(browser, { id: 'image', action: 'screenshot', ifChanged: true, ...extra });
      if (!result.ok) throw new Error(result.error);
      return result.data as any;
    };
    expect((await capture()).changed).toBe(true);
    const same = await capture({ path: '/missing-directory/should-not-be-written.png' });
    expect(same).toEqual({ changed: false, difference: 0 });
    expect((await capture({ fullPage: true })).changed).toBe(true);
    await browser.getPage().evaluate(() => document.body.style.background = 'red');
    expect((await capture({ threshold: 1 })).changed).toBe(false);
    expect((await capture()).changed).toBe(true);
    await browser.newTab('https://review.invalid/second');
    expect((await capture()).changed).toBe(true);
  });

});
