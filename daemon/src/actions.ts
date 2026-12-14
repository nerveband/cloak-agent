// ---------------------------------------------------------------------------
// Action executor — maps every protocol command to BrowserManager / Playwright
// calls.  70+ actions with dry-run support and AI-friendly error translation.
// ---------------------------------------------------------------------------

import fs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { PNG } from 'pngjs';
import type { Page, Frame, BrowserContext, Locator } from 'playwright-core';
import { devices } from 'playwright-core';
import { validateLicense } from 'cloakbrowser';

import type { Command, Response } from './protocol.js';
import { successResponse, errorResponse, parseCommand, dumpSchema, dumpAllSchemas } from './protocol.js';
import { BrowserManager } from './browser.js';
import { toAIFriendlyError, validateFilePath } from './errors.js';
import { profileOwner, ProfileLockTimeout } from './profile-lock.js';
import { getProfileDir, listProfiles, listProfilesByBackend, ensureProfileDir, detectProfileBackend } from './stealth.js';
import { parseBackend, resolveAliasMode, selectAvailableBackend } from './backends.js';
import { getSnapshotStats, parseRef, type SnapshotOptions } from './snapshot.js';
import { annotateScreenshot } from './annotated-screenshot.js';
import { compareImages, compareSnapshots, decodeImage } from './capture-diff.js';
import { buildLaunchOptions, readLicenseFile } from './launch-options.js';
import { resolveCloakBrowser } from './browser-runtime.js';
import { runWebMCP, WebMCPInvocations } from './webmcp.js';
import { executeStateFileAction, statePath } from './state-files.js';
import { configureRestore, saveAutomaticRestore } from './automatic-restore.js';
import { saveBrowserState, loadBrowserState } from './browser-state.js';
import { readCookieImport } from './cookie-import.js';
import { saveAuthProfile, showAuthProfile, listAuthProfiles, deleteAuthProfile, loginWithProfile } from './auth-profiles.js';
import { dispatchMouse, dispatchKeyboard, swipe } from './native-input.js';
import { registerRoute, unregisterRoutes } from './network-routing.js';
import { inspectReactTree, inspectReactFiber, startReactRenders, stopReactRenders, inspectSuspense, measureVitals } from './browser-diagnostics.js';
import { auditAccessibility } from './accessibility-audit.js';
import { confirmFlow, getSavedFlow, runFlowCommand } from './flows.js';
import { startHAR, stopHAR } from './har.js';
import {
  executeSemanticLocatorSubaction,
  semanticActionLabel,
  semanticSubactionNeedsValue,
} from './semantic-actions.js';

const webMCP = new WeakMap<BrowserManager, WebMCPInvocations>();
function getWebMCP(browser: BrowserManager) {
  const active = webMCP.get(browser) ?? new WebMCPInvocations();
  webMCP.set(browser, active);
  return active;
}

const snapshotHistory = new WeakMap<Frame, Map<string, { tree: string; revision: number; generation: number }>>();
const lastCommandSnapshot = new WeakMap<Page, { frame: Frame; options: SnapshotOptions; tree: string }>();
const screenshotHistory = new WeakMap<Page, Map<string, PNG>>();

const daemonVersion = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8')).version as string;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Resolve a selector string to a Playwright Locator.
 *
 * - If the selector starts with `@` or matches `e\d+`, treat it as a
 *   snapshot ref and resolve via BrowserManager.getLocatorForRef().
 * - Otherwise treat as a CSS / Playwright selector string.
 */
function resolveLocator(
  selector: string,
  browser: BrowserManager,
  page: Page | Frame,
): Locator {
  const ref = parseRef(selector);
  if (ref) {
    return browser.getLocatorForRef(ref);
  }
  return browser.getFrame().locator(selector);
}

/**
 * Dry-run helper: return a success response describing what *would* happen.
 */
function dryRun(id: string, description: string): Response {
  return successResponse(id, { dryRun: true, description });
}

function commandSelector(command: Command): string | undefined {
  return 'selector' in command && typeof command.selector === 'string'
    ? command.selector
    : undefined;
}

function unknownCommandAction(command: never): string {
  return String((command as { action?: unknown }).action);
}

// ---------------------------------------------------------------------------
// Main executor
// ---------------------------------------------------------------------------

/**
 * Execute a validated Command against the given BrowserManager instance.
 *
 * The function signature matches how daemon.ts invokes it:
 *   executeCommand(browserManager, command)
 */
