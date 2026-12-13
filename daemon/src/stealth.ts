import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { getDefaultStealthArgs } from 'cloakbrowser';
import { BACKENDS, type Backend } from './backends.js';

// ── Types ──────────────────────────────────────────────────────────────────────

export interface StealthOptions {
  fingerprintSeed?: number;
  platform?: 'windows' | 'macos' | 'linux';
  gpuVendor?: string;
  gpuRenderer?: string;
  args?: string[];
  stealthArgs?: boolean;
}

export interface StealthConfig {
  viewport: { width: number; height: number };
  platform: string;
}

// ── Constants ──────────────────────────────────────────────────────────────────

export const DATA_DIR = path.join(os.homedir(), '.cloak-agent');
export const PROFILES_DIR = path.join(DATA_DIR, 'profiles');

export function profilesDir(): string {
  const root = process.env.CLOAK_AGENT_INSTALL_DIR || path.join(os.homedir(), '.cloak-agent');
  return path.join(root, 'profiles');
}

const BACKEND_DIRS: Record<string, true> = { aliasmode: true, apostate: true };

export function validateProfileName(name: string, backend?: Backend): string {
  if (!name || name.trim() !== name || name.length > 128 || name === '.' || name === '..'
    || name.startsWith('-') || /[/\\\x00-\x1f]/.test(name)) {
    throw new Error(`Invalid profile name "${name}". Use a simple name without path separators.`);
  }
  if (backend === 'cloakbrowser' && BACKEND_DIRS[name]) {
    throw new Error(`Profile name "${name}" is reserved for engine profile storage.`);
  }
  return name;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Map Node's host platform names to CloakBrowser fingerprint platforms. */
export function getDefaultFingerprintPlatform(
  hostPlatform: NodeJS.Platform = os.platform(),
): NonNullable<StealthOptions['platform']> {
  if (hostPlatform === 'darwin') return 'macos';
  if (hostPlatform === 'linux') return 'linux';
  return 'windows';
}

/** Extract the key portion of a CLI arg (everything before the first `=`). */
function argKey(arg: string): string {
  const idx = arg.indexOf('=');
  return idx === -1 ? arg : arg.slice(0, idx);
}

// ── Public API ─────────────────────────────────────────────────────────────────

/**
 * Returns sensible defaults for viewport size and platform.
 */
export function getDefaultStealthConfig(): StealthConfig {
  return {
    viewport: { width: 1920, height: 947 },
    platform: getDefaultFingerprintPlatform(),
  };
}

/**
 * Convert cloak-agent's legacy explicit fingerprint overrides to Chromium args.
 * CloakBrowser owns default stealth args; this only preserves compatibility for
 * callers who deliberately set seed/platform/GPU overrides.
 */
export function buildStealthArgs(options: StealthOptions): string[] {
  const args: string[] = [];

  const wrapperDefaults = options.stealthArgs === true ? getDefaultStealthArgs() : [];
  const wrapperPlatform = wrapperDefaults.find(arg => arg.startsWith('--fingerprint-platform='))?.split('=')[1];
  const platform = options.platform ?? wrapperPlatform ?? getDefaultFingerprintPlatform();
  const hasRawPlatform = options.args?.some((arg) => argKey(arg) === '--fingerprint-platform') ?? false;

  if (options.fingerprintSeed !== undefined) {
    args.push(`--fingerprint=${options.fingerprintSeed}`);
  }
  if (options.platform || (!hasRawPlatform && options.stealthArgs !== false)) {
    args.push(`--fingerprint-platform=${platform}`);
  }
  if (options.gpuVendor) {
    args.push(`--fingerprint-gpu-vendor=${options.gpuVendor}`);
  }
  if (options.gpuRenderer) {
    args.push(`--fingerprint-gpu-renderer=${options.gpuRenderer}`);
  }

  // Merge user-supplied args with deduplication (by key before `=`).
  if (options.args && options.args.length > 0) {
    const existingKeys = new Set(args.map(argKey));
    for (const userArg of options.args) {
      const key = argKey(userArg);
      if (!existingKeys.has(key)) {
        args.push(userArg);
        existingKeys.add(key);
      }
    }
  }

  return args;
}

/**
 * Return the absolute path for a named browser profile. CloakBrowser keeps its
 * historical directory; other engines get their own subtree so no two engines
 * ever write the same profile data.
 */
export function getProfileDir(name: string, backend: Backend = 'cloakbrowser'): string {
  validateProfileName(name, backend);
  const root = profilesDir();
  return backend === 'cloakbrowser' ? path.join(root, name) : path.join(root, backend, name);
}

/** Find the one backend that already owns a named profile. */
export function detectProfileBackend(name: string): Backend | undefined {
  validateProfileName(name);
  const found = BACKENDS.filter(backend => {
    if (backend === 'cloakbrowser' && BACKEND_DIRS[name]) return false;
    return fs.existsSync(getProfileDir(name, backend));
  });
  if (found.length > 1) {
    throw new Error(`Profile "${name}" exists for ${found.join(', ')}. Pass --backend to choose one.`);
  }
  return found[0];
}

function directoriesIn(directory: string): string[] {
  try {
    return fs.readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  } catch {
    return [];
  }
}

/** Named profiles grouped by backend, for diagnostics. */
export function listProfilesByBackend(): Record<Backend, string[]> {
  const root = profilesDir();
  const cloakbrowser = directoriesIn(root).filter(name => !BACKEND_DIRS[name]);
  return {
    cloakbrowser,
    aliasmode: directoriesIn(path.join(root, 'aliasmode')),
    apostate: directoriesIn(path.join(root, 'apostate')),
  };
}

/**
 * List all existing profile directory names across all backends.
 * Returns an empty array when the profiles directory does not yet exist.
 */
export function listProfiles(): string[] {
  const grouped = listProfilesByBackend();
  return [...new Set([...grouped.cloakbrowser, ...grouped.aliasmode, ...grouped.apostate])].sort();
}

/**
 * Ensure a profile directory exists and return its absolute path.
 */
export function ensureProfileDir(name: string, backend: Backend = 'cloakbrowser'): string {
  const dir = getProfileDir(name, backend);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
