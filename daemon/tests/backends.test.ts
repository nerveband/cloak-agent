import { afterEach, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  aliasmodeSupported, apostateSupported, assertBackendOptions, parseBackend, resolveAliasMode,
  selectAvailableBackend, selectBackend,
  type Backend,
} from '../src/backends.js';
import { acquireProfileLock } from '../src/profile-lock.js';
import { detectProfileBackend, getProfileDir } from '../src/stealth.js';
import { buildLaunchOptions } from '../src/launch-options.js';
import { parseCommand } from '../src/protocol.js';
import { BrowserManager } from '../src/browser.js';

const dirs: string[] = [];

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'cloak-agent-backend-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  delete process.env.CLOAK_AGENT_ALIASMODE_PATH;
  delete process.env.CLOAK_AGENT_INSTALL_DIR;
  delete process.env.CLOAK_AGENT_BACKEND;
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('backend selection', () => {
  it('prefers AliasMode, then Apostate, then CloakBrowser', () => {
    expect(selectBackend(undefined, 'darwin', 'arm64')).toBe('aliasmode');
    expect(selectBackend(undefined, 'linux', 'x64')).toBe('aliasmode');
    expect(selectBackend(undefined, 'linux', 'arm64')).toBe('apostate');
    expect(selectBackend(undefined, 'freebsd', 'x64')).toBe('cloakbrowser');
  });

  it('falls back when AliasMode is not installed', () => {
    expect(selectAvailableBackend(undefined, 'darwin', 'arm64', () => false)).toBe('apostate');
    expect(selectAvailableBackend(undefined, 'freebsd', 'x64', () => false)).toBe('cloakbrowser');
    expect(selectAvailableBackend('apostate', 'darwin', 'arm64', () => false)).toBe('apostate');
    expect(selectAvailableBackend('aliasmode', 'darwin', 'arm64', () => false)).toBe('aliasmode');
  });

  it('honors an explicit backend and auto uses the same preference', () => {
    for (const backend of ['aliasmode', 'apostate', 'cloakbrowser'] as const) {
      expect(selectBackend(backend, 'darwin', 'arm64')).toBe(backend);
      expect(selectBackend('auto', 'darwin', 'arm64')).toBe('aliasmode');
    }
    expect(selectBackend('auto', 'linux', 'arm64')).toBe('apostate');
    expect(selectBackend('auto', 'freebsd', 'x64')).toBe('cloakbrowser');
  });

  it('knows which upstream publishes a build per platform', () => {
    expect(aliasmodeSupported('darwin', 'arm64')).toBe(true);
    expect(aliasmodeSupported('linux', 'arm64')).toBe(false);
    expect(apostateSupported('linux', 'arm64')).toBe(true);
    expect(apostateSupported('win32', 'arm64')).toBe(false);
  });

  it('parses and rejects backend names', () => {
    expect(parseBackend(undefined)).toBeUndefined();
    expect(parseBackend('AUTO')).toBe('auto');
    expect(parseBackend('apostate')).toBe('apostate');
    expect(() => parseBackend('chrome')).toThrow(/Unknown browser backend/);
  });
});

describe('backend option compatibility', () => {
  it('leaves CloakBrowser callers untouched', () => {
    expect(() => assertBackendOptions('cloakbrowser', {
      licenseKey: 'key', humanize: true, webmcp: true, geoip: true,
      extensionPaths: ['/tmp/ext'], browserVersion: '158.0.8127.36.1',
      proxy: { server: 'http://proxy:8080', bypass: '.internal' },
    })).not.toThrow();
  });

  it.skipIf(!aliasmodeSupported())('reports unsupported AliasMode options before launch', () => {
    expect(() => assertBackendOptions('aliasmode', {
      licenseKey: 'key', humanize: true, geoip: true,
    })).toThrow(/does not support: .*--license-key/);
  });

  it('reports unsupported Apostate options before launch', () => {
    expect(() => assertBackendOptions('apostate', {
      extensionPaths: ['/tmp/ext'], viewport: { width: 800, height: 600 },
      contextOptions: { locale: 'en-GB' },
    })).toThrow(/--extensionPaths.*--viewport.*--context-options|--extensionPaths/);
  });

  it('rejects Apostate proxy bypass and context emulation', () => {
    expect(() => assertBackendOptions('apostate', { proxy: { server: 'http://p:1', bypass: '.local' } }))
      .toThrow(/--proxy-bypass/);
    expect(() => assertBackendOptions('apostate', { proxy: { server: 'http://p:1', bypass: '<-loopback>' } }))
      .not.toThrow();
    expect(() => assertBackendOptions('apostate', { contextOptions: { ignoreHTTPSErrors: true } }))
      .toThrow(/--context-options/);
  });

  it('accepts options both alternate engines map', () => {
    for (const backend of ['aliasmode', 'apostate'] as Backend[]) {
      expect(() => assertBackendOptions(backend, {
        fingerprintSeed: 42, platform: 'windows', locale: 'de-DE', timezone: 'Europe/Berlin',
        headless: true, profile: 'shop', proxy: { server: 'http://127.0.0.1:1' },
        storageState: '/tmp/state.json', initScripts: ['/tmp/init.js'], args: ['--disable-gpu'],
      })).not.toThrow();
    }
  });
});

