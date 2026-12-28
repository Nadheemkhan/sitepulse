import dns from 'node:dns/promises';
import net from 'node:net';

export function normalizeTargetUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('URL is required');
  }
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    throw new Error(`Invalid URL: "${raw}"`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported protocol "${parsed.protocol}". Only http and https URLs are supported.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs containing embedded credentials are not allowed.');
  }
  return parsed.toString();
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');

  // Handle IPv4-mapped IPv6 addresses (both dotted ::ffff:127.0.0.1 and WHATWG URL hex ::ffff:7f00:1)
  if (cleaned.startsWith('::ffff:')) {
    const tail = cleaned.slice('::ffff:'.length);
    if (net.isIPv4(tail)) {
      return isPrivateOrReservedIp(tail);
    }
    const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIp(dotted);
    }
    return true;
  }

  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    return (
      a === 0 || // 0.0.0.0/8 ("this host")
      a === 10 || // 10.0.0.0/8 (RFC1918)
      (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (CGNAT)
      a === 127 || // 127.0.0.0/8 (loopback)
      (a === 169 && b === 254) || // 169.254.0.0/16 (link-local & cloud metadata)
      (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 (RFC1918)
      (a === 192 && b === 168) || // 192.168.0.0/16 (RFC1918)
      (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 (benchmark)
      a >= 224 // multicast & reserved
    );
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1' || cleaned === '0:0:0:0:0:0:0:1') return true;
    if (/^(fc|fd)/i.test(cleaned)) return true; // fc00::/7 (Unique Local Address)
    if (/^fe[89ab]/i.test(cleaned)) return true; // fe80::/10 (Link-local)
    if (/^ff/i.test(cleaned)) return true; // multicast
    return false;
  }

  return false;
}

export function isLocalOrPrivateUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname === 'metadata.google.internal' ||
      hostname === 'metadata.internal'
    ) {
      return true;
    }
    if (net.isIP(hostname)) {
      return isPrivateOrReservedIp(hostname);
    }
    return false;
  } catch {
    return false;
  }
}

export function parseAllowedHosts(raw?: string): string[] {
  return (raw ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

function hostnameMatchesAllowlist(hostname: string, allowlist: string[]): boolean {
  const target = hostname.toLowerCase();
  return allowlist.some((entry) => {
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(1); // ".example.com"
      return target.endsWith(suffix) && target.length > suffix.length;
    }
    return target === entry;
  });
}

export async function assertSafeTargetUrl(
  url: string,
  options: { allowPrivate?: boolean; allowedHosts?: string[] } = {}
): Promise<void> {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported protocol "${parsed.protocol}". Only http and https URLs are supported.`);
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const allowlist = options.allowedHosts ?? [];

  if (allowlist.length > 0 && !hostnameMatchesAllowlist(hostname, allowlist)) {
    throw new Error(`Host "${hostname}" is not in the configured ALLOWED_HOSTS allowlist.`);
  }

  if (options.allowPrivate) {
    return;
  }

  if (isLocalOrPrivateUrl(url)) {
    throw new Error(
      `Scanning private, loopback, or metadata host "${hostname}" is blocked for security. Set ALLOW_PRIVATE_URLS=true only in trusted local environments.`
    );
  }

  // If the hostname is not already an IP literal, resolve DNS to block domains pointing to private IPs
  if (!net.isIP(hostname)) {
    try {
      const records = await dns.lookup(hostname, { all: true, verbatim: true });
      for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
          throw new Error(
            `Host "${hostname}" resolves to a private or reserved IP address (${rec.address}) and was blocked for security.`
          );
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('blocked for security')) {
        throw err;
      }
      throw new Error(`Unable to resolve host "${hostname}". Please verify the URL is publicly reachable.`);
    }
  }
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return 'Unknown';
  }
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export function truncateText(text: string, maxLen = 160): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

export function slugifyUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const base = `${parsed.hostname}${parsed.pathname}`.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return (base || 'site').slice(0, 48).toLowerCase();
  } catch {
    return 'site';
  }
}
