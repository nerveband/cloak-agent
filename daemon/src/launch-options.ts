import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import type { BrowserLaunchOptions } from './browser.js';
import type { Command } from './protocol.js';
import { parseBackend } from './backends.js';

type LaunchCommand = Extract<Command, { action: 'launch' }>;

export async function readLicenseFile(path: string): Promise<string> {
  const file = await open(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK));
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.size > 16_384 || (process.platform !== 'win32' && (stats.mode & 0o077))) {
      throw new Error('The license file must be a private regular file (owner access only).');
    }
    const key = (await file.readFile('utf8')).trim();
    if (!key) throw new Error('The license file is empty.');
    return key;
  } finally {
    await file.close();
  }
}

export async function buildLaunchOptions(command: LaunchCommand): Promise<BrowserLaunchOptions> {
  const options: BrowserLaunchOptions = {};

  const backend = command.backend ?? parseBackend(process.env.CLOAK_AGENT_BACKEND);
  if (backend) options.backend = backend;

  if (command.enable) options.enable = command.enable;
  if (command.headless !== undefined) options.headless = command.headless;
  if (command.webmcp !== undefined) options.webmcp = command.webmcp;
  if (command.geoip !== undefined) options.geoip = command.geoip;
  if (command.extensionPaths) options.extensionPaths = command.extensionPaths;
  if (command.fingerprintSeed !== undefined) options.fingerprintSeed = command.fingerprintSeed;
  const timezone = command.timezone ?? command.timezoneId ?? command.contextOptions?.timezoneId;
  const locale = command.locale ?? command.contextOptions?.locale;
  if (typeof timezone === 'string') options.timezone = timezone;
  if (typeof locale === 'string') options.locale = locale;
  if (command.platform) options.platform = command.platform;
  if (command.gpuVendor) options.gpuVendor = command.gpuVendor;
  if (command.gpuRenderer) options.gpuRenderer = command.gpuRenderer;
  if (command.proxy || command.proxyBypass !== undefined) {
    const proxy = command.proxy ?? process.env.CLOAK_AGENT_PROXY;
    if (!proxy) throw new Error('Proxy bypass requires a proxy server.');
    options.proxy = {
      ...(typeof proxy === 'string' ? { server: proxy } : proxy),
      ...(command.proxyBypass !== undefined ? { bypass: command.proxyBypass } : {}),
    };
  }
  if (command.stealthArgs !== undefined) options.stealthArgs = command.stealthArgs;
  if (command.userDataDir) options.userDataDir = command.userDataDir;
  if (command.browserVersion) options.browserVersion = command.browserVersion;
  if (command.releaseChannel) options.releaseChannel = command.releaseChannel;
  if (command.colorScheme) options.colorScheme = command.colorScheme;
  if (command.launchOptions) options.launchOptions = command.launchOptions;
  if (command.initScripts) options.initScripts = command.initScripts;
  if (command.licenseKey && command.licenseFile) throw new Error('Supply one CloakBrowser license source.');
  if (command.licenseKey) options.licenseKey = command.licenseKey;
  if (command.licenseFile) options.licenseKey = await readLicenseFile(command.licenseFile);
  if (command.humanize !== undefined) options.humanize = command.humanize;
  if (command.humanPreset) options.humanPreset = command.humanPreset;
  if (command.humanConfig) options.humanConfig = command.humanConfig;
  if (command.contextOptions) {
    const { locale: _locale, timezoneId: _timezone, proxy, ...context } = command.contextOptions;
    if (proxy !== undefined) throw new Error('Set the proxy through the top-level proxy option.');
    options.contextOptions = context;
  }
  if (command.args) options.args = command.args;
  if (command.userAgent) options.userAgent = command.userAgent;
  if (command.viewport) options.viewport = command.viewport;
  if (command.executablePath) options.executablePath = command.executablePath;
  if (command.aliasmodePath) options.aliasmodePath = command.aliasmodePath;
  if (command.apostatePath) options.apostatePath = command.apostatePath;
  if (command.cloakbrowserPath) options.cloakbrowserPath = command.cloakbrowserPath;
  if (command.storageState) options.storageState = command.storageState;
  if (command.ignoreHTTPSErrors !== undefined) options.ignoreHTTPSErrors = command.ignoreHTTPSErrors;
  if (command.profileReadonly !== undefined) options.profileReadonly = command.profileReadonly;
  if (command.waitLockMs !== undefined) options.waitLockMs = command.waitLockMs;
  if (command.profile) options.profile = command.profile;
  if (command.caCert) options.caCert = command.caCert;
  if (command.clearCaCert !== undefined) options.clearCaCert = command.clearCaCert;

  return options;
}