describe('AliasMode executable resolution', () => {
  it.skipIf(!aliasmodeSupported())('names the release artifacts and integrity check when nothing is installed', async () => {
    const install = await tempDir();
    process.env.CLOAK_AGENT_INSTALL_DIR = install;
    expect(() => resolveAliasMode()).toThrow(/releases.*SHA256SUMS/);
  });

  it.skipIf(!aliasmodeSupported() || process.platform === 'win32')('accepts an explicit build and reports its version', async () => {
    const dir = await tempDir();
    const binary = join(dir, 'aliasmode-chromium');
    await writeFile(binary, '#!/bin/sh\necho "Chromium 159.0.8154.34"\n');
    await chmod(binary, 0o755);
    const identity = resolveAliasMode(binary);
    expect(identity.engine).toBe('aliasmode');
    expect(identity.version).toBe('159.0.8154.34');
  });

  it.skipIf(!aliasmodeSupported())('finds an extracted build under the default backend directory', async () => {
    const install = await tempDir();
    const binary = join(install, 'backends', 'aliasmode', '159.0.8154.34', 'aliasmode-chromium-159.0.8154.34-macos-arm64', 'chromium');
    await mkdir(join(binary, '..'), { recursive: true });
    await writeFile(binary, '#!/bin/sh\necho "Chromium 159.0.8154.34"\n');
    await chmod(binary, 0o755);
    process.env.CLOAK_AGENT_INSTALL_DIR = install;
    expect(resolveAliasMode().executable.endsWith(join('159.0.8154.34', 'aliasmode-chromium-159.0.8154.34-macos-arm64', 'chromium'))).toBe(true);
  });

  it.skipIf(!aliasmodeSupported())('reads a verified install receipt', async () => {
    const install = await tempDir();
    const backendDir = join(install, 'backends', 'aliasmode');
    const binary = join(backendDir, 'chromium');
    await mkdir(backendDir, { recursive: true });
    await writeFile(binary, '#!/bin/sh\necho "Chromium 159.0.8154.34"\n');
    await chmod(binary, 0o755);
    await writeFile(join(backendDir, 'current.json'), JSON.stringify({ executable: binary }));
    process.env.CLOAK_AGENT_INSTALL_DIR = install;
    expect(resolveAliasMode().executable.endsWith(join('backends', 'aliasmode', 'chromium'))).toBe(true);
  });

  it.skipIf(!aliasmodeSupported() || process.platform === 'win32')('falls back to scanning when current.json is stale, sorts versions naturally, and ignores directories', async () => {
    const install = await tempDir();
    const backendDir = join(install, 'backends', 'aliasmode');
    const older = join(backendDir, '159.0.8154.9', 'chromium');
    const newer = join(backendDir, '159.0.8154.34', 'chromium');
    const fakeDir = join(backendDir, '999.0.0.0', 'chromium');
    await mkdir(join(older, '..'), { recursive: true });
    await mkdir(join(newer, '..'), { recursive: true });
    await mkdir(fakeDir, { recursive: true });
    await writeFile(older, '#!/bin/sh\necho "Chromium 159.0.8154.9"\n');
    await writeFile(newer, '#!/bin/sh\necho "Chromium 159.0.8154.34"\n');
    await chmod(older, 0o755);
    await chmod(newer, 0o755);
    await writeFile(join(backendDir, 'current.json'), JSON.stringify({ executable: join(backendDir, 'missing'), version: '1.0.0.0' }));
    process.env.CLOAK_AGENT_INSTALL_DIR = install;
    const identity = resolveAliasMode();
    expect(identity.executable.endsWith(join('159.0.8154.34', 'chromium'))).toBe(true);
    expect(identity.version).toBe('159.0.8154.34');
  });

  it.skipIf(!aliasmodeSupported() || process.platform === 'win32')('does not inherit receipt version for an explicit override', async () => {
    const install = await tempDir();
    const backendDir = join(install, 'backends', 'aliasmode');
    const custom = join(install, 'custom-chromium');
    await mkdir(backendDir, { recursive: true });
    await writeFile(join(backendDir, 'current.json'), JSON.stringify({ executable: join(backendDir, 'missing'), version: '150.0.0.0' }));
    await writeFile(custom, '#!/bin/sh\nexit 1\n');
    await chmod(custom, 0o755);
    process.env.CLOAK_AGENT_INSTALL_DIR = install;
    const identity = resolveAliasMode(custom);
    expect(identity.version).toBeUndefined();
  });
});

