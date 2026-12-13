import { chromium, type BrowserContext, type BrowserContextOptions } from 'playwright-core';
import { launchPersistentContext as launchApostateContext } from '@heretic-tech/apostate';
import { browserPrivacyArgs, sanitizeBrowserIdentity, sanitizeIdentityHeaders } from './browser-privacy.js';
import { aliasmodeSeedArg } from './backends.js';
import type { LaunchProxy } from './launch-proxy.js';
import type { BrowserLaunchOptions } from './browser.js';

export interface AlternateLaunchContext {
  executablePath: string;
  userDataDir: string;
  headless: boolean;
  proxy?: LaunchProxy;
  restrictPeers: boolean;
  domainsRestricted?: boolean;
  viewport?: { width: number; height: number };
  contextOptions: BrowserContextOptions;
}

export interface AlternateIdentity {
  executablePath: string;
  version?: string;
}

function hasArg(args: string[], key: string): boolean {
  return args.some(arg => arg.split('=')[0] === key);
}

function apostateProxy(proxy: LaunchProxy | undefined) {
  if (!proxy) return undefined;
  const settings = typeof proxy === 'string' ? { server: proxy } : proxy;
  const server = settings.server.includes('://') ? settings.server : `http://${settings.server}`;
  return settings.username || settings.password
    ? { server, username: settings.username, password: settings.password }
    : server;
}

/**
 * AliasMode Chromium is a standalone build: drive it with Playwright's own
 * Chromium launcher and its supported fingerprint switches.
 */
export async function launchAliasMode(options: BrowserLaunchOptions, context: AlternateLaunchContext): Promise<BrowserContext> {
  const args = [...(options.args ?? [])];
  const proxy = context.proxy ? (typeof context.proxy === 'string' ? { server: context.proxy } : context.proxy) : undefined;
  if (!hasArg(args, '--fingerprint')) args.unshift(aliasmodeSeedArg(context.userDataDir, options.fingerprintSeed));
  if (options.platform && !hasArg(args, '--fingerprint-platform')) args.push(`--fingerprint-platform=${options.platform}`);
  if (options.timezone && !hasArg(args, '--fingerprint-timezone')) args.push(`--fingerprint-timezone=${options.timezone}`);
  if (options.locale && !hasArg(args, '--fingerprint-locale')) args.push(`--fingerprint-locale=${options.locale}`);
  if (context.viewport && !hasArg(args, '--window-size')) args.push(`--window-size=${context.viewport.width},${context.viewport.height}`);
  if (options.userAgent && !hasArg(args, '--user-agent')) {
    const userAgent = context.headless ? sanitizeBrowserIdentity(options.userAgent) : options.userAgent;
    args.push(`--user-agent=${userAgent}`);
  }
  if (context.domainsRestricted && !hasArg(args, '--disable-background-networking')) {
    args.push('--disable-background-networking');
  }
  if (options.extensionPaths?.length) {
    const paths = options.extensionPaths.join(',');
    args.push(`--disable-extensions-except=${paths}`, `--load-extension=${paths}`);
  }

  const contextOptions: BrowserContextOptions = { ...context.contextOptions };
  if (context.headless && contextOptions.userAgent) {
    contextOptions.userAgent = sanitizeBrowserIdentity(contextOptions.userAgent);
  }
  if (context.headless && contextOptions.extraHTTPHeaders) {
    contextOptions.extraHTTPHeaders = sanitizeIdentityHeaders(contextOptions.extraHTTPHeaders);
  }

  const ignoreDefaultArgs = [
    '--enable-automation',
    '--enable-unsafe-swiftshader',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    ...(options.extensionPaths?.length ? ['--disable-extensions'] : []),
  ];

  return chromium.launchPersistentContext(context.userDataDir, {
    ...options.launchOptions,
    executablePath: context.executablePath,
    chromiumSandbox: true,
    ignoreDefaultArgs,
    headless: context.headless,
    args: browserPrivacyArgs(args, context.restrictPeers),
    ...(proxy ? { proxy } : {}),
    ...(context.viewport ? { viewport: context.viewport } : { viewport: null }),
    ...(options.colorScheme ? { colorScheme: options.colorScheme } : {}),
    ...(options.ignoreHTTPSErrors !== undefined ? { ignoreHTTPSErrors: options.ignoreHTTPSErrors } : {}),
    ...contextOptions,
  });
}

interface ApostateDiagnostics {
  apostateExecutablePath?: string;
  apostateDiagnostics?: { chromium_version?: string; warnings?: string[] };
}

/**
 * Apostate's Node SDK owns browser resolution and download verification. It
 * drives playwright-core when asked, so the returned context is ours.
 */
export async function launchApostate(
  options: BrowserLaunchOptions,
  context: AlternateLaunchContext,
): Promise<{ context: BrowserContext; identity: AlternateIdentity }> {
  const rawArgs = [...(options.args ?? [])];
  if (options.userAgent && !hasArg(rawArgs, '--user-agent')) {
    const userAgent = context.headless ? sanitizeBrowserIdentity(options.userAgent) : options.userAgent;
    rawArgs.push(`--user-agent=${userAgent}`);
  }
  if (context.domainsRestricted && !hasArg(rawArgs, '--disable-background-networking')) {
    rawArgs.push('--disable-background-networking');
  }
  const args = browserPrivacyArgs(rawArgs, context.restrictPeers);
  const proxy = apostateProxy(context.proxy);
  const raw = await launchApostateContext(context.userDataDir, {
    ...(options.fingerprintSeed !== undefined ? { fingerprint: options.fingerprintSeed } : {}),
    ...(options.platform ? { fingerprintPlatform: options.platform } : {}),
    ...(options.locale ? { locale: options.locale } : {}),
    ...(options.timezone ? { timezone: options.timezone } : {}),
    geoip: options.geoip ?? false,
    ...(proxy ? { proxy } : {}),
    headless: context.headless,
    chromiumSandbox: true,
    ...(args.length ? { args } : {}),
    ...(context.executablePath ? { executablePath: context.executablePath } : {}),
    driver: 'playwright-core',
  });
  // The SDK declares `any`; its persistent-context entry point resolves to a
  // playwright-core BrowserContext, which is the object the rest of the daemon uses.
  const launched = raw as BrowserContext & ApostateDiagnostics;
  return {
    context: launched,
    identity: {
      executablePath: launched.apostateExecutablePath ?? context.executablePath,
      version: launched.apostateDiagnostics?.chromium_version,
    },
  };
}
