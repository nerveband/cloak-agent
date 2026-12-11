import { describe, expect, it } from 'vitest';
import { browserPrivacyArgs, headlessUserAgent, sanitizeBrowserIdentity, sanitizeIdentityHeaders } from '../src/browser-privacy.js';

describe('browser privacy defaults', () => {
  it('enforces proxy-safe WebRTC and QUIC flags, replacing conflicting settings', () => {
    expect(browserPrivacyArgs(['--force-webrtc-ip-handling-policy=default', '--enforce-webrtc-ip-permission-check=0', '--lang=fr'], true)).toEqual([
      '--lang=fr', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--enforce-webrtc-ip-permission-check', '--disable-quic',
    ]);
    expect(browserPrivacyArgs([], false)).toEqual([]);
    expect(() => browserPrivacyArgs(['--no-proxy-server'], true)).toThrow(/Configure browser proxies/);
  });

  it('constructs a headless identity with the vendor major and removes markers from agent overrides', () => {
    const defaultUA = headlessUserAgent('158.0.8127.36.1', 'macos');
    expect(defaultUA).toContain('Chrome/158.0.0.0');
    expect(defaultUA).not.toMatch(/headlesschrome/i);
    expect(sanitizeBrowserIdentity('Mozilla HeadlessChrome/158.0.0.0')).toBe('Mozilla Chrome/158.0.0.0');
    expect(sanitizeIdentityHeaders({
      'User-Agent': 'HeadlessChrome/158', 'sEc-Ch-Ua': '"HeadlessChrome";v="158"',
      'Sec-CH-UA-Full-Version-List': '"HeadlessChrome";v="158.0.0.0"', 'X-Fixture': 'HeadlessChrome',
    })).toEqual({
      'User-Agent': 'Chrome/158', 'sEc-Ch-Ua': '"Chrome";v="158"',
      'Sec-CH-UA-Full-Version-List': '"Chrome";v="158.0.0.0"', 'X-Fixture': 'HeadlessChrome',
    });
  });
});
