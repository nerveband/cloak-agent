import { afterEach, describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildStealthArgs,
  detectProfileBackend,
  ensureProfileDir,
  getDefaultFingerprintPlatform,
  getProfileDir,
  listProfiles,
  listProfilesByBackend,
  getDefaultStealthConfig,
} from '../src/stealth.js';

const tempDirs: string[] = [];

afterEach(() => {
  delete process.env.CLOAK_AGENT_INSTALL_DIR;
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('buildStealthArgs', () => {
  it('adds the native platform without duplicating other CloakBrowser defaults', () => {
    const args = buildStealthArgs({});
    expect(args).toEqual([`--fingerprint-platform=${getDefaultFingerprintPlatform()}`]);
  });

  it('uses provided fingerprint seed', () => {
    const args = buildStealthArgs({ fingerprintSeed: 42 });
    expect(args).toContain('--fingerprint=42');
  });

  it('sets macos platform with Apple GPU', () => {
    const args = buildStealthArgs({ platform: 'macos' });
    expect(args).toContain('--fingerprint-platform=macos');
  });

  it('sets windows platform only when explicitly requested', () => {
    const args = buildStealthArgs({ platform: 'windows' });
    expect(args).toContain('--fingerprint-platform=windows');
  });

  it('preserves a raw platform override when the structured option is absent', () => {
    const args = buildStealthArgs({ args: ['--fingerprint-platform=windows'] });
    expect(args).toEqual(['--fingerprint-platform=windows']);
  });

  it('allows custom GPU', () => {
    const args = buildStealthArgs({ gpuVendor: 'AMD', gpuRenderer: 'RX 7900' });
    expect(args).toContain('--fingerprint-gpu-vendor=AMD');
    expect(args).toContain('--fingerprint-gpu-renderer=RX 7900');
  });

  it('deduplicates user args', () => {
    const args = buildStealthArgs({ args: ['--no-sandbox', '--custom=true'] });
    expect(args.filter(a => a === '--no-sandbox')).toHaveLength(1);
    expect(args).toContain('--custom=true');
  });

  it('leaves timezone and locale to upstream CloakBrowser options', () => {
    const args = buildStealthArgs({ args: ['--fingerprint-timezone=America/New_York'] });
    expect(args).toContain('--fingerprint-timezone=America/New_York');
  });
});

describe('getDefaultStealthConfig', () => {
  it('returns viewport and platform', () => {
    const config = getDefaultStealthConfig();
    expect(config.viewport.width).toBe(1920);
    expect(config.viewport.height).toBe(947);
    expect(config).toHaveProperty('platform');
  });

  it('maps native host platforms to fingerprint platforms', () => {
    expect(getDefaultFingerprintPlatform('darwin')).toBe('macos');
    expect(getDefaultFingerprintPlatform('linux')).toBe('linux');
    expect(getDefaultFingerprintPlatform('win32')).toBe('windows');
  });
});

describe('profiles', () => {
  it('getProfileDir returns path with .cloak-agent/profiles', () => {
    const dir = getProfileDir('test');
    expect(dir).toContain('.cloak-agent');
    expect(dir).toContain('profiles');
    expect(dir).toContain('test');
  });

  it('listProfiles returns array', () => {
    const profiles = listProfiles();
    expect(Array.isArray(profiles)).toBe(true);
  });

  it('respects CLOAK_AGENT_INSTALL_DIR, lists all backends, and validates names', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cloak-stealth-prof-'));
    tempDirs.push(dir);
    process.env.CLOAK_AGENT_INSTALL_DIR = dir;

    ensureProfileDir('legacy-cb', 'cloakbrowser');
    ensureProfileDir('shop-am', 'aliasmode');
    ensureProfileDir('acct-ap', 'apostate');

    expect(listProfilesByBackend()).toEqual({
      cloakbrowser: ['legacy-cb'],
      aliasmode: ['shop-am'],
      apostate: ['acct-ap'],
    });
    expect(listProfiles()).toEqual(['acct-ap', 'legacy-cb', 'shop-am']);
    expect(detectProfileBackend('shop-am')).toBe('aliasmode');
    // Backend container directory name must not be misdetected as a CloakBrowser profile.
    expect(detectProfileBackend('aliasmode')).toBeUndefined();
    expect(() => getProfileDir('../escape', 'aliasmode')).toThrow(/Invalid profile name/);
    expect(() => getProfileDir('aliasmode', 'cloakbrowser')).toThrow(/reserved/);
  });
});
