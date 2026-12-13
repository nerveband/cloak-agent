import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { homedir, platform as hostPlatform, arch as hostArch } from 'node:os';
import { join } from 'node:path';
import { parseChromiumVersion } from './browser-runtime.js';
import type { BrowserLaunchOptions } from './browser.js';

export const BACKENDS = ['cloakbrowser', 'aliasmode', 'apostate'] as const;
export type Backend = typeof BACKENDS[number];
export type BackendPreference = Backend | 'auto';

export interface BackendIdentity {
  engine: Backend;
  executable: string;
  version?: string;
  eligible: boolean;
}

type HostPlatform = 'macos' | 'windows' | 'linux' | 'other';
type HostArch = 'arm64' | 'x64' | 'other';

const SEED_FILE = '.aliasmode-seed';

export function parseBackend(value: string | undefined): BackendPreference | undefined {
  if (value === undefined || value === '') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'auto') return 'auto';
  if ((BACKENDS as readonly string[]).includes(normalized)) return normalized as Backend;
  throw new Error(`Unknown browser backend "${value}". Use cloakbrowser, aliasmode, apostate, or auto.`);
}

function normalizePlatform(value: NodeJS.Platform): HostPlatform {
  if (value === 'darwin') return 'macos';
  if (value === 'win32') return 'windows';
  if (value === 'linux') return 'linux';
  return 'other';
}

function normalizeArch(value: string): HostArch {
  if (value === 'arm64') return 'arm64';
  if (value === 'x64') return 'x64';
  return 'other';
}

/** AliasMode publishes macOS arm64/x64, Windows x64, and Linux x64 builds only. */
export function aliasmodeSupported(platform: NodeJS.Platform = hostPlatform(), arch: string = hostArch()): boolean {
  const os = normalizePlatform(platform);
  const cpu = normalizeArch(arch);
  return (os === 'macos' && (cpu === 'arm64' || cpu === 'x64'))
    || (os === 'windows' && cpu === 'x64')
    || (os === 'linux' && cpu === 'x64');
}

/** Apostate publishes macOS arm64/x64, Linux x64/arm64, and Windows x64 builds. */
export function apostateSupported(platform: NodeJS.Platform = hostPlatform(), arch: string = hostArch()): boolean {
  const os = normalizePlatform(platform);
  const cpu = normalizeArch(arch);
  return (os === 'macos' && (cpu === 'arm64' || cpu === 'x64'))
    || (os === 'linux' && (cpu === 'arm64' || cpu === 'x64'))
    || (os === 'windows' && cpu === 'x64');
}

/**
 * Prefer AliasMode, then Apostate, then CloakBrowser. Named profiles keep
 * their recorded engine before this runs; raw user-data directories stay on
 * CloakBrowser unless the caller names an engine.
 */
export function preferredBackend(
  platform: NodeJS.Platform = hostPlatform(),
  arch: string = hostArch(),
): Backend {
  if (aliasmodeSupported(platform, arch)) return 'aliasmode';
  if (apostateSupported(platform, arch)) return 'apostate';
  return 'cloakbrowser';
}

export function selectBackend(
  requested: BackendPreference | undefined,
  platform: NodeJS.Platform = hostPlatform(),
  arch: string = hostArch(),
): Backend {
  if (requested && requested !== 'auto') return requested;
  return preferredBackend(platform, arch);
}

/**
 * Resolve an automatic choice against installed builds. An explicit engine
 * still errors with install guidance instead of switching.
 */
export function selectAvailableBackend(
  requested: BackendPreference | undefined,
  platform: NodeJS.Platform = hostPlatform(),
  arch: string = hostArch(),
  hasAliasMode: () => boolean = () => {
    try {
      resolveAliasMode();
      return true;
    } catch {
      return false;
    }
  },
): Backend {
  if (requested && requested !== 'auto') return requested;
  const preferred = preferredBackend(platform, arch);
  if (preferred !== 'aliasmode' || hasAliasMode()) return preferred;
  return apostateSupported(platform, arch) ? 'apostate' : 'cloakbrowser';
}

