// BrowserManager — lifecycle, snapshots, tabs, and state for CloakBrowser + Playwright.

import type { Browser, BrowserContext, BrowserContextOptions, CDPSession, Page, Frame, Dialog, Download, Locator, Request, Response as BrowserResponse, Disposable } from 'playwright-core';
import type { LaunchContextOptions } from 'cloakbrowser';
import { buildContextOptions, humanizeBrowser } from 'cloakbrowser';
import { existsSync, rmSync } from 'node:fs';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyProfile } from './profile-snapshot.js';
import { acquireProfileLock, type ProfileLock } from './profile-lock.js';
import {
  apostateExecutable, assertBackendOptions, parseBackend, resolveAliasMode, selectAvailableBackend,
  type Backend, type BackendIdentity, type BackendPreference,
} from './backends.js';
import { launchAliasMode, launchApostate } from './alternate-backends.js';
import { buildStealthArgs, detectProfileBackend, ensureProfileDir, getDefaultFingerprintPlatform, getProfileDir } from './stealth.js';
import { fingerprintSeedArg, resolveCloakBrowser } from './browser-runtime.js';
import { getEnhancedSnapshot, type RefData, type SnapshotOptions } from './snapshot.js';
import { TabLifecycle, type TabKeep } from './tab-lifecycle.js';
import { installReactDevTools } from './browser-diagnostics.js';
import { loadBrowserState } from './browser-state.js';
import { openCloakContext, validateSandboxArgs, type SafeLaunchOptions } from './wrapper-runtime.js';
import { prepareProxy, proxyFromEnvironment, type PreparedProxy } from './launch-proxy.js';
import { assertDomain } from './domain-policy.js';
import { browserPrivacyArgs, headlessUserAgent, protectPeerConnections, sanitizeBrowserIdentity, sanitizeIdentityHeaders, verifyHeadlessIdentity } from './browser-privacy.js';
import { InspectServer, showDevTools } from './inspect-server.js';
import { toAIFriendlyError, validateFilePath } from './errors.js';
import type { StealthOptions } from './stealth.js';
import { prepareCATrust, type PreparedCATrust } from './ca-trust.js';
import {
  RecordingManager,
  type RecordingResult,
  type RecordingOptions,
  type RecordingStatus,
} from './recording.js';

// ── Launch options ──────────────────────────────────────────────────────────

export interface BrowserLaunchOptions extends StealthOptions {
  backend?: BackendPreference;
  headless?: boolean;
  enable?: string[];
  webmcp?: boolean;
  profile?: string;
  profileReadonly?: boolean;
  waitLockMs?: number;
  viewport?: { width: number; height: number };
  userAgent?: string;
  proxy?: string | { server: string; bypass?: string; username?: string; password?: string };
  args?: string[];
  storageState?: string;
  ignoreHTTPSErrors?: boolean;
  locale?: string;
  timezone?: string;
  geoip?: boolean;
  executablePath?: string;
  aliasmodePath?: string;
  apostatePath?: string;
  cloakbrowserPath?: string;
  userDataDir?: string;
  browserVersion?: string;
  releaseChannel?: 'stable' | 'preview';
  licenseKey?: string;
  colorScheme?: 'light' | 'dark' | 'no-preference';
  launchOptions?: SafeLaunchOptions;
  initScripts?: string[];
  allowedDomains?: string[];
  extensionPaths?: string[];
  humanize?: boolean;
  humanPreset?: 'default' | 'careful';
  humanConfig?: Record<string, unknown>;
  contextOptions?: BrowserContextOptions;
  caCert?: string;
  clearCaCert?: boolean;
}

export interface StreamMouseInput {
  action: 'move' | 'down' | 'up' | 'click';
  x: number;
  y: number;
  button?: 'left' | 'right' | 'middle';
}

export interface StreamKeyboardInput {
  action: 'keydown' | 'keyup' | 'press';
  key: string;
  modifiers?: string[];
}

export interface StreamTouchInput {
  action: 'start' | 'move' | 'end' | 'cancel';
  x: number;
  y: number;
}

/** Page-level emulation applied to the active page and inherited by new tabs. */
export interface MediaEmulationState {
  media?: 'screen' | 'print' | null;
  colorScheme?: 'light' | 'dark' | 'no-preference' | null;
  reducedMotion?: 'reduce' | 'no-preference' | null;
}

type ViewportSettings = { width: number; height: number; deviceScaleFactor?: number; mobile?: boolean; hasTouch?: boolean; userAgent?: string };
type ContextSettings = Pick<BrowserContextOptions, 'geolocation' | 'extraHTTPHeaders' | 'httpCredentials' | 'offline'>;

export interface RuntimeStatus {
  launched: boolean;
  backend: Backend | 'unset';
  backendVersion?: string;
  executablePath?: string;
  activePageIndex: number | null;
  activePage?: {
    url: string;
    title: string;
  };
  tabs: Array<{ index: number; url: string; title: string }>;
  contextCount: number;
  recording: RecordingStatus;
  streamUrl: string | null;
}

export interface TrackedRequest {
  id: string;
  url: string;
  method: string;
  resourceType: string;
  requestHeaders: Record<string, string>;
  postData?: string | null;
  status?: number;
  responseHeaders?: Record<string, string>;
}

// ── BrowserManager ──────────────────────────────────────────────────────────

