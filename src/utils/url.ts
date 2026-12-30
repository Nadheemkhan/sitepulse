import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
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

export function safeHref(raw: unknown): string {
  const str = String(raw ?? '').trim();
  if (!str) return '#';
  if (str.startsWith('#')) return str;
  try {
    const parsed = new URL(str);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return '#';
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

  // Handle NAT64 well-known prefix 64:ff9b::/96 (can embed IPv4)
  if (cleaned.startsWith('64:ff9b:')) {
    return true;
  }

  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b, c] = parts;
    return (
      a === 0 || // 0.0.0.0/8 ("this host")
      a === 10 || // 10.0.0.0/8 (RFC1918)
      (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (CGNAT)
      a === 127 || // 127.0.0.0/8 (loopback)
      (a === 169 && b === 254) || // 169.254.0.0/16 (link-local & cloud metadata)
      (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 (RFC1918)
      (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24 (IETF protocol assignments)
      (a === 192 && b === 168) || // 192.168.0.0/16 (RFC1918)
      (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 (benchmark)
      a >= 224 // multicast & reserved (incl. 255.255.255.255)
    );
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1' || cleaned === '0:0:0:0:0:0:0:1') return true;
    if (/^::\d+\.\d+\.\d+\.\d+$/.test(cleaned)) return true; // deprecated IPv4-compatible IPv6
    if (/^(fc|fd)/i.test(cleaned)) return true; // fc00::/7 (Unique Local Address)
    if (/^fe[89ab]/i.test(cleaned)) return true; // fe80::/10 (Link-local)
    if (/^ff/i.test(cleaned)) return true; // ff00::/8 (multicast)
    if (/^2001:0?db8:/i.test(cleaned)) return true; // documentation
    if (/^100::/i.test(cleaned)) return true; // discard-only
    return false;
  }

  return false;
}

const BLOCKED_INTERNAL_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.lan',
  '.home.arpa',
  '.corp',
  '.intranet',
  '.svc',
  '.cluster.local',
];

const BLOCKED_INTERNAL_HOSTS = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'metadata.internal',
  'instance-data',
  'kubernetes',
  'kubernetes.default',
  'kubernetes.default.svc',
]);

export function isLocalOrPrivateUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!hostname) return true;
    if (BLOCKED_INTERNAL_HOSTS.has(hostname)) return true;
    if (BLOCKED_INTERNAL_SUFFIXES.some((s) => hostname.endsWith(s))) return true;
    if (net.isIP(hostname)) {
      return isPrivateOrReservedIp(hostname);
    }
    // Single-label hostnames (e.g., http://redis/, http://db/) are treated as internal
    if (!hostname.includes('.')) return true;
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
): Promise<string[]> {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported protocol "${parsed.protocol}". Only http and https URLs are supported.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs containing embedded credentials are not allowed.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const allowlist = options.allowedHosts ?? [];

  if (allowlist.length > 0 && !hostnameMatchesAllowlist(hostname, allowlist)) {
    throw new Error(`Host "${hostname}" is not in the configured ALLOWED_HOSTS allowlist.`);
  }

  if (options.allowPrivate) {
    return net.isIP(hostname) ? [hostname] : [];
  }

  if (isLocalOrPrivateUrl(url)) {
    throw new Error(
      `Scanning private, loopback, internal, or metadata host "${hostname}" is blocked for security. Set ALLOW_PRIVATE_URLS=true only in trusted local environments.`
    );
  }

  if (net.isIP(hostname)) {
    return [hostname];
  }

  // Resolve all DNS records and block if any resolves to a private/reserved IP
  try {
    const records = await dnsPromises.lookup(hostname, { all: true, verbatim: true });
    if (records.length === 0) {
      throw new Error(`Unable to resolve host "${hostname}". Please verify the URL is publicly reachable.`);
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error(
          `Host "${hostname}" resolves to a private or reserved IP address (${rec.address}) and was blocked for security.`
        );
      }
    }
    return records.map((r) => r.address);
  } catch (err) {
    if (err instanceof Error && err.message.includes('blocked for security')) {
      throw err;
    }
    throw new Error(`Unable to resolve host "${hostname}". Please verify the URL is publicly reachable.`);
  }
}

export interface SafeFetchOptions {
  method?: 'GET' | 'HEAD';
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBodyBytes?: number;
  allowPrivate?: boolean;
  allowedHosts?: string[];
  signal?: AbortSignal;
  followRedirects?: boolean;
}

export interface SafeFetchResult {
  status: number;
  statusText: string;
  headers: http.IncomingHttpHeaders;
  finalUrl: string;
  initialStatus: number | null;
  redirected: boolean;
  redirectChain: string[];
  body: Buffer;
}