const FLAGS: Partial<Record<keyof BrowserLaunchOptions, string>> = {
  licenseKey: '--license-key/--license-file',
  browserVersion: '--browser-version',
  releaseChannel: '--release-channel',
  humanize: '--humanize',
  humanPreset: '--human-preset',
  humanConfig: '--human-config',
  webmcp: '--webmcp',
  caCert: '--ca-cert',
  clearCaCert: '--no-ca-cert',
  stealthArgs: '--stealth-args/--no-stealth-args',
  gpuVendor: '--gpu-vendor',
  gpuRenderer: '--gpu-renderer',
};

const UNSUPPORTED: Record<Backend, readonly (keyof BrowserLaunchOptions)[]> = {
  cloakbrowser: [],
  aliasmode: [
    'licenseKey', 'browserVersion', 'releaseChannel', 'humanize', 'humanPreset', 'humanConfig',
    'webmcp', 'caCert', 'clearCaCert', 'stealthArgs', 'gpuVendor', 'gpuRenderer', 'geoip',
  ],
  apostate: [
    'licenseKey', 'browserVersion', 'releaseChannel', 'humanize', 'humanPreset', 'humanConfig',
    'webmcp', 'caCert', 'clearCaCert', 'stealthArgs', 'gpuVendor', 'gpuRenderer',
    'extensionPaths', 'viewport', 'colorScheme', 'ignoreHTTPSErrors', 'launchOptions',
  ],
};

/** Reject backend-specific options before a process starts. */
export function assertBackendOptions(backend: Backend, options: BrowserLaunchOptions): void {
  if (backend === 'aliasmode' && !aliasmodeSupported()) {
    throw new Error(`AliasMode Chromium publishes no build for ${hostPlatform()}/${hostArch()}; use --backend apostate on Linux ARM64.`);
  }
  if (backend === 'apostate' && !apostateSupported()) {
    throw new Error(`Apostate publishes no build for ${hostPlatform()}/${hostArch()}.`);
  }
  const rejected: string[] = [];
  for (const key of UNSUPPORTED[backend]) {
    const value = options[key];
    if (value !== undefined && value !== false && !(Array.isArray(value) && value.length === 0)) {
      rejected.push(FLAGS[key] ?? `--${key}`);
    }
  }
  if (backend === 'apostate') {
    if (options.contextOptions && Object.keys(options.contextOptions).some(key => key !== 'serviceWorkers')) rejected.push('--context-options');
    if (typeof options.proxy === 'object' && options.proxy?.bypass && options.proxy.bypass !== '<-loopback>') rejected.push('--proxy-bypass');
  }
  if (rejected.length > 0) {
    throw new Error(`The ${backend} backend does not support: ${rejected.join(', ')}. Remove these options or use --backend cloakbrowser.`);
  }
  if (backend !== 'cloakbrowser' && options.fingerprintSeed !== undefined
    && (!Number.isInteger(options.fingerprintSeed) || options.fingerprintSeed < 0)) {
    throw new Error('--fingerprint-seed must be a non-negative integer for this backend.');
  }
}

function executableOrThrow(candidate: string, label: string): string {
  let executable: string;
  try {
    executable = fs.realpathSync(candidate);
  } catch {
    throw new Error(`${label} executable is missing: ${candidate}`);
  }
  try {
    fs.accessSync(executable, fs.constants.X_OK);
  } catch {
    throw new Error(`${label} executable is not executable: ${executable}`);
  }
  return executable;
}

function installDir(): string {
  return process.env.CLOAK_AGENT_INSTALL_DIR || join(homedir(), '.cloak-agent');
}

interface AliasModeReceipt { executable?: string; version?: string }