export class BrowserManager {
  private flowResponses = new WeakMap<TrackedRequest, BrowserResponse>();
  private browser: Browser | null = null;
  private contexts: BrowserContext[] = [];
  private pages: Page[] = [];
  private activePageIndex: number = 0;
  private activeFrame: Frame | null = null;
  private refMap: Record<string, RefData> = {};
  private lastSnapshot: string = '';
  private snapshotPage: Page | null = null;
  private snapshotGeneration = 0;
  private snapshotFrame: Frame | null = null;
  private consoleMessages: Array<{ type: string; text: string }> = [];
  private pageErrors: string[] = [];
  private trackedRequests: TrackedRequest[] = [];
  private nextRequestId = 1;
  private readonly requestEntries = new WeakMap<Request, TrackedRequest>();
  private isPersistentContext: boolean = false;
  private dialogHandler: ((dialog: any) => void) | null = null;
  private lastLaunchOptions: BrowserLaunchOptions | null = null;
  private effectiveBackend: Backend | 'unset' = 'unset';
  private profileLock?: ProfileLock;
  private transientProfileDir?: string;
  private screencastSession: CDPSession | null = null;
  private screencastPage: Page | null = null;
  private profilerSession: CDPSession | null = null;
  private pendingDialog: Dialog | null = null;
  private tabIds = new Map<Page, string>();
  private tabLabels = new Map<string, Page>();
  private nextTabId = 1;
  private preparedCATrust: PreparedCATrust | null = null;
  private recording = new RecordingManager();
  private pageSetup = new WeakMap<Page, Promise<void>>();
  private mediaEmulation: MediaEmulationState | null = null;
  private viewportSettings?: ViewportSettings;
  private contextSettings: ContextSettings = {};
  private readonly permissions = new Map<string, Set<string>>();
  private readonly tabLifecycle = new TabLifecycle();
  private readonly pageSessions = new WeakMap<Page, Promise<CDPSession>>();
  private readonly initScripts = new Map<string, { source: string; registrations: Map<BrowserContext, Disposable> }>();
  private nextInitScriptId = 1;
  private navigatorSettings: { timezone?: string; locale?: string; userAgent?: string } = {};
  private readonly pageEmulation = new WeakMap<Page, CDPSession>();
  private isolatedWindowOptions: LaunchContextOptions | undefined;
  private inspection?: InspectServer;
  private preparedProxy?: PreparedProxy;
  private browserIdentity?: BackendIdentity;
  private peerConnectionsRestricted = false;
  private streamUrl: string | null = null;
  allowedDomains?: string[];

  // ── Query state ─────────────────────────────────────────────────────────

  isLaunched(): boolean {
    return this.browser !== null || this.contexts.length > 0;
  }

  resolveRef(ref: string): RefData | null {
    if (!this.snapshotPage || this.snapshotPage.isClosed() || this.snapshotPage !== this.pages[this.activePageIndex]) return null;
    return this.refMap[ref] ?? null;
  }

  getSnapshotGeneration(): number {
    return this.snapshotGeneration;
  }

  getRefMap(): Record<string, RefData> {
    return { ...this.refMap };
  }

  getLastLaunchOptions(): BrowserLaunchOptions | null {
    return this.lastLaunchOptions ? { ...this.lastLaunchOptions } : null;
  }

  // ── Launch ──────────────────────────────────────────────────────────────

