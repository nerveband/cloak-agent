import { buildLaunchOptions, launchContext, launchPersistentContext, type LaunchContextOptions } from 'cloakbrowser';
import type { BrowserContext } from 'playwright-core';

let launchQueue = Promise.resolve();

// CloakBrowser 0.8 checks the environment override before its downloader.
// Set it only while creating a verified browser, then restore it.
function withInstalledBinary<T>(executablePath: string, fn: () => Promise<T>): Promise<T> {
  const open = launchQueue.then(async () => {
    const previous = process.env.CLOAKBROWSER_BINARY_PATH;
    process.env.CLOAKBROWSER_BINARY_PATH = executablePath;
    try {
      return await fn();
    } finally {
      if (previous === undefined) delete process.env.CLOAKBROWSER_BINARY_PATH;
      else process.env.CLOAKBROWSER_BINARY_PATH = previous;
    }
  });
  launchQueue = open.then(() => {}, () => {});
  return open;
}

export function openCloakContext(executablePath: string, options: LaunchContextOptions, userDataDir?: string): Promise<BrowserContext> {
  return withInstalledBinary(executablePath, () => userDataDir
    ? launchPersistentContext({ ...options, userDataDir }) : launchContext(options));
}

export async function resolveStockGeoip(executablePath: string, options: LaunchContextOptions) {
  const launch = await withInstalledBinary(executablePath, () => buildLaunchOptions(options));
  const args: string[] = launch.args ?? [];
  return {
    args,
    timezone: args.find(arg => arg.startsWith('--fingerprint-timezone='))?.split('=')[1],
    locale: args.find(arg => arg.startsWith('--lang=') || arg.startsWith('--fingerprint-locale='))?.split('=')[1],
  };
}

const unsafeArgs = new Set([
  '--no-sandbox', '--disable-setuid-sandbox', '--disable-seccomp-filter-sandbox',
  '--disable-namespace-sandbox', '--disable-gpu-sandbox', '--no-zygote', '--single-process',
]);

export function validateSandboxArgs(args: string[] = []) {
  for (const arg of args) {
    const key = arg.split('=')[0];
    if (unsafeArgs.has(key)) throw new Error(`Cannot launch Chromium with ${key}.`);
    if (key === '--proxy-server' && /:\/\/[^/\s]*@/.test(arg)) {
      throw new Error('Pass authenticated proxies through the proxy option.');
    }
  }
}

export interface SafeLaunchOptions {
  timeout?: number;
  slowMo?: number;
  handleSIGINT?: boolean;
  handleSIGTERM?: boolean;
  handleSIGHUP?: boolean;
}
