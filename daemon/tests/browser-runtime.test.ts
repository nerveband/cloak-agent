import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertCloakBrowser, fingerprintSeedArg, parseChromiumVersion, resolveCloakBrowser } from '../src/browser-runtime.js';

describe('CloakBrowser runtime selection', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('does not fall back to stock Chrome when the vendor cache is empty', () => {
    const cache = mkdtempSync(join(tmpdir(), 'cloak-runtime-empty-'));
    try {
      vi.stubEnv('CLOAKBROWSER_CACHE_DIR', cache);
      vi.stubEnv('CLOAK_AGENT_EXECUTABLE_PATH', undefined);
      vi.stubEnv('CLOAKBROWSER_BINARY_PATH', undefined);
      vi.stubEnv('CLOAKBROWSER_VERSION', undefined);
      vi.stubEnv('CLOAKBROWSER_RELEASE_CHANNEL', undefined);
      expect(() => resolveCloakBrowser()).toThrow(/CloakBrowser stable is not installed/);
      expect(() => resolveCloakBrowser(join(cache, 'missing'))).toThrow(/missing or not executable/);
    } finally { rmSync(cache, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform === 'win32')('rejects a Google Chrome executable even when the vendor cache points at it', () => {
    const cache = mkdtempSync(join(tmpdir(), 'cloak-runtime-cache-'));
    const build = '158.0.8127.36.1';
    try {
      vi.stubEnv('CLOAKBROWSER_CACHE_DIR', cache);
      vi.stubEnv('CLOAK_AGENT_EXECUTABLE_PATH', undefined);
      vi.stubEnv('CLOAKBROWSER_BINARY_PATH', undefined);
      vi.stubEnv('CLOAKBROWSER_VERSION', undefined);
      vi.stubEnv('CLOAKBROWSER_RELEASE_CHANNEL', undefined);
      const binary = process.platform === 'darwin' ? 'Chromium.app/Contents/MacOS/Chromium' : 'chrome';
      const executable = join(cache, `chromium-${build}-pro`, binary);
      mkdirSync(dirname(executable), { recursive: true });
      writeFileSync(join(cache, `latest_pro_version_${process.platform}-${process.arch}`), build);
      writeFileSync(executable, '#!/bin/sh\nprintf "Google Chrome 159.0.8154.59\\n"\n', { mode: 0o700 });
      expect(() => resolveCloakBrowser()).toThrow(/Expected a CloakBrowser executable/);
      expect(() => resolveCloakBrowser(executable)).toThrow(/Expected a CloakBrowser executable/);
      writeFileSync(executable, '#!/bin/sh\nprintf "Chromium 158.0.8127.36\\n"\n', { mode: 0o700 });
      expect(resolveCloakBrowser()).toMatchObject({ engine: 'cloakbrowser', version: build, eligible: true });
    } finally { rmSync(cache, { recursive: true, force: true }); }
  });

  it('accepts the vendor stable release, with the fifth version component', () => {
    expect(assertCloakBrowser('/bin/chrome', 'Chromium 158.0.8127.36.1')).toBe('158.0.8127.36.1');
    expect(assertCloakBrowser('/bin/chrome', 'Chromium 158.0.8127.36', '158.0.8127.36.1')).toBe('158.0.8127.36.1');
    expect(() => assertCloakBrowser('/bin/chrome', 'Chromium 158.0.8127.36')).toThrow(/Expected a CloakBrowser/);
    expect(() => assertCloakBrowser('/bin/chrome', 'CloakBrowser 156.0.8078.47.8')).toThrow(/older than the supported vendor release/);
    expect(() => assertCloakBrowser('/bin/chrome', 'Google Chrome 159.0.8154.59')).toThrow(/Stock Google Chrome/);
    expect(parseChromiumVersion('Chromium 158.0.8127.36.1')).toBe('158.0.8127.36.1');
  });
});

describe('profile fingerprint seed', () => {
  it('keeps one seed per profile and replaces a corrupt seed file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cloak-seed-'));
    const first = fingerprintSeedArg(dir);
    expect(fingerprintSeedArg(dir)).toBe(first);
    expect(readFileSync(join(dir, '.cloakbrowser-seed'), 'latin1').trim()).toBe(first.split('=')[1]);
    writeFileSync(join(dir, '.cloakbrowser-seed'), 'garbage');
    expect(fingerprintSeedArg(dir)).toMatch(/^--fingerprint=\d{5}$/);
  });
});