  async launch(options: BrowserLaunchOptions = {}): Promise<void> {
    const domains = options.allowedDomains ?? this.allowedDomains;
    const { viewport: contextViewport, proxy: contextProxy, ...rawContextOptions } = options.contextOptions ?? {};
    if (options.proxy && contextProxy) throw new Error('Specify a single browser proxy.');
    const proxy = proxyFromEnvironment(options.proxy ?? contextProxy);
    if (domains && (options.profile || options.userDataDir || options.storageState || options.args?.length ||
      options.extensionPaths?.length || options.initScripts?.length || options.geoip || options.contextOptions?.storageState ||
      (typeof proxy === 'object' && proxy?.bypass))) {
      throw new Error('Allowed domains cannot be combined with profiles, state, browser arguments, extensions, init scripts, GeoIP, or proxy bypass.');
    }
    if (options.caCert && options.clearCaCert) {
      throw new Error('Cannot use --ca-cert with --no-ca-cert');
    }
    if (options.profileReadonly && (!options.profile || options.waitLockMs !== undefined)) {
      throw new Error('--readonly requires a named profile without --wait-lock');
    }
    if (options.profile && options.userDataDir) throw new Error('Choose either a named profile or a user data directory.');
    if (options.caCert && (options.profile || options.userDataDir)) {
      throw new Error('--ca-cert cannot be combined with --profile because isolated CA trust changes the profile NSS environment');
    }
    if (options.caCert && options.ignoreHTTPSErrors) {
      throw new Error('--ca-cert cannot be combined with --ignore-https-errors');
    }
    validateSandboxArgs(options.args);
    if (this.isLaunched()) {
      await this.close({ preserveLaunchOptions: true });
    }

    const explicitBackend = options.backend ?? parseBackend(process.env.CLOAK_AGENT_BACKEND);
    const aliasOverride = options.aliasmodePath ?? process.env.CLOAK_AGENT_ALIASMODE_PATH;
    const hasAliasMode = () => {
      try {
        resolveAliasMode(explicitBackend === 'aliasmode' ? (options.executablePath ?? aliasOverride) : aliasOverride);
        return true;
      } catch {
        return false;
      }
    };
    const profileBackend = !explicitBackend && options.profile ? detectProfileBackend(options.profile) : undefined;
    const backend = explicitBackend || profileBackend || options.userDataDir
      ? (explicitBackend ? selectAvailableBackend(explicitBackend, undefined, undefined, hasAliasMode) : profileBackend ?? 'cloakbrowser')
      : selectAvailableBackend(undefined, undefined, undefined, hasAliasMode);
    assertBackendOptions(backend, options);
    if (backend === 'apostate' && typeof proxy === 'object' && proxy?.bypass && proxy.bypass !== '<-loopback>') {
      throw new Error('The apostate backend does not support proxy bypass; route only the browser through the proxy.');
    }

    // Validate and resolve the selected backend binary before creating a new
    // persistent profile directory so a missing build never poisons future runs.
    const resolvedCloak = backend === 'cloakbrowser'
      ? resolveCloakBrowser(options.executablePath ?? options.cloakbrowserPath, options.browserVersion, options.releaseChannel)
      : undefined;
    const resolvedAlias = backend === 'aliasmode'
      ? resolveAliasMode(options.executablePath ?? options.aliasmodePath)
      : undefined;
    const resolvedApostateExe = backend === 'apostate'
      ? (apostateExecutable(options.executablePath ?? options.apostatePath) ?? '')
      : '';

    let preparedCATrust: PreparedCATrust | null = null;
    let preparedProxy: PreparedProxy | undefined;
    let createdProfileDir: string | undefined;
    try {
      let userDataDir = options.userDataDir;
      if (options.profile && options.profileReadonly) {
        const source = getProfileDir(options.profile, backend);
        userDataDir = this.transientProfileDir = await mkdtemp(join(tmpdir(), 'cloak-agent-readonly-'));
        await copyProfile(source, userDataDir);
      } else if (options.profile) {
        const target = getProfileDir(options.profile, backend);
        if (!existsSync(target)) createdProfileDir = target;
        userDataDir = ensureProfileDir(options.profile, backend);
      } else if (!userDataDir && backend !== 'cloakbrowser') {
        userDataDir = this.transientProfileDir = await mkdtemp(join(tmpdir(), `cloak-agent-${backend}-`));
      }
      if (userDataDir && !this.transientProfileDir) {
        this.profileLock = await acquireProfileLock(userDataDir, { backend, session: process.env.CLOAK_AGENT_SESSION }, options.waitLockMs);
      }
      preparedCATrust = backend === 'cloakbrowser' && options.caCert ? await prepareCATrust(options.caCert) : null;
      const restrictPeers = !!(proxy || domains);
      const headless = options.headless ?? true;
      preparedProxy = await prepareProxy(proxy, domains);
      const contextOptions: BrowserContextOptions = {
        ...rawContextOptions,
        ...this.contextSettings,
        ...(options.ignoreHTTPSErrors !== undefined ? { ignoreHTTPSErrors: options.ignoreHTTPSErrors } : {}),
        ...(domains ? { serviceWorkers: 'block' } : {}),
      };

      let context: BrowserContext;
      let identity: BackendIdentity;
      let cloakOptions: LaunchContextOptions | undefined;
      if (backend === 'cloakbrowser') {
        const cloakIdentity = resolvedCloak!;
        const { executable: executablePath, version } = cloakIdentity;
        const args = browserPrivacyArgs(buildStealthArgs(options), restrictPeers);
        if (domains) args.push('--disable-background-networking');
        const rawUserAgent = args.find(arg => arg.startsWith('--user-agent='))?.slice('--user-agent='.length);
        if (headless) {
          const persona = args.find(arg => arg.startsWith('--fingerprint-platform='))?.split('=')[1];
          const platform = persona === 'macos' || persona === 'windows' || persona === 'linux' ? persona : getDefaultFingerprintPlatform();
          const index = args.findIndex(arg => arg.split('=')[0] === '--user-agent');
          if (index >= 0) args.splice(index, 1);
          args.push(`--user-agent=${sanitizeBrowserIdentity(options.userAgent ?? options.contextOptions?.userAgent ?? rawUserAgent
            ?? headlessUserAgent(version, platform))}`);
        }
        if (options.stealthArgs !== false && !args.some(arg => arg.split('=')[0] === '--fingerprint')) {
          args.unshift(fingerprintSeedArg(userDataDir));
        }
        if (options.webmcp) {
          const index = args.findIndex(arg => arg.startsWith('--enable-features='));
          const features = new Set(index < 0 ? [] : args[index].slice('--enable-features='.length).split(','));
          features.add('WebMCPTesting');
          features.add('DevToolsWebMCPSupport');
          const flag = `--enable-features=${[...features].join(',')}`;
          if (index < 0) args.push(flag); else args[index] = flag;
        }
        const viewport = options.viewport ?? contextViewport ?? { width: 1920, height: 947 };
        if (!args.some(arg => arg.split('=')[0] === '--window-size')) {
          args.push(`--window-size=${viewport.width},${viewport.height}`);
        }
        if (headless && contextOptions.userAgent) contextOptions.userAgent = sanitizeBrowserIdentity(contextOptions.userAgent);
        if (headless && contextOptions.extraHTTPHeaders) contextOptions.extraHTTPHeaders = sanitizeIdentityHeaders(contextOptions.extraHTTPHeaders);
        const launchEnv = preparedCATrust
          ? {
              ...process.env,
              HOME: preparedCATrust.homeDir,
              XDG_DATA_HOME: `${preparedCATrust.homeDir}/.local/share`,
            }
          : undefined;

        // stealthArgs: false drops CloakBrowser's default --no-sandbox; buildStealthArgs
        // and the seed above supply the fingerprint flags instead. CLOAKBROWSER_BINARY_PATH
        // pins the installed vendor executable for this launch.
        const baseOptions: LaunchContextOptions = {
          headless,
          args,
          stealthArgs: false,
          locale: options.locale,
          timezone: options.timezone,
          userAgent: headless ? undefined : options.userAgent,
          proxy: preparedProxy?.proxy,
          geoip: options.geoip,
          colorScheme: options.colorScheme,
          licenseKey: options.licenseKey,
          extensionPaths: options.extensionPaths,
          humanize: options.humanize,
          humanPreset: options.humanPreset,
          humanConfig: options.humanConfig,
          contextOptions,
          launchOptions: {
            ...options.launchOptions,
            executablePath, chromiumSandbox: true,
            ignoreDefaultArgs: [
              // Keep CloakBrowser 0.8's ignored defaults and let Chromium throttle background tabs.
              '--enable-automation', '--enable-unsafe-swiftshader', '--disable-background-timer-throttling',
              '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
            ],
            ...(launchEnv ? { env: launchEnv } : {}),
          },
        };
        identity = cloakIdentity;
        cloakOptions = baseOptions;
        context = await openCloakContext(executablePath, baseOptions, userDataDir);
        this.isolatedWindowOptions = { ...baseOptions, contextOptions };
      } else {
        const executablePath = backend === 'aliasmode' ? resolvedAlias!.executable : resolvedApostateExe;
        const version = backend === 'aliasmode' ? resolvedAlias!.version : undefined;
        const alternate = {
          executablePath,
          userDataDir: userDataDir as string,
          headless,
          proxy: preparedProxy?.proxy,
          restrictPeers,
          domainsRestricted: !!domains,
          viewport: options.viewport ?? contextViewport ?? undefined,
          contextOptions,
        };
        if (backend === 'aliasmode') {
          context = await launchAliasMode(options, alternate);
          identity = { engine: 'aliasmode', executable: executablePath, version, eligible: true };
        } else {
          const launched = await launchApostate(options, alternate);
          context = launched.context;
          await this.applyContextSettings(context, headless);
          identity = {
            engine: 'apostate',
            executable: launched.identity.executablePath || executablePath,
            version: launched.identity.version,
            eligible: true,
          };
        }
      }

      this.isPersistentContext = !!userDataDir;
      this.contexts.push(context);
      this.browser = context.browser();
      if (cloakOptions && this.browser) await humanizeBrowser(this.browser, cloakOptions);
      if (domains) await this.restrictContext(context, domains);
      if (restrictPeers) await protectPeerConnections(context);
      const page = context.pages()[0] ?? await context.newPage();
      if (backend === 'cloakbrowser' && headless) await verifyHeadlessIdentity(page);
      this.registerPage(page);

      for (const openContext of this.contexts) {
        await this.applyLaunchScripts(openContext, options.initScripts);
        await this.applyInitScripts(openContext);
        if (options.enable?.length) await installReactDevTools(openContext);
        openContext.on('page', (created) => this.registerPage(created));
        await this.applyContextPermissions(openContext);
      }
      await this.waitForPageSetup();
      if (options.storageState) await loadBrowserState(this.getPage(), { path: options.storageState });
      if (backend === 'cloakbrowser') {
        const { storageState: _state, ...isolatedContextOptions } = contextOptions;
        this.isolatedWindowOptions = { ...(this.isolatedWindowOptions as LaunchContextOptions), contextOptions: isolatedContextOptions };
      }
      this.browserIdentity = identity;
      this.effectiveBackend = backend;
      this.peerConnectionsRestricted = restrictPeers;
      this.preparedProxy = preparedProxy;
      this.preparedCATrust = preparedCATrust;
      this.lastLaunchOptions = { ...options, allowedDomains: domains, clearCaCert: undefined };
    } catch (error) {
      if (this.contexts.length > 0) await this.close({ preserveLaunchOptions: true }).catch(() => {});
      else await this.releaseProfileResources();
      // Only remove empty directories. Another writer may already own the profile.
      if (createdProfileDir) await rmdir(createdProfileDir).catch(() => {});
      await preparedProxy?.close().catch(() => {});
      await preparedCATrust?.cleanup();
      throw error;
    }
  }

