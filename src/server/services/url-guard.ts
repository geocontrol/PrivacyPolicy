import { lookup as dnsLookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

/**
 * SSRF guard for outbound fetches.
 *
 * - Only http: and https: URLs are allowed.
 * - Hostnames are resolved and every resolved address is checked, at connect
 *   time (via axios's `lookup` option), so redirects and DNS rebinding are covered.
 * - IP-literal hosts are checked directly (Node skips `lookup` for them),
 *   both up front and on every redirect hop.
 *
 * Blocked: loopback, private (RFC 1918 / ULA), link-local, CGNAT, unspecified,
 * multicast, reserved and benchmarking ranges.
 */

const blocked = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4')
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6')
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsafeUrlError'
  }
}

export function isBlockedAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '')
  const family = isIP(ip)
  if (family === 4) return blocked.check(ip, 'ipv4')
  if (family === 6) {
    // IPv4-mapped / compatible IPv6 (::ffff:a.b.c.d or ::ffff:7f00:1)
    const mapped = ip.toLowerCase().match(/^::(?:ffff:)?(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/)
    if (mapped) {
      const v4 = mapped[1] ?? [
        parseInt(mapped[2], 16) >> 8, parseInt(mapped[2], 16) & 255,
        parseInt(mapped[3], 16) >> 8, parseInt(mapped[3], 16) & 255,
      ].join('.')
      return blocked.check(v4, 'ipv4')
    }
    return blocked.check(ip, 'ipv6')
  }
  return true // not an IP at all: refuse
}

/** Synchronous checks: scheme and IP-literal host. Throws UnsafeUrlError. */
export function assertSafeUrl(url: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new UnsafeUrlError(`Invalid URL: ${url}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeUrlError(`Refusing non-http(s) URL: ${url}`)
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host) && isBlockedAddress(host)) {
    throw new UnsafeUrlError(`Refusing private or local address: ${host}`)
  }
  if (host === 'localhost' || host.endsWith('.localhost')) {
    throw new UnsafeUrlError(`Refusing local hostname: ${host}`)
  }
}

/** DNS lookup for axios that refuses hostnames resolving to blocked addresses. */
export async function safeLookup(
  hostname: string,
  options: object,
): Promise<Array<{ address: string; family: 4 | 6 }>> {
  const addresses = await dnsLookup(hostname, { ...(options as object), all: true })
  if (addresses.length === 0) throw new UnsafeUrlError(`No addresses for ${hostname}`)
  for (const { address } of addresses) {
    if (isBlockedAddress(address)) {
      throw new UnsafeUrlError(`Refusing ${hostname}: resolves to private or local address ${address}`)
    }
  }
  return addresses.map(({ address, family }) => ({ address, family: family as 4 | 6 }))
}

/** Spread into every outbound axios request config. */
export const safeRequestOptions = {
  lookup: safeLookup,
  beforeRedirect: (options: { href?: string; protocol?: string; hostname?: string; host?: string }) => {
    const href = options.href ?? `${options.protocol}//${options.hostname ?? options.host}/`
    assertSafeUrl(href)
  },
}
