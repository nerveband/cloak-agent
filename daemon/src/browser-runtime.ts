import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { binaryInfo } from 'cloakbrowser';

/** Oldest supported CloakBrowser Pro Stable release. */
export const MIN_CLOAKBROWSER_VERSION = '158.0.8127.36.1';

const SEED_FILE = '.cloakbrowser-seed';
const SEED_MIN = 10000;
const SEED_MAX = 99999;

/** Resolve only a locally installed vendor build. The wrapper's cache query is read-only. */
export function resolveCloakBrowser(explicit?: string, pin?: string, releaseChannel?: string) {
  const channel = releaseChannel ?? process.env.CLOAKBROWSER_RELEASE_CHANNEL ?? 'stable';
  if (channel !== 'stable' && channel !== 'preview') throw new Error('Invalid CloakBrowser release channel.');
  const requested = pin ?? process.env.CLOAKBROWSER_VERSION;
  const cached = binaryInfo(requested, channel);
  const override = explicit ?? process.env.CLOAK_AGENT_EXECUTABLE_PATH ?? process.env.CLOAKBROWSER_BINARY_PATH;
  const candidate = override || (cached.installed ? cached.binaryPath : null);
  if (!candidate) {
    throw new Error(`CloakBrowser ${requested ?? channel} is not installed. Install it with the vendor cloakbrowser install command, or configure CLOAK_AGENT_EXECUTABLE_PATH with an installed CloakBrowser build.`);
  }
  let executable: string;
  try {
    executable = fs.realpathSync(candidate);
    fs.accessSync(executable, fs.constants.X_OK);
  } catch {
    throw new Error(`CloakBrowser executable is missing or not executable: ${candidate}`);
  }
  if (/(?:^|[\\/])(?:Google Chrome(?:\.app)?|google-chrome(?:-stable)?)(?:[\\/]|$)/i.test(executable)) {
    throw new Error('Stock Google Chrome is unsupported. Select a CloakBrowser executable.');
  }
  let cachedVersion: string | undefined;
  if (cached.installed && cached.binaryPath && cached.version && fs.realpathSync(cached.binaryPath) === executable) {
    cachedVersion = cached.version;
  }
  const version = assertCloakBrowser(executable, readBrowserVersionOutput(executable), cachedVersion);
  if (requested && version !== requested) throw new Error(`Installed CloakBrowser ${version} does not match requested version ${requested}.`);
  return { executable, version, minimumVersion: MIN_CLOAKBROWSER_VERSION, eligible: true, engine: 'cloakbrowser' as const };
}

export function parseChromiumVersion(text: string): string | null {
  return /\b\d+\.\d+\.\d+\.\d+(?:\.\d+)?\b/.exec(text)?.[0] ?? null;
}

/** Negative when a < b, zero when equal, positive when a > b (first four parts). */
export function compareChromiumVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 5; i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function readBrowserVersionOutput(executable: string): string {
  if (process.platform === 'win32') {
    // Chromium GUI executables cannot reliably write --version to stdout.
    // The literal script reads Windows version resources without evaluating the path.
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$v = (Get-Item -LiteralPath $env:CLOAK_VERSION_PROBE_EXE).VersionInfo; "$($v.ProductName) $($v.ProductVersion)"'],
    { encoding: 'utf8', timeout: 15_000, windowsHide: true, env: { ...process.env, CLOAK_VERSION_PROBE_EXE: executable } }).trim();
  }
  return execFileSync(executable, ['--version'], { encoding: 'utf8', timeout: 15_000 }).trim();
}

export function assertCloakBrowser(executable: string, reported: string, cachedVersion?: string): string {
  const version = parseChromiumVersion(reported);
  const chromium = /^Chromium\s/i.test(reported);
  const vendorBrand = /^CloakBrowser\b/i.test(reported);
  const cachedMatch = chromium && !!cachedVersion && (cachedVersion === version || cachedVersion.split('.').slice(0, 4).join('.') === version);
  if (!version || !(vendorBrand || cachedMatch || chromium && version.split('.').length === 5)) {
    throw new Error(`Expected a CloakBrowser executable at ${executable}. Stock Google Chrome and generic Chromium are unsupported.`);
  }
  const vendorVersion = cachedMatch ? cachedVersion! : version;
  if (compareChromiumVersions(vendorVersion, MIN_CLOAKBROWSER_VERSION) < 0) {
    throw new Error(`CloakBrowser ${vendorVersion} is older than the supported vendor release ${MIN_CLOAKBROWSER_VERSION}.`);
  }
  return vendorVersion;
}

/**
 * CloakBrowser's default stealth args include --no-sandbox, so cloak-agent turns
 * them off and supplies the fingerprint seed itself. A persistent profile keeps
 * its seed in `<userDataDir>/.cloakbrowser-seed`, the file CloakBrowser uses.
 */
export function fingerprintSeedArg(userDataDir?: string): string {
  const random = () => SEED_MIN + Math.floor(Math.random() * (SEED_MAX - SEED_MIN + 1));
  if (!userDataDir) return `--fingerprint=${random()}`;
  const file = path.join(userDataDir, SEED_FILE);
  try {
    const text = fs.readFileSync(file, 'latin1').trim();
    const seed = Number(text);
    if (/^[0-9]+$/.test(text) && seed >= SEED_MIN && seed <= SEED_MAX) return `--fingerprint=${seed}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const seed = random();
  fs.writeFileSync(file, `${seed}\n`);
  return `--fingerprint=${seed}`;
}