  private async applyContextSettings(context: BrowserContext, headless: boolean): Promise<void> {
    if (this.contextSettings.extraHTTPHeaders) {
      const headers = headless
        ? sanitizeIdentityHeaders(this.contextSettings.extraHTTPHeaders)
        : this.contextSettings.extraHTTPHeaders;
      await context.setExtraHTTPHeaders(headers);
    }
    if (this.contextSettings.geolocation) {
      await context.setGeolocation(this.contextSettings.geolocation);
    }
    if (this.contextSettings.httpCredentials) {
      await context.setHTTPCredentials(this.contextSettings.httpCredentials);
    }
    if (this.contextSettings.offline !== undefined) {
      await context.setOffline(this.contextSettings.offline);
    }
  }

  private async restrictContext(context: BrowserContext, domains: string[]) {
    await context.addInitScript(() => {
      try {
        if ('serviceWorker' in navigator && navigator.serviceWorker) {
          Object.defineProperty(navigator.serviceWorker, 'register', {
            value: () => Promise.reject(new DOMException('Service workers are blocked by allowed-domains policy.', 'SecurityError')),
            configurable: false,
          });
        }
      } catch {
        // Ignore if serviceWorker is already non-configurable or unavailable.
      }
    });
    await context.route('**/*', route => {
      try { assertDomain(domains, route.request().url()); }
      catch { return route.abort('blockedbyclient'); }
      return route.fallback();
    });
    await context.routeWebSocket('**/*', socket => {
      try { assertDomain(domains, socket.url()); }
      catch { return socket.close({ code: 1008, reason: 'Domain denied by policy' }); }
      socket.connectToServer();
    });
  }

  async enableReactDiagnostics() {
    await Promise.all(this.contexts.map(context => installReactDevTools(context)));
    if (this.lastLaunchOptions) this.lastLaunchOptions.enable = ['react-devtools'];
  }

  async setContent(html: string, frame = this.getFrame()) {
    // Playwright's setContent waits for a console marker CloakBrowser suppresses.
    await frame.evaluate(markup => {
      document.open();
      document.write(markup);
      document.close();
    }, html);
    await frame.waitForFunction(() => document.readyState === 'complete');
  }

  // ── Page listeners ──────────────────────────────────────────────────────

  private setupPageListeners(page: Page): void {
    page.on('console', (msg) => {
      this.consoleMessages.push({ type: msg.type(), text: msg.text() });
    });

    page.on('pageerror', (error) => {
      this.pageErrors.push(error.message);
    });

    page.on('request', (request) => {
      const entry: TrackedRequest = {
        id: `r${this.nextRequestId++}`,
        url: request.url(),
        method: request.method(),
        resourceType: request.resourceType(),
        requestHeaders: request.headers(),
        postData: request.postData(),
      };
      this.trackedRequests.push(entry);
      this.requestEntries.set(request, entry);
    });

    page.on('response', (response) => {
      const entry = this.requestEntries.get(response.request());
      if (entry) {
        entry.status = response.status();
        entry.responseHeaders = response.headers();
        if (entry.resourceType === 'fetch' || entry.resourceType === 'xhr') this.flowResponses.set(entry, response);
      }
    });

    page.on('dialog', async (dialog) => {
      if (dialog.type() === 'alert' || dialog.type() === 'beforeunload') {
        await dialog.accept().catch(() => {});
        return;
      }
      this.pendingDialog = dialog;
    });

    // A main-frame URL change (full document, History API, or fragment) makes
    // every ref from the previous snapshot stale. Clearing them here keeps the
    // next click honest instead of binding the ref to whatever now matches the
    // old role and name.
    page.on('framenavigated', (frame) => {
      if (page === this.pages[this.activePageIndex] && (frame === page.mainFrame() || frame === this.snapshotFrame)) {
        this.invalidateSnapshotState();
      }
      // Chromium clears the media type when it replaces an about:blank document.
      if (frame === page.mainFrame() && this.mediaEmulation?.media) {
        const setup = this.pageSetup.get(page)?.then(() => page.emulateMedia(this.mediaEmulation ?? {}));
        if (setup) this.trackPageSetup(page, setup);
      }
    });
  }

  /** Explicit tabs await replay before their first navigation. */
  async applyStoredPageState(page: Page): Promise<void> {
    await this.tabLifecycle.initialize(page);
    if (this.viewportSettings) await this.applyViewport(page, this.viewportSettings);
    if (this.mediaEmulation) await page.emulateMedia(this.mediaEmulation);
    await this.applyNavigatorSettings(page, this.navigatorSettings);
  }

  private async applyInitScripts(context: BrowserContext) {
    for (const script of this.initScripts.values()) {
      script.registrations.set(context, await context.addInitScript({ content: script.source }));
    }
  }

  private async applyLaunchScripts(context: BrowserContext, paths: string[] = []) {
    for (const path of paths) await context.addInitScript({ path: validateFilePath(path) });
  }

  async registerInitScript(source: string) {
    const identifier = `init-${this.nextInitScriptId++}`;
    const registrations = new Map<BrowserContext, Disposable>();
    try {
      for (const context of this.contexts) registrations.set(context, await context.addInitScript({ content: source }));
    } catch (error) {
      await Promise.allSettled([...registrations.values()].map(script => script.dispose()));
      throw error;
    }
    this.initScripts.set(identifier, { source, registrations });
    return identifier;
  }

  async removeInitScript(identifier: string) {
    const script = this.initScripts.get(identifier);
    if (!script) throw new Error(`Unknown init script "${identifier}"`);
    await Promise.all([...script.registrations.values()].map(registration => registration.dispose()));
    this.initScripts.delete(identifier);
  }