function readAliasModeReceipt(): AliasModeReceipt | undefined {
  const path = join(installDir(), 'backends', 'aliasmode', 'current.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(path, 'utf8')) as AliasModeReceipt;
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const ALIASMODE_BINARIES = [
  'AliasMode Chromium', 'AliasMode-Chromium', 'Chromium', 'chrome', 'chromium', 'aliasmode-chromium',
  'AliasMode Chromium.exe', 'AliasMode-Chromium.exe', 'Chromium.exe', 'chrome.exe', 'chromium.exe', 'aliasmode-chromium.exe',
];

function isExecutableFile(candidate: string): boolean {
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findAliasModeExecutable(root: string): string | undefined {
  const candidates: string[] = [];
  const collect = (dir: string, depth: number) => {
    if (depth > 5) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isFile() && ALIASMODE_BINARIES.includes(entry.name)) candidates.push(path);
      if (entry.isDirectory()) {
        try {
          for (const macEntry of fs.readdirSync(join(path, 'Contents', 'MacOS'), { withFileTypes: true })) {
            if (macEntry.isFile() && ALIASMODE_BINARIES.includes(macEntry.name)) {
              candidates.push(join(path, 'Contents', 'MacOS', macEntry.name));
            }
          }
        } catch {
          // not a macOS bundle
        }
        if (!entry.name.endsWith('.app')) collect(path, depth + 1);
      }
    }
  };
  collect(root, 0);
  for (const base of [join(root, 'current'), root]) {
    try {
      for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
        if (entry.isFile() && ALIASMODE_BINARIES.includes(entry.name)) candidates.push(join(base, entry.name));
      }
    } catch {
      // directory absent
    }
  }
  const unique = [...new Set(candidates)].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const candidate of unique) {
    if (isExecutableFile(candidate)) {
      try {
        return fs.realpathSync(candidate);
      } catch {
        // keep looking
      }
    }
  }
  return undefined;
}

/**
 * Resolve an AliasMode build installed from its GitHub release. The archive is
 * not downloaded here: an operator verifies SHA256SUMS.txt, then points
 * CLOAK_AGENT_ALIASMODE_PATH or backends/aliasmode/current.json at the binary.
 */
export function resolveAliasMode(explicit?: string): BackendIdentity {
  if (!aliasmodeSupported()) {
    throw new Error(`AliasMode Chromium publishes no build for ${hostPlatform()}/${hostArch()}. Use --backend apostate on Linux ARM64, or pass a custom executable.`);
  }
  const override = explicit ?? process.env.CLOAK_AGENT_ALIASMODE_PATH;
  const receipt = readAliasModeReceipt();
  let executable: string | undefined;
  let fromReceipt = false;
  if (override) {
    executable = executableOrThrow(override, 'AliasMode Chromium');
  } else {
    if (receipt?.executable && isExecutableFile(receipt.executable)) {
      executable = executableOrThrow(receipt.executable, 'AliasMode Chromium');
      fromReceipt = true;
    }
    if (!executable) {
      executable = findAliasModeExecutable(join(installDir(), 'backends', 'aliasmode'));
    }
  }
  if (!executable) {
    throw new Error('AliasMode Chromium is not installed. Download a build from https://github.com/aliasmode/aliasmode-chromium/releases, verify SHA256SUMS.txt, then set CLOAK_AGENT_ALIASMODE_PATH or write backends/aliasmode/current.json with {"executable": "..."}.');
  }
  let version = fromReceipt ? receipt?.version : undefined;
  try {
    version = parseChromiumVersion(execFileSync(executable, ['--version'], { encoding: 'utf8', timeout: 10_000 })) ?? version;
  } catch {
    // The binary may refuse --version without a display; keep receipt metadata.
  }
  return { engine: 'aliasmode', executable, version, eligible: true };
}

export function apostateExecutable(explicit?: string): string | undefined {
  const configured = explicit ?? process.env.CLOAK_AGENT_APOSTATE_PATH;
  return configured ? executableOrThrow(configured, 'Apostate') : undefined;
}

/** Stable per-profile AliasMode seed; a fresh seed without a persistent profile. */
export function aliasmodeSeedArg(userDataDir?: string, explicit?: number): string {
  if (explicit !== undefined) return `--fingerprint=${explicit}`;
  const random = () => 10000 + Math.floor(Math.random() * 90000);
  if (!userDataDir) return `--fingerprint=${random()}`;
  const file = join(userDataDir, SEED_FILE);
  try {
    const text = fs.readFileSync(file, 'latin1').trim();
    const seed = Number(text);
    if (/^[0-9]+$/.test(text) && seed >= 10000 && seed <= 99999) return `--fingerprint=${seed}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const seed = random();
  fs.writeFileSync(file, `${seed}\n`, { mode: 0o600 });
  return `--fingerprint=${seed}`;
}

export const backendAssets: Record<string, string> = {
  'macos-arm64': 'aliasmode-chromium-<version>-macos-arm64.zip',
  'macos-x64': 'aliasmode-chromium-<version>-macos-x64.zip',
  'windows-x64': 'aliasmode-chromium-<version>-windows-x64.zip',
  'linux-x64': 'aliasmode-chromium-<version>-linux-x64.tar.zst',
};