/**
 * DNS-rebinding-safe HTTP(S) client using node:http / node:https with a custom
 * socket-level lookup hook that validates every resolved IP address right before
 * opening the TCP connection, plus manual SSRF-validated redirect handling.
 */
export async function safeFetch(
  targetUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResult> {
  const method = options.method ?? 'GET';
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxRedirects = options.followRedirects === false ? 0 : Math.max(0, Math.min(options.maxRedirects ?? 5, 10));
  const maxBodyBytes = Math.max(0, options.maxBodyBytes ?? 2 * 1024 * 1024);
  const allowPrivate = options.allowPrivate ?? false;
  const allowedHosts = options.allowedHosts;

  let currentUrl = targetUrl;
  let initialStatus: number | null = null;
  let redirected = false;
  const redirectChain: string[] = [];

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (options.signal?.aborted) {
      const abortErr = new Error('Request cancelled');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    await assertSafeTargetUrl(currentUrl, { allowPrivate, allowedHosts });
    const parsed = new URL(currentUrl);
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;

    const customLookup: http.RequestOptions['lookup'] = (hostname, opts, callback) => {
      const cb = callback as unknown as (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;
      dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
        if (err) {
          cb(err, '');
          return;
        }
        if (!allowPrivate) {
          for (const rec of addresses) {
            if (isPrivateOrReservedIp(rec.address)) {
              cb(
                new Error(`Host "${hostname}" resolved to private/reserved IP (${rec.address}) at connect time and was blocked for security.`),
                ''
              );
              return;
            }
          }
        }
        if (addresses.length === 0) {
          cb(new Error(`Unable to resolve host "${hostname}"`), '');
          return;
        }
        if (opts && (opts as dns.LookupAllOptions).all) {
          cb(null, addresses);
        } else {
          cb(null, addresses[0].address, addresses[0].family);
        }
      });
    };

    const single = await new Promise<{ status: number; statusText: string; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        fn();
      };

      const req = transport.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
          port: parsed.port || (isHttps ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method,
          headers: {
            'user-agent': 'Mozilla/5.0 (compatible; SitePulse/1.0)',
            ...(options.headers || {}),
          },
          lookup: customLookup,
          timeout: timeoutMs,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const statusText = res.statusMessage ?? '';
          const headers = res.headers;

          if (method === 'HEAD' || maxBodyBytes === 0 || (status >= 300 && status < 400)) {
            res.resume();
            done(() => resolve({ status, statusText, headers, body: Buffer.alloc(0) }));
            return;
          }

          const chunks: Buffer[] = [];
          let received = 0;
          res.on('data', (chunk: Buffer) => {
            if (received >= maxBodyBytes) return;
            const remaining = maxBodyBytes - received;
            chunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
            received += Math.min(chunk.length, remaining);
            if (received >= maxBodyBytes) {
              res.destroy();
              done(() => resolve({ status, statusText, headers, body: Buffer.concat(chunks) }));
            }
          });
          res.on('end', () => done(() => resolve({ status, statusText, headers, body: Buffer.concat(chunks) })));
          res.on('error', (err) => {
            if (received > 0 && received >= maxBodyBytes) {
              done(() => resolve({ status, statusText, headers, body: Buffer.concat(chunks) }));
            } else {
              done(() => reject(err));
            }
          });
        }
      );

      const onAbort = () => {
        const err = new Error('Request cancelled');
        err.name = 'AbortError';
        req.destroy(err);
      };

      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
      req.on('timeout', () => {
        const err = new Error(`Request timed out after ${timeoutMs}ms`);
        err.name = 'AbortError';
        req.destroy(err);
      });
      req.on('error', (err) => {
        if (options.signal) options.signal.removeEventListener('abort', onAbort);
        done(() => reject(err));
      });
      req.on('close', () => {
        if (options.signal) options.signal.removeEventListener('abort', onAbort);
      });
      req.end();
    });

    if (single.status >= 300 && single.status < 400 && options.followRedirects !== false) {
      if (initialStatus === null) initialStatus = single.status;
      const loc = single.headers.location;
      if (!loc) {
        return { ...single, finalUrl: currentUrl, initialStatus, redirected, redirectChain };
      }
      if (hop >= maxRedirects) {
        return { ...single, finalUrl: currentUrl, initialStatus, redirected: true, redirectChain };
      }
      const nextUrl = new URL(Array.isArray(loc) ? loc[0] : loc, currentUrl).toString();
      await assertSafeTargetUrl(nextUrl, { allowPrivate, allowedHosts });
      redirected = true;
      redirectChain.push(nextUrl);
      currentUrl = nextUrl;
      continue;
    }

    return {
      ...single,
      finalUrl: currentUrl,
      initialStatus,
      redirected,
      redirectChain,
    };
  }

  throw new Error('Exceeded maximum redirect hops');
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