  private async applyNavigatorSettings(page: Page, settings: typeof this.navigatorSettings) {
    if (!settings.timezone && !settings.locale && !settings.userAgent) return;
    const session = await this.pageCDP(page);
    if (settings.timezone) await session.send('Emulation.setTimezoneOverride', { timezoneId: settings.timezone });
    if (settings.locale) await session.send('Emulation.setLocaleOverride', { locale: settings.locale });
    if (settings.userAgent || settings.locale) {
      const userAgent = settings.userAgent ?? await page.evaluate(() => navigator.userAgent);
      await session.send('Emulation.setUserAgentOverride', {
        userAgent: this.lastLaunchOptions?.headless === false ? userAgent : sanitizeBrowserIdentity(userAgent),
        acceptLanguage: settings.locale,
      });
    }
  }

  async setNavigatorSettings(settings: typeof this.navigatorSettings) {
    const next = { ...this.navigatorSettings, ...settings };
    await this.applyNavigatorSettings(this.getPage(), next);
    this.navigatorSettings = next;
  }

  async setMediaEmulation(state: MediaEmulationState): Promise<void> {
    const next = { ...this.mediaEmulation, ...state };
    await this.getPage().emulateMedia(next);
    this.mediaEmulation = next;
  }

  private async applyViewport(page: Page, viewport: ViewportSettings): Promise<void> {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const existing = this.pageEmulation.get(page);
    if (!existing && !viewport.deviceScaleFactor && !viewport.userAgent && !viewport.hasTouch) return;
    const session = existing ?? await page.context().newCDPSession(page);
    this.pageEmulation.set(page, session);
    await session.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height,
      deviceScaleFactor: viewport.deviceScaleFactor ?? 1, mobile: viewport.mobile ?? false });
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: viewport.hasTouch ?? false });
    if (viewport.userAgent) await session.send('Emulation.setUserAgentOverride', {
      userAgent: this.lastLaunchOptions?.headless === false ? viewport.userAgent : sanitizeBrowserIdentity(viewport.userAgent),
    });
  }

  async setViewport(viewport: ViewportSettings): Promise<void> {
    const next = { ...this.viewportSettings, ...viewport };
    await this.applyViewport(this.getPage(), next);
    this.viewportSettings = next;
  }

  private async applyContextPermissions(context: BrowserContext): Promise<void> {
    for (const [origin, names] of this.permissions) {
      await context.grantPermissions([...names], origin ? { origin } : undefined);
    }
  }

  async grantPermissions(names: string[], origin?: string) {
    const permissions = new Set([...(this.permissions.get(origin ?? '') ?? []), ...names]);
    await this.getContext().grantPermissions([...permissions], origin ? { origin } : undefined);
    this.permissions.set(origin ?? '', permissions);
  }

  async setGeolocation(value: NonNullable<ContextSettings['geolocation']>) {
    await this.getContext().setGeolocation(value);
    await this.grantPermissions(['geolocation']);
    this.contextSettings.geolocation = value;
  }

  async setExtraHTTPHeaders(value: NonNullable<ContextSettings['extraHTTPHeaders']>) {
    if (this.lastLaunchOptions?.headless !== false) value = sanitizeIdentityHeaders(value);
    await this.getContext().setExtraHTTPHeaders(value);
    this.contextSettings.extraHTTPHeaders = value;
  }

  async setHTTPCredentials(value: NonNullable<ContextSettings['httpCredentials']>) {
    await this.getContext().setHTTPCredentials(value);
    this.contextSettings.httpCredentials = value;
  }

  async setOffline(value: boolean) {
    await this.getContext().setOffline(value);
    this.contextSettings.offline = value;
  }

  /** Drop refs and frame scope after a navigation. */
  invalidateSnapshotState(): void {
    this.snapshotGeneration++;
    this.snapshotPage = null;
    this.snapshotFrame = null;
    this.refMap = {};
    this.lastSnapshot = '';
    this.activeFrame = null;
  }

  private readonly downloads = new WeakMap<Page, Download[]>();

  async waitForDownload(page: Page, timeout: number, trigger?: Locator): Promise<Download> {
    const queue = this.downloads.get(page);
    if (!queue) throw new Error('Page closed before the download started.');
    if (!trigger) {
      const pending = queue.shift();
      if (pending) return pending;
    }
    let accepting = true;
    const next = page.waitForEvent('download', {
      timeout,
      predicate: candidate => {
        const index = queue.indexOf(candidate);
        if (!accepting || index < 0) return false;
        queue.splice(index, 1);
        return true;
      },
    });
    if (!trigger) return next;
    try {
      const [download] = await Promise.all([next, trigger.click({ timeout })]);
      return download;
    } finally {
      accepting = false;
    }
  }

  private registerPage(page: Page): void {
    if (this.pages.includes(page)) return;
    this.pages.push(page);
    this.tabIds.set(page, `t${this.nextTabId++}`);
    this.setupPageListeners(page);
    const downloads: Download[] = [];
    this.downloads.set(page, downloads);
    page.on('download', download => {
      if (downloads.length === 32) downloads.shift();
      downloads.push(download);
    });
    this.trackPageSetup(page, this.applyStoredPageState(page));
    page.on('close', () => {
      if (this.snapshotPage === page) this.invalidateSnapshotState();
    });
  }

  private trackPageSetup(page: Page, setup: Promise<void>) {
    this.pageSetup.set(page, setup);
    void setup.catch(error => {
      if (!page.isClosed()) this.pageErrors.push(`Page setup failed: ${error instanceof Error ? error.message : error}`);
    });
  }

  // ── Active page / frame ─────────────────────────────────────────────────

  getPage(): Page {
    this.pruneClosedPages();
    const page = this.pages[this.activePageIndex];
    if (!page) {
      throw new Error('No browser page available. Call launch() first.');
    }
    return page;
  }

  getContext(): BrowserContext {
    this.pruneClosedPages();
    const context = this.pages[this.activePageIndex]?.context() ?? this.contexts[0];
    if (!context) throw new Error('No browser context available. Call launch() first.');
    return context;
  }

  getFrame(): Frame {
    if (this.activeFrame) {
      return this.activeFrame;
    }
    return this.getPage().mainFrame();
  }

  setActiveFrame(frame: Frame | null): void {
    if (this.activeFrame !== frame) this.invalidateSnapshotState();
    this.activeFrame = frame;
  }

  // ── Snapshot ────────────────────────────────────────────────────────────

  async getSnapshot(
    options: SnapshotOptions = {},
  ): Promise<{ tree: string; refs: Record<string, RefData> }> {
    const page = this.getPage();
    const generation = this.snapshotGeneration;
    const frame = this.getFrame();
    const result = await getEnhancedSnapshot(frame, options, generation);
    if (page.isClosed() || page !== this.getPage() || generation !== this.snapshotGeneration) {
      throw new Error('Page changed during snapshot. Run snapshot again.');
    }
    this.snapshotPage = page;
    this.snapshotFrame = frame;
    this.refMap = result.refs;
    this.lastSnapshot = result.tree;
    return result;
  }

  // ── Locator for ref ─────────────────────────────────────────────────────

  getLocatorForRef(ref: string) {
    const data = this.resolveRef(ref);
    if (!data) {
      throw new Error(`Unknown ref "${ref}". Run 'snapshot' to get updated refs.`);
    }

    return (this.snapshotFrame ?? this.getFrame()).locator(`cloakref=${ref}`);
  }

  // ── Tab management ──────────────────────────────────────────────────────

  async newTab(url?: string, label?: string): Promise<Page> {
    const context = this.getContext();
    if (label && this.tabLabels.has(label)) {
      throw new Error(`Tab label "${label}" is already in use.`);
    }
    const page = await context.newPage();
    this.registerPage(page);
    this.invalidateSnapshotState();
    this.activePageIndex = this.pages.indexOf(page);
    await page.bringToFront();
    if (label) {
      this.tabLabels.set(label, page);
    }

    // Explicit tabs await setup before navigation.
    await this.pageSetup.get(page);

    if (url) {
      await page.goto(url);
      await this.pageSetup.get(page);
    }

    return page;
  }

  async newWindow(viewport?: { width: number; height: number }) {
    if (!this.browser) throw new Error('No browser available. Call launch() first.');
    const options = this.isolatedWindowOptions;
    const context = await this.browser.newContext(options ? buildContextOptions({
      ...options, contextOptions: { ...options.contextOptions, ...this.contextSettings },
    }) : {
      ...this.contextSettings,
      viewport: viewport ?? null,
      ...(this.lastLaunchOptions?.colorScheme ? { colorScheme: this.lastLaunchOptions.colorScheme } : {}),
      ...(this.lastLaunchOptions?.ignoreHTTPSErrors !== undefined ? { ignoreHTTPSErrors: this.lastLaunchOptions.ignoreHTTPSErrors } : {}),
      ...(this.allowedDomains ? { serviceWorkers: 'block' as const } : {}),
    });
    try {
      if (this.allowedDomains) await this.restrictContext(context, this.allowedDomains);
      if (this.peerConnectionsRestricted) await protectPeerConnections(context);
      await this.applyContextPermissions(context);
      await this.applyLaunchScripts(context, this.lastLaunchOptions?.initScripts);
      await this.applyInitScripts(context);
      if (this.lastLaunchOptions?.enable?.length) await installReactDevTools(context);
      const page = await context.newPage();
      if (options?.headless) await verifyHeadlessIdentity(page);
      this.contexts.push(context);
      context.once('close', () => {
        this.contexts = this.contexts.filter(open => open !== context);
      });
      context.on('page', (created) => this.registerPage(created));
      this.registerPage(page);
      page.once('close', () => {
        if (context.pages().length === 0) void context.close().catch(() => {});
      });
      await this.pageSetup.get(page);
      if (viewport) await this.applyViewport(page, viewport);
      await this.switchTab(this.pages.indexOf(page));
      return { tabId: this.tabIds.get(page), total: this.pages.length };
    } catch (error) {
      await context.close().catch(() => {});
      throw error;
    }
  }

  private resolveTab(target: string) {
    const page = this.pages.find(candidate => this.tabIds.get(candidate) === target)
      ?? this.tabLabels.get(target) ?? (/^\d+$/.test(target) ? this.pages[Number(target)] : undefined);
    if (!page || page.isClosed()) throw new Error(`Unknown tab "${target}". Run 'tab' to list tabs.`);
    return page;
  }

  async setTabKeep(keep: TabKeep, target?: string) {
    this.pruneClosedPages();
    const page = target ? this.resolveTab(target) : this.getPage();
    await this.tabLifecycle.set(page, keep, () => this.pages[this.activePageIndex] === page, this.lastLaunchOptions?.headless ?? true);
    const label = [...this.tabLabels].find(([, labelled]) => labelled === page)?.[0] ?? null;
    return { tabId: this.tabIds.get(page), label, keep };
  }

  getTabId(page: Page): string | undefined {
    return this.tabIds.get(page);
  }

  getTabList(): Array<{ index: number; tabId: string; label?: string; url: string; title: string; active: boolean; keep: TabKeep }> {
    this.pruneClosedPages();
    return this.pages.map((page, index) => ({
      index,
      tabId: this.tabIds.get(page) ?? `t${index + 1}`,
      label: [...this.tabLabels.entries()].find(([, labelledPage]) => labelledPage === page)?.[0],
      url: page.url(),
      title: page.url(), // title() is async, use url as sync fallback
      active: index === this.activePageIndex,
      keep: this.tabLifecycle.mode(page),
    }));
  }

  async switchTab(index: number): Promise<void> {
    this.pruneClosedPages();
    if (index < 0 || index >= this.pages.length) {
      throw new Error(`Tab index ${index} out of range (0-${this.pages.length - 1}).`);
    }
    const page = this.pages[index];
    await this.tabLifecycle.thaw(page);
    await page.bringToFront();
    this.invalidateSnapshotState();
    this.activePageIndex = this.pages.indexOf(page);
  }

  async switchTabTarget(target: string): Promise<void> {
    this.pruneClosedPages();
    await this.switchTab(this.pages.indexOf(this.resolveTab(target)));
  }

  async closeTab(index?: number): Promise<void> {
    this.pruneClosedPages();
    const idx = index ?? this.activePageIndex;
    if (idx < 0 || idx >= this.pages.length) {
      throw new Error(`Tab index ${idx} out of range (0-${this.pages.length - 1}).`);
    }

    const page = this.pages[idx];
    const activePage = this.pages[this.activePageIndex];
    this.invalidateSnapshotState();
    await page.close();
    this.pages.splice(idx, 1);
    this.tabIds.delete(page);
    for (const [label, labelledPage] of this.tabLabels) {
      if (labelledPage === page) this.tabLabels.delete(label);
    }

    this.activePageIndex = activePage && activePage !== page
      ? Math.max(0, this.pages.indexOf(activePage))
      : Math.min(idx, Math.max(0, this.pages.length - 1));
  }

  async closeTabTarget(target: string): Promise<void> {
    this.pruneClosedPages();
    await this.closeTab(this.pages.indexOf(this.resolveTab(target)));
  }

  getDialogStatus(): { open: boolean; type?: string; message?: string } {
    return this.pendingDialog
      ? { open: true, type: this.pendingDialog.type(), message: this.pendingDialog.message() }
      : { open: false };
  }

  async handleDialog(accept: boolean, promptText?: string): Promise<void> {
    const dialog = this.pendingDialog;
    if (!dialog) throw new Error('No dialog is currently open.');
    this.pendingDialog = null;
    if (accept) await dialog.accept(promptText);
    else await dialog.dismiss();
  }

  async getRuntimeStatus(): Promise<RuntimeStatus> {
    this.pruneClosedPages();
    const tabs = await Promise.all(this.pages.map(async (page, index) => ({
      index,
      url: page.url(),
      title: await page.title().catch(() => page.url()),
    })));
    const activePage = this.pages[this.activePageIndex];

    return {
      launched: this.isLaunched(),
      backend: this.effectiveBackend,
      backendVersion: this.browserIdentity?.version,
      executablePath: this.browserIdentity?.executable || undefined,
      activePageIndex: activePage ? this.activePageIndex : null,
      activePage: activePage
        ? {
            url: activePage.url(),
            title: await activePage.title().catch(() => activePage.url()),
          }
        : undefined,
      tabs,
      contextCount: this.contexts.length,
      recording: this.recording.status(),
      streamUrl: this.streamUrl,
    };
  }

  async waitForPageSetup(): Promise<void> {
    this.pruneClosedPages();
    const page = this.pages[this.activePageIndex];
    if (!page) return;
    await this.tabLifecycle.thaw(page);
    await this.pageSetup.get(page);
  }

  private async cdpDeadline<T>(operation: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([operation, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('CDP operation timed out')), 5000);
      })]);
    } finally { clearTimeout(timer); }
  }

  private pageCDP(page: Page) {
    const existing = this.pageSessions.get(page);
    if (existing) return existing;
    const session = page.context().newCDPSession(page);
    this.pageSessions.set(page, session);
    void session.catch(() => this.pageSessions.delete(page));
    return session;
  }

  async sendCDP(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const session = await this.pageCDP(this.getPage());
    return this.cdpDeadline(session.send(method as any, params as any));
  }

  getBrowserIdentity() {
    return this.browserIdentity;
  }

  async openDevTools(noOpen = false) {
    if (!this.browser) throw new Error('Browser not launched');
    await this.stopInspection();
    const inspection = await InspectServer.start(this.getPage(), this.browser);
    this.inspection = inspection;
    if (!noOpen) showDevTools(inspection.url);
    return { opened: true, url: inspection.url };
  }

  async stopInspection() {
    const inspection = this.inspection;
    this.inspection = undefined;
    await inspection?.stop();
  }

  // ── Diagnostics ─────────────────────────────────────────────────────────

  getConsoleMessages(clear?: boolean): Array<{ type: string; text: string }> {
    const messages = [...this.consoleMessages];
    if (clear) {
      this.consoleMessages = [];
    }
    return messages;
  }

  getPageErrors(clear?: boolean): string[] {
    const errors = [...this.pageErrors];
    if (clear) {
      this.pageErrors = [];
    }
    return errors;
  }

  getTrackedRequests(
    filter?: string,
    clear?: boolean,
  ): TrackedRequest[] {
    let requests = [...this.trackedRequests];
    if (filter) {
      requests = requests.filter((r) => r.url.includes(filter));
    }
    if (clear) {
      this.trackedRequests = [];
    }
    return requests;
  }

  getFlowResponse(request: TrackedRequest): BrowserResponse | undefined {
    return this.flowResponses.get(request);
  }

  getRequest(id: string): TrackedRequest | undefined {
    return this.trackedRequests.find((request) => request.id === id);
  }

  async startProfiler(): Promise<void> {
    if (this.profilerSession) throw new Error('Profiler is already running.');
    const session = await this.createInputSession();
    await session.send('Profiler.enable');
    await session.send('Profiler.start');
    this.profilerSession = session;
  }

  async stopProfiler(): Promise<unknown> {
    const session = this.profilerSession;
    if (!session) throw new Error('Profiler is not running.');
    this.profilerSession = null;
    const result = await session.send('Profiler.stop');
    await session.send('Profiler.disable').catch(() => {});
    await session.detach().catch(() => {});
    return result.profile;
  }

  // ── Recording ───────────────────────────────────────────────────────────

  async startRecording(path: string, fps?: number, options?: RecordingOptions): Promise<RecordingStatus> {
    return this.recording.start(this.getPage(), path, fps, options);
  }

  async stopRecording(): Promise<RecordingResult> {
    return this.recording.stop();
  }

  async restartRecording(
    path: string,
    fps?: number,
    options?: RecordingOptions,
  ): Promise<{ previousPath: string | null; status: RecordingStatus }> {
    return this.recording.restart(this.getPage(), path, fps, options);
  }

  recordingStatus(): RecordingStatus {
    return this.recording.status();
  }

  // ── CDP streaming / remote input ────────────────────────────────────────

  isScreencasting(): boolean { return this.screencastSession !== null; }

  async startScreencast(onFrame: (data: string) => void, onUrl?: (url: string) => void, options: { format?: 'jpeg' | 'png'; quality?: number; maxWidth?: number; maxHeight?: number } = {}): Promise<void> {
    if (this.screencastSession) return;
    const page = this.getPage();
    const session = await page.context().newCDPSession(page);
    try {
      await this.cdpDeadline(session.send('Page.enable'));
      let mainFrameId: string | undefined;
      const publish = (url: string) => { this.streamUrl = url; onUrl?.(url); };
      session.on('Page.screencastFrame', (params: { data: string; sessionId: number }) => {
        if (this.screencastSession === session) onFrame(params.data);
        void session.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
      });
      session.on('Page.frameNavigated', (params: { frame: { id: string; parentId?: string; url: string } }) => {
        if (!params.frame.parentId) { mainFrameId = params.frame.id; publish(params.frame.url); }
      });
      session.on('Page.navigatedWithinDocument', (params: { frameId: string; url: string }) => {
        if (params.frameId === mainFrameId) publish(params.url);
      });
      const tree = await this.cdpDeadline(session.send('Page.getFrameTree'));
      mainFrameId = tree.frameTree.frame.id;
      this.screencastSession = session;
      this.screencastPage = page;
      await this.cdpDeadline(session.send('Page.startScreencast', {
        format: 'jpeg', quality: 60, maxWidth: page.viewportSize()?.width ?? 1920,
        maxHeight: page.viewportSize()?.height ?? 947, ...options,
      }));
      publish(page.url());
    } catch (error) {
      this.screencastSession = null;
      this.screencastPage = null;
      await this.cdpDeadline(session.detach()).catch(() => {});
      throw error;
    }
  }

  async stopScreencast(): Promise<void> {
    const session = this.screencastSession;
    if (!session) {
      return;
    }

    this.screencastSession = null;
    this.screencastPage = null;
    this.streamUrl = null;
    try {
      await this.cdpDeadline(session.send('Page.stopScreencast'));
    } finally {
      await this.cdpDeadline(session.detach()).catch(() => {});
    }
  }

  async injectMouseEvent(message: StreamMouseInput): Promise<void> {
    const session = await this.createInputSession();
    const button = message.button ?? 'left';
    const base = { x: message.x, y: message.y, button };

    switch (message.action) {
      case 'move':
        await session.send('Input.dispatchMouseEvent', { ...base, type: 'mouseMoved', button: 'none' });
        return;
      case 'down':
        await session.send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed', clickCount: 1 });
        return;
      case 'up':
        await session.send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased', clickCount: 1 });
        return;
      case 'click':
        await session.send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed', clickCount: 1 });
        await session.send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased', clickCount: 1 });
        return;
    }
  }

  async injectKeyboardEvent(message: StreamKeyboardInput): Promise<void> {
    const session = await this.createInputSession();
    const payload = { key: message.key, modifiers: this.encodeModifiers(message.modifiers) };

    switch (message.action) {
      case 'keydown':
        await session.send('Input.dispatchKeyEvent', { ...payload, type: 'keyDown' });
        return;
      case 'keyup':
        await session.send('Input.dispatchKeyEvent', { ...payload, type: 'keyUp' });
        return;
      case 'press':
        await session.send('Input.dispatchKeyEvent', { ...payload, type: 'keyDown' });
        await session.send('Input.dispatchKeyEvent', { ...payload, type: 'keyUp' });
        return;
    }
  }

  async injectTouchEvent(message: StreamTouchInput): Promise<void> {
    const session = await this.createInputSession();
    const typeByAction = {
      start: 'touchStart',
      move: 'touchMove',
      end: 'touchEnd',
      cancel: 'touchCancel',
    } as const;
    const touchPoints = message.action === 'end' || message.action === 'cancel'
      ? []
      : [{ x: message.x, y: message.y }];

    await session.send('Input.dispatchTouchEvent', {
      type: typeByAction[message.action],
      touchPoints,
    });
  }

  private async createInputSession(): Promise<CDPSession> {
    if (!this.screencastSession || !this.screencastPage || this.screencastPage.isClosed()) {
      throw new Error('No streamed page is available for input');
    }
    return this.screencastSession;
  }

  private pruneClosedPages(): void {
    const activePage = this.pages[this.activePageIndex];
    if (activePage?.isClosed()) this.invalidateSnapshotState();
    this.pages = this.pages.filter((page) => !page.isClosed());
    if (activePage && !activePage.isClosed()) {
      this.activePageIndex = this.pages.indexOf(activePage);
    }
    if (this.activePageIndex < 0) {
      this.activePageIndex = 0;
    }
    if (this.activePageIndex >= this.pages.length) {
      this.activePageIndex = Math.max(0, this.pages.length - 1);
    }
    if (this.pages.length === 0) {
      this.activeFrame = null;
    }
  }

  private encodeModifiers(modifiers: string[] = []): number {
    const bits: Record<string, number> = {
      Alt: 1,
      Control: 2,
      Meta: 4,
      Shift: 8,
    };
    return modifiers.reduce((mask, modifier) => mask | (bits[modifier] ?? 0), 0);
  }

  // ── Teardown ────────────────────────────────────────────────────────────

  releaseProfileResourcesSync(): void {
    const lock = this.profileLock;
    this.profileLock = undefined;
    try { lock?.releaseSync(); } catch { /* process exiting */ }
    if (this.transientProfileDir) {
      try { rmSync(this.transientProfileDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }

  private async releaseProfileResources(): Promise<void> {
    const lock = this.profileLock;
    this.profileLock = undefined;
    await lock?.release().catch(() => {});
    const directory = this.transientProfileDir;
    this.transientProfileDir = undefined;
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }

  async close(options: { preserveLaunchOptions?: boolean } = {}): Promise<void> {
    const inspectionError = await this.stopInspection().then(() => undefined, error => error);
    await this.recording.shutdown();
    let streamError: unknown;
    try { await this.stopScreencast(); } catch (error) { streamError = error; }

    for (const context of this.contexts) {
      try {
        await context.close();
      } catch {
        // ignore — context may already be closed
      }
    }

    if (this.browser) {
      try {
        await this.browser.close();
      } catch {
        // ignore
      }
    }
    let proxyError: unknown;
    try { await this.preparedProxy?.close(); } catch (error) { proxyError = error; }
    this.preparedProxy = undefined;
    this.browserIdentity = undefined;
    this.effectiveBackend = 'unset';
    this.peerConnectionsRestricted = false;
    await this.preparedCATrust?.cleanup();
    this.preparedCATrust = null;

    // Reset all state
    this.browser = null;
    this.contexts = [];
    for (const script of this.initScripts.values()) script.registrations.clear();
    this.pages = [];
    this.activePageIndex = 0;
    this.invalidateSnapshotState();
    this.consoleMessages = [];
    this.pageErrors = [];
    this.trackedRequests = [];
    this.nextRequestId = 1;
    this.isPersistentContext = false;
    this.dialogHandler = null;
    this.pendingDialog = null;
    this.tabIds = new Map();
    this.tabLabels = new Map();
    this.nextTabId = 1;
    this.isolatedWindowOptions = undefined;
    this.streamUrl = null;
    if (!options.preserveLaunchOptions) {
      this.lastLaunchOptions = null;
      this.mediaEmulation = null;
      this.viewportSettings = undefined;
      this.contextSettings = {};
      this.permissions.clear();
      this.initScripts.clear();
      this.navigatorSettings = {};
    }
    await this.releaseProfileResources();
    if (streamError) throw streamError;
    if (proxyError) throw proxyError;
    if (inspectionError) throw inspectionError;
  }
}