describe('launch command plumbing', () => {
  async function launchOptions(payload: Record<string, unknown>) {
    const parsed = parseCommand(JSON.stringify({ id: 'test', action: 'launch', ...payload }));
    if (!parsed.ok) throw new Error(parsed.error);
    return buildLaunchOptions(parsed.command);
  }

  it('passes an explicit backend through to the daemon', async () => {
    expect((await launchOptions({ backend: 'apostate' })).backend).toBe('apostate');
  });

  it('uses CLOAK_AGENT_BACKEND when the command omits one', async () => {
    process.env.CLOAK_AGENT_BACKEND = 'auto';
    expect((await launchOptions({})).backend).toBe('auto');
    process.env.CLOAK_AGENT_BACKEND = 'not-a-backend';
    await expect(launchOptions({})).rejects.toThrow(/Unknown browser backend/);
    delete process.env.CLOAK_AGENT_BACKEND;
  });

  it('leaves existing CloakBrowser launches on their default engine', async () => {
    const options = await launchOptions({ headless: false, profile: 'shop', humanize: true });
    expect(options.backend).toBeUndefined();
    expect(options.headless).toBe(false);
    expect(options.profile).toBe('shop');
    expect(options.humanize).toBe(true);
  });
});

describe('profile storage', () => {
  it('separates engine data while keeping CloakBrowser paths stable', () => {
    expect(getProfileDir('shop', 'cloakbrowser')).toMatch(/\.cloak-agent[/\\]profiles[/\\]shop$/);
    expect(getProfileDir('shop', 'aliasmode')).toMatch(/profiles[/\\]aliasmode[/\\]shop$/);
    expect(getProfileDir('shop', 'apostate')).toMatch(/profiles[/\\]apostate[/\\]shop$/);
  });

  it('keeps two writers out of one profile and lets distinct profiles run', async () => {
    const first = await tempDir();
    const second = await tempDir();
    const lock = await acquireProfileLock(first, { backend: 'aliasmode', session: 'one' });
    await expect(acquireProfileLock(first, { backend: 'aliasmode', session: 'two' }))
      .rejects.toThrow(/in use by process \d+/);
    const other = await acquireProfileLock(second, { backend: 'aliasmode', session: 'two' });
    await other.release();
    await lock.release();
    const again = await acquireProfileLock(first, { backend: 'aliasmode', session: 'three' });
    await again.release();
  });

  it('reclaims a lock whose owner is gone', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, '.cloak-agent.lock'), JSON.stringify({ pid: 2147483647, backend: 'apostate' }));
    const lock = await acquireProfileLock(dir, { backend: 'apostate' });
    const record = JSON.parse(await readFile(lock.path, 'utf8')) as { pid: number };
    expect(record.pid).toBe(process.pid);
    await lock.release();
  });

  it.skipIf(!aliasmodeSupported())('does not leave an empty profile directory after a failed launch', async () => {
    const install = await tempDir();
    process.env.CLOAK_AGENT_INSTALL_DIR = install;
    const manager = new BrowserManager();
    await expect(manager.launch({ backend: 'aliasmode', profile: 'missing-build' }))
      .rejects.toThrow(/not installed/);
    expect(detectProfileBackend('missing-build')).toBeUndefined();
  });
});