export async function executeCommand(
  browser: BrowserManager,
  command: Command,
  dispatch = (nested: Command): Promise<Response> => executeCommand(browser, nested),
  savedFlow?: Awaited<ReturnType<typeof getSavedFlow>>,
): Promise<Response> {
  const { id } = command;

  try {
    if (browser.isLaunched() && !command.dryRun) {
      if (command.relaunch && !['launch', 'close', 'schema', 'runtime_status', 'profile_create', 'profile_list', 'stealth_binary', 'stealth_license',
        'state_list', 'state_show', 'state_clear', 'state_clean', 'state_rename'].includes(command.action)) {
        const previousURL = browser.getPage().url();
        await saveAutomaticRestore(browser);
        await browser.launch(browser.getLastLaunchOptions() ?? {});
        await configureRestore(browser, command.restore);
        if (command.action !== 'navigate' && previousURL !== 'about:blank') await browser.getPage().goto(previousURL);
      }
      if (command.action !== 'close') await browser.waitForPageSetup();
      if (command.restore && command.action !== 'launch') await configureRestore(browser, command.restore);
    }
    switch (command.action) {
      case 'confirm':
      case 'deny':
        if (command.dryRun) return dryRun(id, `${command.action} a pending flow write`);
        return successResponse(id, await confirmFlow(browser, command.confirmationId, command.action === 'confirm', dispatch));

      case 'flow_list':
      case 'flow_steps':
      case 'flow_save':
      case 'flow_run':
        if (command.dryRun) return dryRun(id, command.action.replaceAll('_', ' '));
        return successResponse(id, await runFlowCommand(browser, command, dispatch, savedFlow));

      case 'batch': {
        const results = [];
        const daemonActions = new Set(['batch', 'close', 'stream_enable', 'stream_disable', 'screencast_start', 'screencast_stop']);
        for (const [index, item] of command.commands.entries()) {
          const identity = command.omitCommand ? { index } : { command: item.args };
          const input = { ...item.command, id: `${id}-${index}`, ...(command.dryRun && { dryRun: true }) };
          const checked = parseCommand(JSON.stringify(input));
          const response = item.error ? errorResponse(input.id, item.error)
            : !checked.ok ? errorResponse(input.id, checked.error)
              : daemonActions.has(checked.command.action)
                ? errorResponse(input.id, `${checked.command.action} cannot run inside a batch`)
                : await dispatch(checked.command);
          results.push(response.ok ? { ...identity, success: true, result: response.data, error: null }
            : { ...identity, success: false, result: null, error: response.error });
          if (!response.ok && command.bail) break;
        }
        return successResponse(id, results);
      }
      case 'webmcp_list':
      case 'webmcp_call': {
        if (command.dryRun) return dryRun(id, command.action === 'webmcp_list' ? 'List WebMCP tools' : `Call WebMCP tool ${command.name}`);
        const page = browser.getPage();
        if (command.action === 'webmcp_list' && (command.tool || command.frameId)) {
          return successResponse(id, await getWebMCP(browser).list(page, command.tool, command.frameId));
        }
        return successResponse(id, await runWebMCP(page, browser.getFrame(), command));
      }
      case 'webmcp_invoke': {
        if (command.dryRun) return dryRun(id, 'Invoke a WebMCP tool');
        const name = command.tool ?? command.name;
        if (!name) throw new Error('WebMCP invoke requires a tool name');
        return successResponse(id, await getWebMCP(browser).invoke(browser.getPage(), name,
          command.params ?? command.arguments ?? command.args ?? {}, command.frameId ?? command.frame, command.detach, command.timeout));
      }
      case 'webmcp_result':
        if (command.dryRun) return dryRun(id, 'Retrieve a WebMCP invocation result');
        return successResponse(id, await getWebMCP(browser).result(command.invocationId, command.timeout));
      case 'webmcp_cancel':
        if (command.dryRun) return dryRun(id, 'Cancel a WebMCP invocation');
        return successResponse(id, await getWebMCP(browser).cancel(command.invocationId));
      // =====================================================================
      // Navigation
      // =====================================================================

      case 'launch': {
        if (command.dryRun) {
          return dryRun(
            id,
            `Launch browser${command.url ? ` and navigate to ${command.url}` : ''} (headless=${command.headless ?? true})`,
          );
        }
        const previousOptions = command.relaunch ? browser.getLastLaunchOptions() ?? {} : {};
        const options = await buildLaunchOptions(command);
        if (browser.isLaunched()) await saveAutomaticRestore(browser);
        await browser.launch({ ...previousOptions, ...options });
        await configureRestore(browser, command.restore);

        // If a URL was provided, navigate to it after launch
        const page = browser.getPage();
        if (command.url) await page.goto(command.url, { waitUntil: command.waitUntil ?? 'domcontentloaded' });

        const identity = browser.getBrowserIdentity();
        return successResponse(id, {
          launched: true,
          backend: identity?.engine,
          ...(identity?.version ? { backendVersion: identity.version } : {}),
          url: page.url(),
          ...(command.url ? { title: await page.title() } : {}),
        });
      }

      case 'navigate': {
        if (!command.url) {
          return errorResponse(id, 'URL is required for navigate');
        }
        if (command.dryRun) {
          return dryRun(id, `Navigate to ${command.url}`);
        }
        const page = browser.getPage();
        if (command.enable?.length) await browser.enableReactDiagnostics();
        const opts: Record<string, unknown> = {};
        if (command.waitUntil) opts.waitUntil = command.waitUntil;
        await page.goto(command.url, opts);
        return successResponse(id, {
          url: page.url(),
          title: await page.title(),
        });
      }

      case 'back': {
        if (command.dryRun) return dryRun(id, 'Go back in browser history');
        const page = browser.getPage();
        const opts: Record<string, unknown> = {};
        if (command.waitUntil) opts.waitUntil = command.waitUntil;
        await page.goBack(opts);
        return successResponse(id, { url: page.url() });
      }

      case 'forward': {
        if (command.dryRun) return dryRun(id, 'Go forward in browser history');
        const page = browser.getPage();
        const opts: Record<string, unknown> = {};
        if (command.waitUntil) opts.waitUntil = command.waitUntil;
        await page.goForward(opts);
        return successResponse(id, { url: page.url() });
      }

      case 'reload': {
        if (command.dryRun) return dryRun(id, 'Reload current page');
        const page = browser.getPage();
        const opts: Record<string, unknown> = {};
        if (command.waitUntil) opts.waitUntil = command.waitUntil;
        await page.reload(opts);
        return successResponse(id, { url: page.url() });
      }

      case 'pushstate': {
        if (command.dryRun) return dryRun(id, `Navigate SPA state to ${command.url}`);
        const page = browser.getPage();
        await page.evaluate((nextUrl) => {
          const next = (window as any).next?.router;
          if (next?.push) return next.push(nextUrl);
          history.pushState({}, '', nextUrl);
          window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        }, command.url);
        return successResponse(id, { url: page.url() });
      }

      case 'close': {
        if (command.dryRun) return dryRun(id, 'Close browser and shut down daemon');
        let saved: string | undefined;
        try { saved = await saveAutomaticRestore(browser); }
        finally { await browser.close(); }
        return successResponse(id, { closed: true, ...(saved && { restoreSavedPath: saved }) });
      }

      case 'url': {
        if (command.dryRun) return dryRun(id, 'Get current page URL');
        const page = browser.getPage();
        return successResponse(id, { url: page.url() });
      }

      case 'title': {
        if (command.dryRun) return dryRun(id, 'Get current page title');
        const page = browser.getPage();
        const t = await page.title();
        return successResponse(id, { title: t });
      }

      // =====================================================================
      // Interactions
      // =====================================================================

      case 'click': {
        if (command.dryRun) return dryRun(id, `Click element "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const opts: Record<string, unknown> = {};
        if (command.button) opts.button = command.button;
        if (command.clickCount) opts.clickCount = command.clickCount;
        if (command.modifiers) opts.modifiers = command.modifiers;
        if (command.position) opts.position = command.position;
        if (command.force) opts.force = command.force;
        await loc.click(opts);
        return successResponse(id, { clicked: command.selector });
      }

      case 'fill': {
        if (command.dryRun) return dryRun(id, `Fill element "${command.selector}" with value`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        await loc.fill(command.value);
        return successResponse(id, { filled: command.selector });
      }

      case 'type': {
        if (command.dryRun) return dryRun(id, `Type text into element "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const opts: Record<string, unknown> = {};
        if (command.delay !== undefined) opts.delay = command.delay;
        await loc.pressSequentially(command.text, opts);
        return successResponse(id, { typed: command.selector });
      }

      case 'check': {
        if (command.dryRun) return dryRun(id, `Check checkbox "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const opts: Record<string, unknown> = {};
        if (command.force) opts.force = command.force;
        await loc.check(opts);
        return successResponse(id, { checked: command.selector });
      }

      case 'uncheck': {
        if (command.dryRun) return dryRun(id, `Uncheck checkbox "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const opts: Record<string, unknown> = {};
        if (command.force) opts.force = command.force;
        await loc.uncheck(opts);
        return successResponse(id, { unchecked: command.selector });
      }

      case 'hover': {
        if (command.dryRun) return dryRun(id, `Hover over element "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const opts: Record<string, unknown> = {};
        if (command.position) opts.position = command.position;
        if (command.modifiers) opts.modifiers = command.modifiers;
        if (command.force) opts.force = command.force;
        await loc.hover(opts);
        return successResponse(id, { hovered: command.selector });
      }

      case 'focus': {
        if (command.dryRun) return dryRun(id, `Focus element "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        await loc.focus();
        return successResponse(id, { focused: command.selector });
      }

      case 'dblclick': {
        if (command.dryRun) return dryRun(id, `Double-click element "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const opts: Record<string, unknown> = {};
        if (command.button) opts.button = command.button;
        if (command.modifiers) opts.modifiers = command.modifiers;
        if (command.position) opts.position = command.position;
        if (command.force) opts.force = command.force;
        await loc.dblclick(opts);
        return successResponse(id, { dblclicked: command.selector });
      }

      case 'tap': {
        if (command.dryRun) return dryRun(id, `Tap "${command.selector}"`);
        const page = browser.getPage();
        const locator = resolveLocator(command.selector, browser, page);
        await locator.click({ trial: true });
        const rect = await locator.boundingBox();
        if (!rect) throw new Error('The tap target is outside the viewport.');
        const session = await page.context().newCDPSession(page);
        try {
          await session.send('Input.dispatchTouchEvent', {
            type: 'touchStart', touchPoints: [{ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }],
          });
          await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } finally {
          await session.detach().catch(() => {});
        }
        return successResponse(id, { tapped: command.selector });
      }

      case 'multiselect':
      case 'select': {
        if (command.dryRun) return dryRun(id, `Select option(s) in "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const values = typeof command.values === 'string' ? [command.values] : command.values;
        const by = command.action === 'select' ? command.by : 'value';
        const options = by === 'label'
          ? values.map(label => ({ label }))
          : by === 'value' ? values.map(value => ({ value })) : values;
        const result = await loc.selectOption(options);
        return successResponse(id, { selected: result });
      }

      case 'upload': {
        if (command.dryRun) return dryRun(id, `Upload ${command.files.length} file(s) to "${command.selector}"`);
        const validatedFiles = command.files.map((f) => validateFilePath(f));
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        await loc.setInputFiles(validatedFiles);
        return successResponse(id, { uploaded: validatedFiles });
      }

      case 'drag': {
        if (command.dryRun) return dryRun(id, `Drag from "${command.source}" to "${command.target}"`);
        const page = browser.getPage();
        const sourceLoc = resolveLocator(command.source, browser, page);
        const targetLoc = resolveLocator(command.target, browser, page);
        await sourceLoc.dragTo(
          targetLoc,
          command.force ? { force: command.force } : undefined,
        );
        return successResponse(id, {
          dragged: { source: command.source, target: command.target },
        });
      }

      case 'press': {
        if (command.dryRun) {
          return dryRun(
            id,
            `Press key "${command.key}"${command.selector ? ` on "${command.selector}"` : ''}`,
          );
        }
        const page = browser.getPage();
        if (command.selector) {
          const loc = resolveLocator(command.selector, browser, page);
          await loc.press(
            command.key,
            command.delay ? { delay: command.delay } : undefined,
          );
        } else {
          await page.keyboard.press(command.key);
        }
        return successResponse(id, { pressed: command.key });
      }

      case 'keydown': {
        if (command.dryRun) return dryRun(id, `Key down: "${command.key}"`);
        const page = browser.getPage();
        await page.keyboard.down(command.key);
        return successResponse(id, { keydown: command.key });
      }

      case 'keyup': {
        if (command.dryRun) return dryRun(id, `Key up: "${command.key}"`);
        const page = browser.getPage();
        await page.keyboard.up(command.key);
        return successResponse(id, { keyup: command.key });
      }

      case 'keyboard_type': {
        if (command.dryRun) return dryRun(id, `Type "${command.text}" with keyboard events`);
        await browser.getPage().keyboard.type(command.text);
        return successResponse(id, { typed: command.text });
      }

      case 'keyboard_inserttext': {
        if (command.dryRun) return dryRun(id, `Insert text "${command.text}"`);
        await browser.getPage().keyboard.insertText(command.text);
        return successResponse(id, { inserted: command.text });
      }

      // =====================================================================
      // Snapshot
      // =====================================================================

      case 'snapshot': {
        if (command.dryRun) return dryRun(id, 'Capture accessibility snapshot of current page');
        if (command.textOnly && (command.delta || command.full)) throw new Error('Snapshot text output cannot be combined with delta or full baselines.');
        const opts = {
          interactive: command.interactive,
          maxDepth: command.maxDepth,
          compact: command.compact,
          selector: command.selector,
          urls: command.urls,
          cursor: command.cursor,
        };
        const frame = browser.getFrame();
        const { tree, refs } = await browser.getSnapshot(opts);
        lastCommandSnapshot.set(browser.getPage(), { frame, options: opts, tree });
        if (command.textOnly) return successResponse(id, tree);
        const stats = getSnapshotStats(tree, refs);
        if (!command.delta && !command.full) return successResponse(id, { tree, stats });
        const key = JSON.stringify(opts);
        const history = snapshotHistory.get(frame) ?? new Map();
        snapshotHistory.set(frame, history);
        const previous = history.get(key);
        const generation = browser.getSnapshotGeneration();
        const baseline = command.full || !previous || previous.generation !== generation;
        const unchanged = !baseline && previous.tree === tree;
        const revision = previous ? previous.revision + (unchanged ? 0 : 1) : 1;
        if (baseline) {
          history.delete(key);
          history.set(key, { tree, revision, generation });
          if (history.size > 16) history.delete(history.keys().next().value!);
          return successResponse(id, { tree, stats, revision, baseline: true, unchanged: false });
        }
        if (unchanged) return successResponse(id, { revision, unchanged: true, stats });
        const before = previous.tree.split('\n');
        const after = tree.split('\n');
        let start = 0;
        while (start < before.length && start < after.length && before[start] === after[start]) start++;
        let end = 0;
        while (end < before.length - start && end < after.length - start && before[before.length - end - 1] === after[after.length - end - 1]) end++;
        history.set(key, { tree, revision, generation });
        return successResponse(id, { revision, baseRevision: previous.revision, unchanged: false, stats,
          delta: { start, deleteCount: before.length - start - end, lines: after.slice(start, after.length - end) } });
      }

      // =====================================================================
      // Screenshot / PDF
      // =====================================================================

      case 'diff_snapshot': {
        if (command.dryRun) return dryRun(id, 'Compare the current snapshot with a baseline');
        const page = browser.getPage();
        const frame = browser.getFrame();
        const requested = {
          selector: command.selector, interactive: command.interactive, compact: command.compact,
          maxDepth: command.maxDepth, urls: command.urls,
        };
        let options: SnapshotOptions = requested;
        let baseline: string;
        if (command.baseline) {
          baseline = await fs.readFile(validateFilePath(command.baseline), 'utf8');
        } else {
          const previous = lastCommandSnapshot.get(page);
          if (!previous) throw new Error('no_baseline: run snapshot first or pass --baseline <file>.');
          if (previous.frame !== frame || Object.entries(requested).some(([key, value]) =>
            value !== undefined && value !== previous.options[key as keyof SnapshotOptions])) {
            throw new Error('baseline_mismatch: snapshot frame or options differ. Run snapshot or pass --baseline <file>.');
          }
          options = previous.options;
          baseline = previous.tree;
        }
        const { tree } = await browser.getSnapshot(options);
        const result = compareSnapshots(baseline, tree);
        lastCommandSnapshot.set(page, { frame, options, tree });
        return successResponse(id, result);
      }

      case 'diff_url': {
        if (command.dryRun) return dryRun(id, 'Compare snapshots of two URLs');
        if (command.fullPage && !command.screenshot) throw new Error('fullPage requires screenshot.');
        const page = browser.getPage();
        browser.setActiveFrame(null);
        const options = { selector: command.selector, compact: command.compact, maxDepth: command.maxDepth };
        await page.goto(command.url1, { waitUntil: command.waitUntil });
        const first = await browser.getSnapshot(options);
        const before = command.screenshot ? PNG.sync.read(await page.screenshot({ fullPage: command.fullPage })) : undefined;
        await page.goto(command.url2, { waitUntil: command.waitUntil });
        const second = await browser.getSnapshot(options);
        const snapshot = compareSnapshots(first.tree, second.tree);
        const { diff: _patch, ...counts } = snapshot;
        const screenshot = before && { ...compareImages(before,
          PNG.sync.read(await page.screenshot({ fullPage: command.fullPage }))).data, diffPath: null };
        return successResponse(id, {
          url1: command.url1, url2: command.url2, snapshot1: first.tree, snapshot2: second.tree, snapshot,
          diff: { ...counts, identical: !counts.changed, deletions: counts.removals },
          ...(screenshot && { screenshot }),
        });
      }

      case 'diff_screenshot': {
        if (command.dryRun) return dryRun(id, 'Compare a screenshot with an image baseline');
        const baseline = decodeImage(await fs.readFile(validateFilePath(command.baseline)));
        const page = browser.getPage();
        const target = command.selector ? resolveLocator(command.selector, browser, page) : page;
        const current = PNG.sync.read(await target.screenshot({ fullPage: command.fullPage }));
        const result = compareImages(baseline, current, command.threshold, !!command.output);
        const path = command.output ? validateFilePath(command.output) : null;
        if (path && result.image) await fs.writeFile(path, PNG.sync.write(result.image), { mode: 0o600 });
        return successResponse(id, { ...result.data, diffPath: path });
      }

      case 'screenshot': {
        if (command.dryRun) {
          return dryRun(
            id,
            `Take screenshot${command.path ? ` and save to ${command.path}` : ' (base64)'}`,
          );
        }
        if (command.threshold !== undefined && !command.ifChanged) throw new Error('threshold requires ifChanged');
        const type = command.format ?? command.type;
        if (command.ifChanged && type === 'jpeg') throw new Error('ifChanged requires PNG captures');
        const page = browser.getPage();
        const opts: Record<string, unknown> = {};
        if (command.fullPage !== undefined) opts.fullPage = command.fullPage;
        if (type) opts.type = type;
        if (type === 'jpeg') opts.quality = command.quality ?? 80;
        let validPath = command.path ? validateFilePath(command.path) : undefined;
        const requestedDirectory = command.outputDir ?? command.screenshotDir;
        if (!validPath && (requestedDirectory || command.annotate)) {
          const outputDirectory = validateFilePath(requestedDirectory ??
            join(process.env.CLOAK_AGENT_INSTALL_DIR || join(homedir(), '.cloak-agent'), 'tmp', 'screenshots'));
          await fs.mkdir(outputDirectory, { recursive: true, mode: 0o700 });
          validPath = join(outputDirectory, `screenshot-${Date.now()}.${type === 'jpeg' ? 'jpg' : 'png'}`);
        }
        if (command.ifChanged && validPath && !validPath.toLowerCase().endsWith('.png')) throw new Error('ifChanged requires a .png output path');
        const target = command.selector ? resolveLocator(command.selector, browser, page) : page;
        if (!command.ifChanged && validPath && !command.annotate) {
          await target.screenshot({ ...opts, path: validPath });
          return successResponse(id, { path: validPath });
        }
        const annotated = command.annotate ? await annotateScreenshot(browser, page, target, command.fullPage ?? false) : undefined;
        let buffer: Buffer;
        try { buffer = await target.screenshot(opts); }
        finally { await annotated?.remove().catch(() => {}); }
        const annotationData = annotated?.annotations.length ? { annotations: annotated.annotations } : {};
        let commit: (() => void) | undefined;
        let comparison: Record<string, unknown> = {};
        if (command.ifChanged) {
          const image = PNG.sync.read(buffer);
          const history = screenshotHistory.get(page) ?? new Map<string, PNG>();
          screenshotHistory.set(page, history);
          const key = JSON.stringify([command.selector ?? null, command.fullPage ?? false, command.annotate ?? false]);
          const previous = history.get(key);
          let difference = 1;
          if (previous && previous.width === image.width && previous.height === image.height) {
            let changed = 0;
            for (let i = 0; i < image.data.length; i += 4) {
              if (image.data[i] !== previous.data[i] || image.data[i + 1] !== previous.data[i + 1] || image.data[i + 2] !== previous.data[i + 2] || image.data[i + 3] !== previous.data[i + 3]) changed++;
            }
            difference = changed / (image.width * image.height);
            if (difference <= (command.threshold ?? 0)) return successResponse(id, { changed: false, difference });
          }
          comparison = { changed: true, difference };
          commit = () => {
            history.delete(key);
            history.set(key, image);
            let bytes = 0;
            for (const cached of [...history.values()].reverse()) bytes += cached.data.length;
            while (history.size > 16 || bytes > 64 * 1024 * 1024) {
              const oldest = history.keys().next().value!;
              bytes -= history.get(oldest)!.data.length;
              history.delete(oldest);
            }
          };
        }
        if (validPath) {
          await fs.writeFile(validPath, buffer);
          commit?.();
          return successResponse(id, { path: validPath, ...comparison, ...annotationData });
        }
        commit?.();
        return successResponse(id, { base64: buffer.toString('base64'), type: type ?? 'png', ...comparison, ...annotationData });
      }

      case 'pdf': {
        if (command.dryRun) {
          return dryRun(
            id,
            `Generate PDF${command.path ? ` at ${command.path}` : ''}`,
          );
        }
        const page = browser.getPage();
        const opts: Record<string, unknown> = {};
        if (command.format) opts.format = command.format;
        if (command.landscape !== undefined) opts.landscape = command.landscape;
        if (command.path) {
          const validPath = validateFilePath(command.path);
          opts.path = validPath;
          await page.pdf(opts);
          return successResponse(id, { path: validPath });
        }
        const buffer = await page.pdf(opts);
        return successResponse(id, { base64: buffer.toString('base64') });
      }

      // =====================================================================
      // Evaluate
      // =====================================================================

      case 'content':
        if (command.dryRun) return dryRun(id, 'Read document HTML');
        return successResponse(id, { html: await browser.getFrame().content(), origin: browser.getFrame().url() });

      case 'setcontent':
        if (command.dryRun) return dryRun(id, 'Replace document HTML');
        await browser.setContent(command.html);
        browser.invalidateSnapshotState();
        return successResponse(id, { set: true });

      case 'clear':
      case 'selectall':
      case 'innertext':
      case 'setvalue':
      case 'dispatch':
      case 'find': {
        if (command.dryRun) return dryRun(id, `${command.action} on "${command.selector}"`);
        const locator = resolveLocator(command.selector, browser, browser.getFrame());
        if (command.action === 'find') {
          const elements = await locator.evaluateAll(nodes => nodes.map((node, index) => ({
            index, tagName: node.tagName.toLowerCase(), text: node.textContent?.trim().slice(0, 100) ?? '',
            visible: Boolean(node.getClientRects().length),
          })));
          return successResponse(id, { elements, selector: command.selector });
        }
        if (command.action === 'innertext') return successResponse(id, { text: await locator.innerText() });
        if (command.action === 'clear') {
          await locator.clear();
          return successResponse(id, { cleared: command.selector });
        }
        if (command.action === 'selectall') {
          await locator.selectText();
          return successResponse(id, { selected: command.selector });
        }
        if (command.action === 'setvalue') {
          await locator.fill(command.value);
          return successResponse(id, { set: command.selector, value: command.value });
        }
        const event = command.event ?? command.eventType;
        if (!event) throw new Error('dispatch requires an event');
        await locator.dispatchEvent(event, command.eventInit);
        return successResponse(id, { dispatched: event, selector: command.selector });
      }

      case 'addscript':
      case 'addstyle': {
        if (command.dryRun) return dryRun(id, `Apply ${command.action} to the active frame`);
        const content = command.content ?? (command.action === 'addscript' ? command.source ?? command.script : command.css);
        if (command.url === undefined && content === undefined) throw new Error(`${command.action} requires content or a URL`);
        const options = command.url === undefined ? { content } : { url: command.url };
        const handle = command.action === 'addscript'
          ? await browser.getFrame().addScriptTag(options) : await browser.getFrame().addStyleTag(options);
        await handle.dispose();
        return successResponse(id, { added: true });
      }

      case 'addinitscript': {
        if (command.dryRun) return dryRun(id, 'Register a browser init script');
        const script = command.script ?? command.source ?? command.content;
        if (script === undefined) throw new Error('addinitscript requires a script');
        return successResponse(id, { added: true, identifier: await browser.registerInitScript(script) });
      }

      case 'removeinitscript':
        if (command.dryRun) return dryRun(id, 'Remove a browser init script');
        await browser.removeInitScript(command.identifier);
        return successResponse(id, { removed: true, identifier: command.identifier });

      case 'evalhandle': {
        if (command.dryRun) return dryRun(id, 'Evaluate JavaScript and return an object handle');
        const response = await browser.sendCDP('Runtime.evaluate', { expression: command.script, returnByValue: false, awaitPromise: true }) as { result: { objectId?: string }; exceptionDetails?: { text: string; exception?: { description?: string } } };
        if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
        return successResponse(id, { handle: response.result.objectId ?? '' });
      }

      case 'expose':
        if (command.dryRun) return dryRun(id, 'Expose a CDP binding on the active page');
        await browser.sendCDP('Runtime.addBinding', { name: command.name });
        return successResponse(id, { exposed: command.name });

      case 'pause':
        if (command.dryRun) return dryRun(id, 'Keep the browser open for inspection');
        return successResponse(id, { paused: true, note: 'Use DevTools to inspect. The daemon remains running.' });

      case 'inspect':
        if (command.dryRun) return dryRun(id, 'Open Chromium DevTools');
        return successResponse(id, await browser.openDevTools(command.noOpen));

      case 'bringtofront':
        if (command.dryRun) return dryRun(id, 'Bring the active tab to the front');
        await browser.getPage().bringToFront();
        return successResponse(id, { broughtToFront: true });

      case 'mainframe':
        if (command.dryRun) return dryRun(id, 'Select the top frame');
        browser.setActiveFrame(null);
        return successResponse(id, { frame: 'main' });

      case 'timezone': {
        if (command.dryRun) return dryRun(id, 'Change the browser time zone');
        const timezone = command.timezoneId ?? command.timezone;
        if (!timezone) throw new Error('timezone requires a time zone ID');
        await browser.setNavigatorSettings({ timezone });
        return successResponse(id, { timezoneId: timezone });
      }

      case 'locale':
        if (command.dryRun) return dryRun(id, 'Change the browser locale');
        await browser.setNavigatorSettings({ locale: command.locale });
        return successResponse(id, { locale: command.locale });

      case 'useragent':
      case 'user_agent':
        if (command.dryRun) return dryRun(id, 'Change the browser user agent');
        await browser.setNavigatorSettings({ userAgent: command.userAgent });
        return successResponse(id, { userAgent: command.userAgent });

      case 'inserttext':
        if (command.dryRun) return dryRun(id, 'Insert text');
        await browser.getPage().keyboard.insertText(command.text);
        return successResponse(id, { inserted: true });

      case 'keyboard':
        if (command.dryRun) return dryRun(id, 'Send keyboard input');
        if (command.subaction === 'type' && command.text !== undefined) {
          await browser.getPage().keyboard.type(command.text);
          return successResponse(id, { typed: command.text });
        }
        if (command.subaction === 'insertText' && command.text !== undefined) {
          return executeCommand(browser, { id, action: 'inserttext', text: command.text });
        }
        if (command.subaction) throw new Error('keyboard input requires text');
        return successResponse(id, await dispatchKeyboard(browser, command));

      case 'input_keyboard':
        if (command.dryRun) return dryRun(id, 'Dispatch keyboard input');
        return successResponse(id, await dispatchKeyboard(browser, command));

      case 'input_mouse':
      case 'mouse':
        if (command.dryRun) return dryRun(id, 'Dispatch pointer input');
        return successResponse(id, await dispatchMouse(browser, command));

      case 'input_touch': {
        if (command.dryRun) return dryRun(id, 'Dispatch touch input');
        const type = command.type ?? 'touchStart';
        await browser.sendCDP('Input.dispatchTouchEvent', { type, touchPoints: command.touchPoints ?? [] });
        return successResponse(id, { dispatched: type });
      }

      case 'swipe':
        if (command.dryRun) return dryRun(id, 'Dispatch a touch swipe');
        return successResponse(id, await swipe(browser, command));

      case 'video_start': {
        if (command.dryRun) return dryRun(id, 'Start recording video');
        if (!command.path) throw new Error('video_start requires an output path');
        const recording = await browser.startRecording(validateFilePath(command.path), command.fps, command);
        return successResponse(id, { started: true, fps: recording.fps });
      }

      case 'video_stop':
        if (command.dryRun) return dryRun(id, 'Stop recording video');
        if (!browser.recordingStatus().active) return successResponse(id, { stopped: false });
        return executeCommand(browser, { id, action: 'recording_stop' });

      case 'screencast_start':
      case 'screencast_stop':
      case 'stream_enable':
      case 'stream_disable':
      case 'stream_status':
      case 'session_info':
        if (command.dryRun) return dryRun(id, command.action.replaceAll('_', ' '));
        throw new Error(`${command.action} requires a running daemon`);

      case 'evaluate': {
        if (command.dryRun) return dryRun(id, 'Evaluate JavaScript expression in the selected frame');
        const expression = command.expression ?? command.script;
        if (expression === undefined) throw new Error('evaluate requires an expression');
        const result = await browser.getFrame().evaluate(expression);
        return successResponse(id, { result });
      }

      case 'read': {
        if (command.dryRun) return dryRun(id, `Read agent-friendly page text${command.url ? ` from ${command.url}` : ''}`);
        const page = browser.getPage();
        if (command.url) await page.goto(command.url, { waitUntil: 'domcontentloaded' });
        const text = await page.locator('body').innerText();
        return successResponse(id, { url: page.url(), title: await page.title(), text });
      }

      case 'cdp': {
        if (command.dryRun) return dryRun(id, `Send CDP method ${command.method}`);
        const result = await browser.sendCDP(command.method, command.params ?? {});
        return successResponse(id, { method: command.method, result });
      }

      // =====================================================================
      // Wait
      // =====================================================================

      case 'download':
      case 'waitfordownload': {
        if (command.dryRun) return dryRun(id, 'Wait for a browser download');
        const path = command.path === undefined ? undefined : validateFilePath(command.path);
        const page = browser.getPage();
        const locator = command.action === 'download'
          ? resolveLocator(command.selector, browser, page) : undefined;
        const download = await browser.waitForDownload(page, command.timeout ?? 25_000, locator);
        if (path === undefined) {
          return successResponse(id, { path: await download.path(), filename: download.suggestedFilename() });
        }
        await fs.mkdir(dirname(path), { recursive: true });
        const directory = await fs.mkdtemp(join(dirname(path), '.cloak-download-'));
        try {
          const temporary = join(directory, 'download');
          await download.saveAs(temporary);
          await fs.rename(temporary, path);
        } finally {
          await fs.rm(directory, { recursive: true, force: true });
        }
        return successResponse(id, { path, filename: download.suggestedFilename() });
      }

      case 'wait': {
        if (command.dryRun) {
          if (command.selector) {
            return dryRun(
              id,
              `Wait for element "${command.selector}" to be ${command.state ?? 'visible'}`,
            );
          }
          return dryRun(id, `Wait for ${command.timeout ?? 1000}ms`);
        }
        const page = browser.getPage();
        if (command.selector) {
          const loc = resolveLocator(command.selector, browser, page);
          const opts: Record<string, unknown> = {};
          if (command.state) opts.state = command.state;
          if (command.timeout !== undefined) opts.timeout = command.timeout;
          await loc.waitFor(opts);
          return successResponse(id, {
            waited: command.selector,
            state: command.state ?? 'visible',
          });
        }
        const timeout = command.timeout ?? 1000;
        await page.waitForTimeout(timeout);
        return successResponse(id, { waited: `${timeout}ms` });
      }

      case 'waitforurl': {
        if (command.dryRun) return dryRun(id, `Wait for URL to match "${command.url}"`);
        const page = browser.getPage();
        const opts: Record<string, unknown> = {};
        if (command.timeout !== undefined) opts.timeout = command.timeout;
        await page.waitForURL(command.url, opts);
        return successResponse(id, { url: page.url() });
      }

      case 'waitforloadstate': {
        if (command.dryRun) return dryRun(id, `Wait for load state "${command.state ?? 'load'}"`);
        const page = browser.getPage();
        const state = (command.state ?? 'load') as 'load' | 'domcontentloaded' | 'networkidle';
        const opts: Record<string, unknown> = {};
        if (command.timeout !== undefined) opts.timeout = command.timeout;
        await page.waitForLoadState(state, opts);
        return successResponse(id, { state });
      }

      case 'waitforfunction': {
        if (command.dryRun) return dryRun(id, 'Wait for JavaScript function to return truthy');
        const page = browser.getPage();
        const opts: Record<string, unknown> = {};
        if (command.timeout !== undefined) opts.timeout = command.timeout;
        await page.waitForFunction(command.expression, null, opts);
        return successResponse(id, { expression: command.expression, resolved: true });
      }

      // =====================================================================
      // Scroll
      // =====================================================================

      case 'scroll': {
        if (command.dryRun) {
          return dryRun(
            id,
            `Scroll ${command.selector ? `element "${command.selector}"` : 'page'} to (${command.x ?? 0}, ${command.y ?? 0})`,
          );
        }
        const page = browser.getPage();
        const scrollX = command.x ?? 0;
        const scrollY = command.y ?? 0;

        if (command.selector) {
          const loc = resolveLocator(command.selector, browser, page);
          await loc.evaluate(
            (el: Element, args: { x: number; y: number }) => {
              el.scrollTo(args.x, args.y);
            },
            { x: scrollX, y: scrollY },
          );
          return successResponse(id, {
            scrolled: command.selector,
            x: scrollX,
            y: scrollY,
          });
        }

        await page.evaluate(
          (args: { x: number; y: number }) => {
            window.scrollTo(args.x, args.y);
          },
          { x: scrollX, y: scrollY },
        );
        return successResponse(id, { scrolled: 'window', x: scrollX, y: scrollY });
      }

      case 'scrollintoview': {
        if (command.dryRun) return dryRun(id, `Scroll element "${command.selector}" into view`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        await loc.scrollIntoViewIfNeeded();
        return successResponse(id, { scrolledIntoView: command.selector });
      }

      // =====================================================================
      // Element info
      // =====================================================================

      case 'gettext': {
        if (command.dryRun) return dryRun(id, `Get text content of "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const text = await loc.textContent();
        return successResponse(id, { text });
      }

      case 'innerhtml': {
        if (command.dryRun) return dryRun(id, `Get innerHTML of "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const html = await loc.innerHTML();
        return successResponse(id, { html });
      }

      case 'inputvalue': {
        if (command.dryRun) return dryRun(id, `Get input value of "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const value = await loc.inputValue();
        return successResponse(id, { value });
      }

      case 'getattribute': {
        if (command.dryRun) return dryRun(id, `Get attribute "${command.name}" of "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const value = await loc.getAttribute(command.name);
        return successResponse(id, { attribute: command.name, value });
      }

      case 'isvisible': {
        if (command.dryRun) return dryRun(id, `Check if "${command.selector}" is visible`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const visible = await loc.isVisible();
        return successResponse(id, { visible });
      }

      case 'isenabled': {
        if (command.dryRun) return dryRun(id, `Check if "${command.selector}" is enabled`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const enabled = await loc.isEnabled();
        return successResponse(id, { enabled });
      }

      case 'ischecked': {
        if (command.dryRun) return dryRun(id, `Check if "${command.selector}" is checked`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const checked = await loc.isChecked();
        return successResponse(id, { checked });
      }

      case 'count': {
        if (command.dryRun) return dryRun(id, `Count elements matching "${command.selector}"`);
        const page = browser.getPage();
        const n = await resolveLocator(command.selector, browser, page).count();
        return successResponse(id, { count: n });
      }

      case 'boundingbox': {
        if (command.dryRun) return dryRun(id, `Get bounding box of "${command.selector}"`);
        const page = browser.getPage();
        const loc = resolveLocator(command.selector, browser, page);
        const box = await loc.boundingBox();
        return successResponse(id, { boundingBox: box });
      }

      case 'styles': {
        if (command.dryRun) return dryRun(id, `Get computed styles of "${command.selector}"`);
        const loc = resolveLocator(command.selector, browser, browser.getFrame());
        const computed = await loc.evaluate((element) => {
          const styles = getComputedStyle(element);
          return Object.fromEntries(Array.from(styles).map((name) => [name, styles.getPropertyValue(name)]));
        });
        return successResponse(id, { styles: computed });
      }

      // =====================================================================
      // Tabs
      // =====================================================================

      case 'tab_new': {
        if (command.dryRun) return dryRun(id, `Open new tab${command.url ? ` at ${command.url}` : ''}`);
        const newPage = await browser.newTab(command.url, command.label);
        const tab = browser.getTabList().find(entry => entry.tabId === browser.getTabId(newPage));
        return successResponse(id, { ...tab, url: newPage.url() });
      }

      case 'tab_keep':
        if (command.dryRun) return dryRun(id, `Set tab background mode to ${command.keep}`);
        return successResponse(id, await browser.setTabKeep(command.keep, command.tabId));

      case 'window_new':
        if (command.dryRun) return dryRun(id, 'Open a window with isolated browser storage');
        return successResponse(id, await browser.newWindow(command.viewport));

      case 'clipboard': {
        const operation = command.subAction ?? command.operation ?? 'read';
        if (command.dryRun) return dryRun(id, `Clipboard ${operation}`);
        const page = browser.getPage();
        const frame = browser.getFrame();
        switch (operation) {
          case 'read':
            return successResponse(id, { text: await frame.evaluate(() => navigator.clipboard.readText()) });
          case 'write': {
            const text = command.text ?? command.value;
            if (text === undefined) throw new Error('Clipboard write requires text.');
            await frame.evaluate(value => navigator.clipboard.writeText(value), text);
            return successResponse(id, { written: text });
          }
          case 'copy':
            await page.keyboard.press('ControlOrMeta+C');
            return successResponse(id, { copied: true });
          case 'paste':
            await page.keyboard.press('ControlOrMeta+V');
            return successResponse(id, { pasted: true });
        }
      }

      case 'tab_list': {
        if (command.dryRun) return dryRun(id, 'List all open tabs');
        const tabs = browser.getTabList();
        return successResponse(id, { tabs });
      }

      case 'tab_switch': {
        if (command.dryRun) return dryRun(id, `Switch to tab ${command.target ?? command.index}`);
        if (command.target) await browser.switchTabTarget(command.target);
        else if (command.index !== undefined) await browser.switchTab(command.index);
        else return errorResponse(id, 'tab_switch requires a tab id, label, or index');
        const page = browser.getPage();
        return successResponse(id, { target: command.target ?? command.index, url: page.url() });
      }

      case 'tab_close': {
        if (command.dryRun) {
          return dryRun(
            id,
            `Close tab${command.index !== undefined ? ` at index ${command.index}` : ' (current)'}`,
          );
        }
        if (command.target) await browser.closeTabTarget(command.target);
        else await browser.closeTab(command.index);
        return successResponse(id, { closed: true });
      }

      case 'frame': {
        if (command.dryRun) return dryRun(id, `Switch to frame "${command.selector}"`);
        if (command.selector === 'main') {
          browser.setActiveFrame(null);
          return successResponse(id, { frame: 'main' });
        }
        const locator = resolveLocator(command.selector, browser, browser.getFrame());
        const handle = await locator.elementHandle();
        const frame = await handle.contentFrame().finally(() => handle.dispose());
        if (!frame) return errorResponse(id, `Selector "${command.selector}" is not an iframe`);
        browser.setActiveFrame(frame);
        return successResponse(id, { frame: command.selector, url: frame.url() });
      }

      // =====================================================================
      // Cookies / Storage
      // =====================================================================

      case 'cookies_get': {
        if (command.dryRun) return dryRun(id, 'Get cookies');
        const ctx = browser.getContext();
        const cookies = await ctx.cookies(command.urls);
        return successResponse(id, { cookies });
      }

      case 'cookies_set': {
        if (command.dryRun) return dryRun(id, `Set ${command.cookies.length} cookie(s)`);
        const ctx = browser.getContext();
        const cookies = command.cookies.map(cookie => {
          if (cookie.domain) {
            if (cookie.url) throw new Error('Choose either a cookie URL or a domain.');
            return { ...cookie, path: cookie.path ?? '/' };
          }
          const url = new URL(cookie.url ?? browser.getPage().url());
          if (url.protocol !== 'https:' && url.protocol !== 'http:') {
            throw new Error('Cookie URL must use HTTP or HTTPS.');
          }
          if (cookie.path !== undefined) {
            const { url: _url, ...attributes } = cookie;
            return { ...attributes, domain: url.hostname };
          }
          return { ...cookie, url: cookie.url ? url.href : url.origin };
        });
        await ctx.addCookies(cookies);
        return successResponse(id, { set: command.cookies.length });
      }

      case 'cookies_import': {
        if (command.dryRun) return dryRun(id, 'Import cookies from a local file');
        const imported = await readCookieImport(command.path);
        const cookies = imported.map(cookie => command.domain
          ? { ...cookie, domain: command.domain, path: '/' }
          : { ...cookie, url: command.url ?? browser.getPage().url() });
        return executeCommand(browser, { id, action: 'cookies_set', cookies });
      }

      case 'cookies_clear': {
        if (command.dryRun) return dryRun(id, 'Clear all cookies');
        const ctx = browser.getContext();
        await ctx.clearCookies();
        return successResponse(id, { cleared: true });
      }

      case 'storage_get': {
        if (command.dryRun) {
          return dryRun(
            id,
            `Get ${command.type}Storage${command.key ? ` key "${command.key}"` : ' (all keys)'}`,
          );
        }
        const page = browser.getPage();
        if (command.key !== undefined) {
          const value = await page.evaluate(
            ({ kind, key }) => (kind === 'local' ? localStorage : sessionStorage).getItem(key),
            { kind: command.type, key: command.key },
          );
          return successResponse(id, { key: command.key, value });
        }
        const all = await page.evaluate((kind) => {
          const store = kind === 'local' ? localStorage : sessionStorage;
          const result: Record<string, string> = Object.create(null);
          for (let i = 0; i < store.length; i++) {
            const k = store.key(i);
            if (k !== null) result[k] = store.getItem(k) ?? '';
          }
          return result;
        }, command.type);
        return successResponse(id, { type: command.type, storage: all });
      }

      case 'storage_set': {
        if (command.dryRun) return dryRun(id, `Set localStorage key "${command.key}"`);
        const page = browser.getPage();
        await page.evaluate(
          (args: { kind: 'local' | 'session'; k: string; v: string }) =>
            (args.kind === 'local' ? localStorage : sessionStorage).setItem(args.k, args.v),
          { kind: command.type, k: command.key, v: command.value },
        );
        return successResponse(id, { key: command.key, set: true });
      }

      case 'storage_clear': {
        if (command.dryRun) return dryRun(id, 'Clear localStorage');
        const page = browser.getPage();
        await page.evaluate((kind) => (kind === 'local' ? localStorage : sessionStorage).clear(), command.type);
        return successResponse(id, { type: command.type, cleared: true });
      }

      // =====================================================================
      // Dialog
      // =====================================================================

      case 'dialog': {
        if (command.dryRun) {
          return dryRun(
            id,
            `Set dialog handler: ${command.accept === false ? 'dismiss' : 'accept'}`,
          );
        }
        const accept = command.accept !== false;
        await browser.handleDialog(accept, command.promptText);
        return successResponse(id, {
          handled: accept ? 'accept' : 'dismiss',
          promptText: command.promptText ?? null,
        });
      }

      case 'dialog_status':
        if (command.dryRun) return dryRun(id, 'Inspect pending dialog');
        return successResponse(id, browser.getDialogStatus());

      // =====================================================================
      // Network
      // =====================================================================

      case 'route': {
        if (command.dryRun) return dryRun(id, `Route "${command.url}"`);
        const handler = await registerRoute(browser.getContext(), command);
        return successResponse(id, { routed: command.url, handler });
      }

      case 'unroute': {
        if (command.dryRun) return dryRun(id, command.url ? `Remove route for "${command.url}"` : 'Remove all registered routes');
        const count = await unregisterRoutes(browser.getContext(), command.url);
        return successResponse(id, command.url ? { unrouted: command.url } : { unrouted: 'all', count });
      }

      case 'responsebody': {
        if (command.dryRun) return dryRun(id, `Wait for a response matching "${command.url}"`);
        const response = await browser.getPage().waitForResponse(candidate => candidate.url().includes(command.url),
          { timeout: command.timeout ?? 15_000 });
        return successResponse(id, { body: await response.text(), status: response.status(), headers: await response.allHeaders() });
      }

      case 'react_tree':
        if (command.dryRun) return dryRun(id, 'Inspect the React component tree');
        return successResponse(id, await inspectReactTree(browser.getPage(), command.json));

      case 'react_inspect':
        if (command.dryRun) return dryRun(id, `Inspect React component ${command.fiberId}`);
        return successResponse(id, await inspectReactFiber(browser.getPage(), command.fiberId));

      case 'react_renders_start':
        if (command.dryRun) return dryRun(id, 'Start recording React renders');
        return successResponse(id, await startReactRenders(browser.getPage()));

      case 'react_renders_stop':
        if (command.dryRun) return dryRun(id, 'Stop recording React renders');
        return successResponse(id, await stopReactRenders(browser.getPage(), command.json));

      case 'react_suspense':
        if (command.dryRun) return dryRun(id, 'Inspect React Suspense boundaries');
        return successResponse(id, await inspectSuspense(browser.getPage(), command.onlyDynamic, command.json));

      case 'vitals':
        if (command.dryRun) return dryRun(id, 'Measure Core Web Vitals');
        return successResponse(id, await measureVitals(browser.getPage(), command.url));

      case 'a11y': {
        if (command.dryRun) return dryRun(id, 'Run an accessibility audit');
        const page = browser.getPage();
        if (command.url) await page.goto(command.url);
        return successResponse(id, await auditAccessibility(page, command.tags, command.selector));
      }

      case 'requests': {
        if (command.dryRun) return dryRun(id, 'Get tracked network requests');
        if (command.clear) {
          browser.getTrackedRequests(undefined, true);
          return successResponse(id, { cleared: true, requests: [], count: 0 });
        }
        let reqs = browser.getTrackedRequests(command.filter);
        if (command.resourceTypes?.length) reqs = reqs.filter((request) => command.resourceTypes!.includes(request.resourceType));
        if (command.method) reqs = reqs.filter((request) => request.method.toUpperCase() === command.method!.toUpperCase());
        if (command.status) {
          const matcher = command.status;
          reqs = reqs.filter((request) => {
            if (request.status === undefined) return false;
            if (/^\dxx$/.test(matcher)) return Math.floor(request.status / 100) === Number(matcher[0]);
            const range = matcher.match(/^(\d+)-(\d+)$/);
            return range ? request.status >= Number(range[1]) && request.status <= Number(range[2]) : request.status === Number(matcher);
          });
        }
        const limited = command.limit ? reqs.slice(0, command.limit) : reqs;
        return successResponse(id, { requests: limited, count: limited.length });
      }

      case 'request_detail': {
        if (command.dryRun) return dryRun(id, `Get network request ${command.requestId}`);
        const request = browser.getRequest(command.requestId);
        if (!request) return errorResponse(id, `Unknown request "${command.requestId}"`);
        return successResponse(id, { request });
      }

      // =====================================================================
      // Settings
      // =====================================================================

      case 'viewport': {
        if (command.dryRun) return dryRun(id, `Set viewport to ${command.width}x${command.height}`);
        const { width, height, deviceScaleFactor } = command;
        await browser.setViewport({ width, height, ...(deviceScaleFactor === undefined ? {} : { deviceScaleFactor }) });
        return successResponse(id, { width, height, ...(deviceScaleFactor === undefined ? {} : { deviceScaleFactor }) });
      }

      case 'device': {
        const name = command.device ?? command.name;
        if (!name) throw new Error('Device name is required.');
        if (command.dryRun) return dryRun(id, `Emulate device "${name}"`);
        const descriptor = devices[name];
        if (!descriptor) throw new Error(`Unknown device "${name}". Examples: ${Object.keys(devices).slice(0, 10).join(', ')}.`);
        await browser.setViewport({ ...descriptor.viewport, deviceScaleFactor: descriptor.deviceScaleFactor,
          userAgent: descriptor.userAgent, hasTouch: descriptor.hasTouch, mobile: descriptor.isMobile });
        return successResponse(id, { device: name, viewport: descriptor.viewport, userAgent: descriptor.userAgent });
      }

      case 'geolocation': {
        if (command.dryRun) return dryRun(id, `Set geolocation to (${command.latitude}, ${command.longitude})`);
        const geo = { latitude: command.latitude, longitude: command.longitude, accuracy: command.accuracy };
        await browser.setGeolocation(geo);
        return successResponse(id, { geolocation: geo });
      }

      case 'permissions': {
        if (command.dryRun) return dryRun(id, `Grant ${command.permissions.length} browser permission(s)`);
        const aliases: Record<string, string> = {
          clipboardReadWrite: 'clipboard-read', clipboardSanitizedWrite: 'clipboard-write',
          audioCapture: 'microphone', videoCapture: 'camera', midiSysex: 'midi-sysex',
          backgroundSync: 'background-sync', paymentHandler: 'payment-handler',
        };
        await browser.grantPermissions(command.permissions.map(name => aliases[name] ?? name), command.origin);
        return successResponse(id, { granted: command.permissions });
      }

      case 'headers': {
        if (command.dryRun) return dryRun(id, `Set ${Object.keys(command.headers).length} extra HTTP header(s)`);
        await browser.setExtraHTTPHeaders(command.headers);
        return successResponse(id, { headers: Object.keys(command.headers) });
      }

      case 'credentials': {
        if (command.dryRun) return dryRun(id, 'Set HTTP authentication credentials');
        await browser.setHTTPCredentials({ username: command.username, password: command.password });
        return successResponse(id, { username: command.username });
      }

      case 'offline': {
        const enabled = command.offline ?? command.enabled ?? true;
        if (command.dryRun) return dryRun(id, `Set offline mode: ${enabled}`);
        await browser.setOffline(enabled);
        return successResponse(id, { offline: enabled });
      }

      case 'set_media':
      case 'emulatemedia': {
        if (command.dryRun) return dryRun(id, 'Emulate media settings');
        const state: Parameters<BrowserManager['setMediaEmulation']>[0] = {};
        if (command.media !== undefined) state.media = command.media === 'null' ? null : command.media;
        if (command.colorScheme !== undefined) state.colorScheme = command.colorScheme === 'null' ? null : command.colorScheme;
        if (command.reducedMotion !== undefined) state.reducedMotion = command.reducedMotion === 'null' ? null : command.reducedMotion;
        await browser.setMediaEmulation(state);
        return successResponse(id, {
          media: command.media ?? null, colorScheme: command.colorScheme ?? null,
          ...(command.reducedMotion !== undefined && { reducedMotion: command.reducedMotion }),
          inheritedByNewTabs: true,
        });
      }

      // =====================================================================
      // State
      // =====================================================================

      case 'state_list':
      case 'state_show':
      case 'state_rename':
      case 'state_clear':
      case 'state_clean':
        if (command.dryRun) return dryRun(id, command.action.replace('_', ' '));
        return successResponse(id, await executeStateFileAction(command));

      case 'har_start':
        if (command.dryRun) return dryRun(id, 'Start network HAR recording');
        await startHAR(browser.getContext(), command.content);
        return successResponse(id, { started: true });

      case 'har_stop':
        if (command.dryRun) return dryRun(id, 'Export network HAR recording');
        if (!browser.isLaunched()) throw new Error('No HAR recording is active.');
        return successResponse(id, await stopHAR(browser.getContext(), command.path));

      case 'state_save': {
        if (command.dryRun) return dryRun(id, `Save browser state to "${statePath(command)}"`);
        const path = await saveBrowserState(browser.getPage(), command);
        return successResponse(id, { path });
      }

      case 'state_load': {
        if (command.dryRun) return dryRun(id, `Load browser state from "${statePath(command)}"`);
        const path = await loadBrowserState(browser.getPage(), command);
        browser.invalidateSnapshotState();
        return successResponse(id, { path, loaded: true });
      }

      case 'auth_save':
      case 'credentials_set':
        if (command.dryRun) return dryRun(id, 'Save an encrypted authentication profile');
        return successResponse(id, await saveAuthProfile(command));

      case 'auth_list':
      case 'credentials_list':
        if (command.dryRun) return dryRun(id, 'List authentication profiles');
        return successResponse(id, await listAuthProfiles());

      case 'auth_show':
      case 'credentials_get':
        if (command.dryRun) return dryRun(id, 'Show authentication profile metadata');
        return successResponse(id, await showAuthProfile(command.name));

      case 'auth_delete':
      case 'credentials_delete':
        if (command.dryRun) return dryRun(id, 'Delete a named authentication profile');
        return successResponse(id, await deleteAuthProfile(command.name));

      case 'auth_login':
        if (command.dryRun) return dryRun(id, 'Log in using a saved authentication profile');
        return successResponse(id, await loginWithProfile(browser.getPage(), command));

      // =====================================================================
      // Debug
      // =====================================================================

      case 'console': {
        if (command.dryRun) return dryRun(id, 'Get console messages');
        let messages = browser.getConsoleMessages(command.clear);
        // Apply level filter
        if (command.level) {
          messages = messages.filter((m) => m.type === command.level);
        }
        // Apply limit
        if (command.limit) {
          messages = messages.slice(-command.limit);
        }
        return successResponse(id, { messages, count: messages.length });
      }

      case 'errors': {
        if (command.dryRun) return dryRun(id, 'Get page errors');
        let errs = browser.getPageErrors(command.clear);
        if (command.limit) {
          errs = errs.slice(-command.limit);
        }
        return successResponse(id, {
          errors: errs.map((msg) => ({ message: msg })),
          count: errs.length,
        });
      }

      case 'highlight': {
        if (command.dryRun) return dryRun(id, `Highlight element "${command.selector}"`);
        const page = browser.getPage();
        const color = command.color ?? 'red';
        const duration = command.duration ?? 3000;
        const loc = resolveLocator(command.selector, browser, page);

        await loc.evaluate(
          (el: HTMLElement, args: { c: string; d: number }) => {
            const prev = el.style.outline;
            el.style.outline = `3px solid ${args.c}`;
            setTimeout(() => {
              el.style.outline = prev;
            }, args.d);
          },
          { c: color, d: duration },
        );
        return successResponse(id, { highlighted: command.selector, color, duration });
      }

      // =====================================================================
      // Trace / Recording
      // =====================================================================

      case 'trace_start': {
        if (command.dryRun) return dryRun(id, 'Start Playwright trace recording');
        const ctx = browser.getContext();
        await ctx.tracing.start({
          screenshots: command.screenshots !== false,
          snapshots: command.snapshots !== false,
        });
        return successResponse(id, { tracing: true });
      }

      case 'trace_stop': {
        if (command.dryRun) {
          return dryRun(
            id,
            `Stop trace${command.path ? ` and save to ${command.path}` : ''}`,
          );
        }
        const ctx = browser.getContext();
        const opts: Record<string, unknown> = {};
        if (command.path) {
          opts.path = validateFilePath(command.path);
        }
        await ctx.tracing.stop(opts);
        return successResponse(id, { tracing: false, path: opts.path ?? null });
      }

      case 'recording_start': {
        if (command.dryRun) {
          return dryRun(id, `Start video recording${command.path ? ` to ${command.path}` : ''}`);
        }
        if (!command.path) {
          return errorResponse(id, 'record start requires an output path');
        }
        const status = await browser.startRecording(validateFilePath(command.path), command.fps, command);
        if (command.url) await browser.getPage().goto(command.url, { waitUntil: 'domcontentloaded' });
        return successResponse(id, { recording: true, ...status });
      }

      case 'recording_restart': {
        if (command.dryRun) {
          return dryRun(id, `Restart video recording${command.path ? ` to ${command.path}` : ''}`);
        }
        if (!command.path) {
          return errorResponse(id, 'record restart requires an output path');
        }
        const result = await browser.restartRecording(validateFilePath(command.path), command.fps, command);
        if (command.url) await browser.getPage().goto(command.url, { waitUntil: 'domcontentloaded' });
        return successResponse(id, {
          recording: true,
          restarted: true,
          previousPath: result.previousPath,
          ...result.status,
        });
      }

      case 'recording_stop': {
        if (command.dryRun) return dryRun(id, 'Stop video recording');
        const result = await browser.stopRecording();
        return successResponse(id, { recording: false, ...result });
      }

      case 'profiler_start': {
        if (command.dryRun) return dryRun(id, 'Start Chrome CPU profiler');
        await browser.startProfiler();
        return successResponse(id, { profiling: true });
      }

      case 'profiler_stop': {
        if (command.dryRun) return dryRun(id, `Stop Chrome CPU profiler${command.path ? ` and save to ${command.path}` : ''}`);
        const profile = await browser.stopProfiler();
        if (command.path) {
          const path = validateFilePath(command.path);
          await fs.writeFile(path, JSON.stringify(profile));
          return successResponse(id, { profiling: false, path });
        }
        return successResponse(id, { profiling: false, profile });
      }

      // =====================================================================
      // Semantic locators
      // =====================================================================

      case 'getbyrole': {
        const subject = `role "${command.role}"${command.name ? ` with name "${command.name}"` : ''}`;
        if (command.dryRun) {
          if (command.subaction) {
            return dryRun(id, semanticActionLabel(command.subaction, subject, command.value));
          }
          return dryRun(id, `Get element by ${subject}`);
        }
        const page = browser.getFrame();
        const opts: Record<string, unknown> = {};
        if (command.name) opts.name = command.name;
        if (command.exact !== undefined) opts.exact = command.exact;
        const loc = page.getByRole(
          command.role as Parameters<Page['getByRole']>[0],
          opts,
        );
        if (command.subaction) {
          const result = await executeSemanticLocatorSubaction(loc, command.subaction, command.value);
          return successResponse(id, {
            role: command.role,
            name: command.name ?? null,
            subaction: command.subaction,
            ...result,
          });
        }
        const cnt = await loc.count();
        let text: string | null = null;
        if (cnt === 1) {
          text = await loc.textContent();
        }
        return successResponse(id, {
          role: command.role,
          name: command.name ?? null,
          count: cnt,
          text,
        });
      }

      case 'getbytext': {
        if (command.dryRun) {
          if (command.subaction) {
            return dryRun(id, semanticActionLabel(command.subaction, `text "${command.text}"`, command.value));
          }
          return dryRun(id, `Get element by text "${command.text}"`);
        }
        const page = browser.getFrame();
        const opts: Record<string, unknown> = {};
        if (command.exact !== undefined) opts.exact = command.exact;
        const loc = page.getByText(command.text, opts);
        if (command.subaction) {
          const result = await executeSemanticLocatorSubaction(loc, command.subaction, command.value);
          return successResponse(id, {
            text: command.text,
            subaction: command.subaction,
            ...result,
          });
        }
        const cnt = await loc.count();
        return successResponse(id, { text: command.text, count: cnt });
      }

      case 'getbylabel': {
        if (command.dryRun) {
          if (command.subaction) {
            return dryRun(id, semanticActionLabel(command.subaction, `label "${command.text}"`, command.value));
          }
          return dryRun(id, `Get element by label "${command.text}"`);
        }
        const page = browser.getFrame();
        const opts: Record<string, unknown> = {};
        if (command.exact !== undefined) opts.exact = command.exact;
        const loc = page.getByLabel(command.text, opts);
        if (command.subaction) {
          const result = await executeSemanticLocatorSubaction(loc, command.subaction, command.value);
          return successResponse(id, {
            label: command.text,
            subaction: command.subaction,
            ...result,
          });
        }
        const cnt = await loc.count();
        return successResponse(id, { label: command.text, count: cnt });
      }

      case 'getbyplaceholder':
      case 'getbyalttext':
      case 'getbytitle':
      case 'getbytestid':
      case 'nth': {
        const subaction = command.subaction ?? 'click';
        if (command.dryRun) return dryRun(id, semanticActionLabel(subaction, command.action, command.value));
        const frame = browser.getFrame();
        let locator: Locator;
        switch (command.action) {
          case 'getbyplaceholder':
            locator = frame.getByPlaceholder(command.placeholder, { exact: command.exact });
            break;
          case 'getbyalttext':
            locator = frame.getByAltText(command.text, { exact: command.exact });
            break;
          case 'getbytitle':
            locator = frame.getByTitle(command.text, { exact: command.exact });
            break;
          case 'getbytestid':
            locator = frame.getByTestId(command.testId);
            break;
          case 'nth':
            locator = resolveLocator(command.selector, browser, frame).nth(command.index);
            break;
        }
        return successResponse(id, {
          subaction,
          ...await executeSemanticLocatorSubaction(locator, subaction, command.value),
        });
      }

      // =====================================================================
      // Mouse
      // =====================================================================

      case 'mousemove': {
        if (command.dryRun) return dryRun(id, `Move mouse to (${command.x}, ${command.y})`);
        const page = browser.getPage();
        await page.mouse.move(
          command.x,
          command.y,
          command.steps ? { steps: command.steps } : undefined,
        );
        return successResponse(id, { x: command.x, y: command.y });
      }

      case 'mousedown': {
        if (command.dryRun) {
          return dryRun(id, `Mouse button down${command.button ? ` (${command.button})` : ''}`);
        }
        const page = browser.getPage();
        const opts: Record<string, unknown> = {};
        if (command.button) opts.button = command.button;
        await page.mouse.down(opts);
        return successResponse(id, { button: command.button ?? 'left' });
      }

      case 'mouseup': {
        if (command.dryRun) {
          return dryRun(id, `Mouse button up${command.button ? ` (${command.button})` : ''}`);
        }
        const page = browser.getPage();
        const opts: Record<string, unknown> = {};
        if (command.button) opts.button = command.button;
        await page.mouse.up(opts);
        return successResponse(id, { button: command.button ?? 'left' });
      }

      case 'wheel': {
        const deltaX = command.deltaX ?? 0;
        if (command.dryRun) {
          return dryRun(
            id,
            `Mouse wheel (deltaX=${deltaX}, deltaY=${command.deltaY})`,
          );
        }
        const page = browser.getPage();
        await page.mouse.wheel(deltaX, command.deltaY);
        return successResponse(id, {
          deltaX,
          deltaY: command.deltaY,
        });
      }

      // =====================================================================
      // Schema introspection
      // =====================================================================

      case 'schema': {
        if (command.dryRun) return dryRun(id, 'Get command schema');
        if (command.all) {
          const schemas = dumpAllSchemas();
          return successResponse(id, { schemas });
        }
        if (command.command) {
          const s = dumpSchema(command.command);
          if (!s) {
            return errorResponse(id, `Unknown action "${command.command}"`);
          }
          return successResponse(id, { action: command.command, schema: s });
        }
        // Default: return all schemas
        const schemas = dumpAllSchemas();
        return successResponse(id, { actions: Object.keys(schemas) });
      }

      case 'runtime_status': {
        if (command.dryRun) return dryRun(id, 'Inspect daemon browser runtime status');
        return successResponse(id, { ...await browser.getRuntimeStatus(), version: daemonVersion, profileConcurrency: true });
      }

      // =====================================================================
      // Cloak-Agent exclusive
      // =====================================================================

      case 'stealth_binary': {
        if (command.dryRun) return dryRun(id, 'Check installed Chromium version');
        const selection = command.executablePath ? undefined : browser.getBrowserIdentity();
        return successResponse(id, selection ?? resolveCloakBrowser(command.executablePath));
      }

      case 'stealth_license': {
        if (command.dryRun) return dryRun(id, 'Validate the configured CloakBrowser Pro license');
        const key = command.licenseFile ? await readLicenseFile(command.licenseFile) : process.env.CLOAKBROWSER_LICENSE_KEY;
        if (!key) throw new Error('Set CLOAKBROWSER_LICENSE_KEY or pass --license-file.');
        const info = await validateLicense(key);
        if (!info) throw new Error('CloakBrowser could not validate the configured license.');
        return successResponse(id, info);
      }

      case 'stealth_status': {
        if (command.dryRun) {
          return dryRun(id, 'Navigate to bot.sannysoft.com and check stealth status');
        }
        const page = browser.getPage();
        await page.goto('https://bot.sannysoft.com', { waitUntil: 'networkidle' });
        // Wait for JS-based tests to complete
        await page.waitForTimeout(2000);

        const results = await page.evaluate(() => {
          const tests: Record<string, string> = {};
          // sannysoft.com renders results in tables — walk all rows
          const rows = document.querySelectorAll('table tr');
          rows.forEach((row) => {
            const cells = row.querySelectorAll('td');
            if (cells.length >= 2) {
              const name = cells[0]?.textContent?.trim() ?? '';
              const td = cells[1];
              if (name && td) {
                const hasPass =
                  td.classList.contains('passed') ||
                  td.querySelector('.passed') !== null ||
                  td.textContent?.trim().toLowerCase() === 'passed';
                const hasFail =
                  td.classList.contains('failed') ||
                  td.querySelector('.failed') !== null ||
                  td.textContent?.trim().toLowerCase() === 'failed';
                tests[name] = hasPass
                  ? 'pass'
                  : hasFail
                    ? 'fail'
                    : (td.textContent?.trim() ?? 'unknown');
              }
            }
          });
          return tests;
        });

        const total = Object.keys(results).length;
        const passed = Object.values(results).filter((v) => v === 'pass').length;
        const failed = Object.values(results).filter((v) => v === 'fail').length;

        return successResponse(id, {
          url: 'https://bot.sannysoft.com',
          browser: browser.getBrowserIdentity(),
          summary: { total, passed, failed },
          tests: results,
        });
      }

      case 'fingerprint_rotate': {
        if (command.dryRun) {
          return dryRun(id, 'Close browser and relaunch with a new fingerprint seed');
        }
        // Determine new seed
        const newSeed = command.seed ?? Math.floor(Math.random() * 90000) + 10000;
        const previousOptions = browser.getLastLaunchOptions() ?? {};
        // Close current browser instance, preserving the launch options for this relaunch.
        await browser.close({ preserveLaunchOptions: true });
        await browser.launch({ ...previousOptions, fingerprintSeed: newSeed });
        // Report the new fingerprint info
        return successResponse(id, {
          rotated: true,
          seed: newSeed,
          fingerprintArg: `--fingerprint=${newSeed}`,
        });
      }

      case 'profile_create': {
        if (command.dryRun) return dryRun(id, `Create browser profile "${command.name}"`);
        const requested = command.backend ?? parseBackend(process.env.CLOAK_AGENT_BACKEND);
        const aliasOverride = command.aliasmodePath ?? process.env.CLOAK_AGENT_ALIASMODE_PATH;
        const hasAliasMode = () => {
          try {
            resolveAliasMode(aliasOverride);
            return true;
          } catch {
            return false;
          }
        };
        const backend = requested && requested !== 'auto'
          ? requested
          : detectProfileBackend(command.name) ?? selectAvailableBackend(requested, undefined, undefined, hasAliasMode);
        const dir = ensureProfileDir(command.name, backend);
        return successResponse(id, { name: command.name, backend, path: dir });
      }

      case 'profile_list': {
        if (command.dryRun) return dryRun(id, 'List browser profiles');
        const profiles = listProfiles();
        const byBackend = listProfilesByBackend();
        const locks = [];
        for (const backend of Object.keys(byBackend) as (keyof typeof byBackend)[]) {
          for (const name of byBackend[backend]) {
            const owner = profileOwner(getProfileDir(name, backend));
            if (owner) locks.push({ name, backend, pid: owner.pid, session: owner.session, startedAt: owner.startedAt });
          }
        }
        return successResponse(id, { profiles, count: profiles.length, byBackend, locks });
      }

      default: {
        // TypeScript exhaustiveness check: if all actions are handled above,
        // this branch is unreachable.  If a new action is added to the
        // Command union but not handled here, the compiler will flag it.
        const _exhaustive: never = command;
        return errorResponse(id, `Unknown action: ${unknownCommandAction(command)}`);
      }
    }
  } catch (err: unknown) {
    if (err instanceof ProfileLockTimeout) {
      const { pid, session, backend, startedAt } = err.owner;
      return { id, ok: false, error: err.message, code: 'profile_lock_timeout', retryable: true,
        details: { owner: { pid, session, backend, startedAt } } };
    }
    const friendly = toAIFriendlyError(err, commandSelector(command));
    return errorResponse(id, friendly.message);
  }
}
