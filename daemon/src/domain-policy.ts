export function normalizeDomains(domains: string[]): string[] {
  const normalized = [...new Set(domains.flatMap(value => value.split(',')).map(value => value.trim().toLowerCase()).filter(Boolean))];
  if (!normalized.length) throw new Error('Allowed domains must list at least one domain.');
  return normalized;
}

export function allowsHost(domains: string[], name: string): boolean {
  const hostname = name.toLowerCase();
  return domains.some(pattern => {
    if (!pattern.startsWith('*.')) return hostname === pattern;
    const suffix = pattern.slice(2);
    return hostname === suffix || hostname.endsWith(`.${suffix}`);
  });
}

export function assertDomain(domains: string[] | undefined, value: string, base?: string): void {
  if (!domains || value === 'about:blank') return;
  const url = new URL(value, base);
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
    throw new Error('Allowed domains requires an HTTP or HTTPS destination.');
  }
  if (!allowsHost(domains, url.hostname)) throw new Error(`Domain '${url.hostname}' is not in the allowed domains list`);
}
