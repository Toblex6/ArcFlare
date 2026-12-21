// src/lib/security/ssrfGuard.ts
//
// Server-Side Request Forgery guard for user-supplied upstream URLs (the
// marketplace `targetUrl` and `docsUrl` fields). The pay route proxies the
// buyer's request to `targetUrl` with our server credentials/IP — without
// validation an attacker could point it at http://169.254.169.254 (cloud
// metadata), http://localhost, or an internal 10.x service.
//
// Rules (all of them, not an or):
//   1. protocol MUST be https:
//   2. hostname must not be localhost / *.localhost / *.local / *.internal
//   3. hostname must not be a loopback / private / link-local / metadata /
//      reserved IP literal
//   4. DNS rebinding: resolve the hostname; if ANY resolved address is in a
//      blocked range, reject (even if the first record is a clean public IP)
//
// Applied at listing creation AND at proxy time (defense in depth against a
// DB-poisoned row), plus at publish-time reachability.

import { lookup } from "dns/promises";
import { isIP } from "net";

export type SafeTargetAddress = {
  address: string;
  family: 4 | 6;
};

export type SafeTargetUrlResult =
  | { ok: true; addresses: SafeTargetAddress[] }
  | { ok: false; reason: string };

const BLOCKED_HOSTNAMES = new Set(["localhost"]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out = out * 256 + n;
  }
  return out;
}

function ipv4IntInCidr(ipInt: number, cidr: string): boolean {
  const [base, bitsStr] = cidr.split("/");
  const bits = Number(bitsStr);
  const baseInt = ipv4ToInt(base);
  if (baseInt === null) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function ipv4InCidr(ip: string, cidr: string): boolean {
  const ipInt = ipv4ToInt(ip);
  return ipInt !== null && ipv4IntInCidr(ipInt, cidr);
}

const BLOCKED_IPV4_CIDRS = [
  "0.0.0.0/8", // "this network"
  "10.0.0.0/8", // private
  "100.64.0.0/10", // CGNAT
  "127.0.0.0/8", // loopback
  "169.254.0.0/16", // link-local incl. 169.254.169.254 cloud metadata
  "172.16.0.0/12", // private
  "192.0.0.0/24", // IETF protocol assignments
  "192.0.2.0/24", // TEST-NET-1
  "192.168.0.0/16", // private
  "198.18.0.0/15", // benchmark
  "198.51.100.0/24", // TEST-NET-2
  "203.0.113.0/24", // TEST-NET-3
  "224.0.0.0/4", // multicast
  "240.0.0.0/4", // reserved
];

function isBlockedIpv4(ip: string): boolean {
  return BLOCKED_IPV4_CIDRS.some((cidr) => ipv4InCidr(ip, cidr));
}

function isBlockedIpv4Int(ipInt: number): boolean {
  return BLOCKED_IPV4_CIDRS.some((cidr) => ipv4IntInCidr(ipInt, cidr));
}

function parseIpv6Groups(ip: string): number[] | null {
  let normalized = ip.toLowerCase().replace(/^\[|\]$/g, "");
  const zoneIndex = normalized.indexOf("%");
  if (zoneIndex !== -1) normalized = normalized.slice(0, zoneIndex);
  if (!normalized.includes(":")) return null;

  // Convert a trailing dotted IPv4 form to two hex groups.
  const lastColon = normalized.lastIndexOf(":");
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = ipv4ToInt(tail);
    if (v4 === null) return null;
    normalized =
      normalized.slice(0, lastColon + 1) +
      ((v4 >>> 16) & 0xffff).toString(16) +
      ":" +
      (v4 & 0xffff).toString(16);
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;

  const groups: number[] = [];
  const parseGroups = (parts: string[]): number[] | null => {
    const out: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(parseInt(part, 16));
    }
    return out;
  };
  const leftGroups = parseGroups(left);
  const rightGroups = parseGroups(right);
  if (!leftGroups || !rightGroups) return null;
  groups.push(...leftGroups);
  if (halves.length === 2) {
    const missing = 8 - leftGroups.length - rightGroups.length;
    if (missing < 0) return null;
    for (let i = 0; i < missing; i++) groups.push(0);
  }
  groups.push(...rightGroups);
  return groups.length === 8 ? groups : null;
}

function embeddedIpv4(groups: number[]): number | null {
  if (groups.length !== 8) return null;
  // IPv4-mapped ::ffff:a.b.c.d
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return ((groups[6] & 0xffff) << 16) | (groups[7] & 0xffff);
  }
  // IPv4-compatible ::a.b.c.d (deprecated, still treat as embedded IPv4)
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0
  ) {
    return ((groups[6] & 0xffff) << 16) | (groups[7] & 0xffff);
  }
  // NAT64 well-known prefix 64:ff9b::/96
  if (
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0
  ) {
    return ((groups[6] & 0xffff) << 16) | (groups[7] & 0xffff);
  }
  return null;
}

function isBlockedIpv6(ip: string): boolean {
  const groups = parseIpv6Groups(ip);
  if (!groups) return true; // unparseable IPv6 — fail closed

  const ipv4 = embeddedIpv4(groups);
  if (ipv4 !== null) return ipv4 === 0 || isBlockedIpv4Int(ipv4);

  const allZeroExceptLast = groups.slice(0, 7).every((group) => group === 0);
  if (allZeroExceptLast && (groups[7] === 0 || groups[7] === 1)) return true; // :: / ::1

  const first = groups[0];
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first === 0x2001 && groups[1] === 0x0db8) return true; // documentation range

  // IPv4-translated / other special prefixes that embed IPv4 are covered by
  // embeddedIpv4 above; block remaining local-use NAT64 prefix.
  if (first === 0x0064 && groups[1] === 0xff9b && groups[2] === 0x0001) return true;

  return false;
}

function isBlockedIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isBlockedIpv4(ip);
  if (family === 6) return isBlockedIpv6(ip);
  return true; // unparseable IP — treat as blocked
}

function isBlockedHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(h)) return true;
  if (h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  return false;
}

/**
 * Validates a user-supplied URL for outbound proxying. Resolves the
 * hostname to catch DNS rebinding (an attacker DNS record that alternates
 * between a public IP and 127.0.0.1). Async — call from request handlers.
 */
export async function assertSafeTargetUrl(
  rawUrl: string
): Promise<SafeTargetUrlResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "not a valid absolute URL" };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "only https:// URLs are allowed for upstream targets" };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isBlockedHostname(hostname)) {
    return { ok: false, reason: `hostname ${hostname} is blocked (internal/local target)` };
  }

  if (isIP(hostname)) {
    if (isBlockedIp(hostname)) {
      return { ok: false, reason: `IP literal ${hostname} is in a blocked range` };
    }
    return { ok: true, addresses: [{ address: hostname, family: isIP(hostname) as 4 | 6 }] };
  }

  // DNS rebinding guard: resolve every address; ANY blocked record rejects.
  try {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let addresses: Array<{ address: string; family: number }>;
    try {
      addresses = await Promise.race([
        lookup(hostname, { all: true, verbatim: true }),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("dns timeout")), 5000);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }

    if (addresses.length === 0) {
      return { ok: false, reason: `DNS lookup returned no addresses for ${hostname}` };
    }

    for (const { address } of addresses) {
      if (isBlockedIp(address)) {
        return { ok: false, reason: `hostname ${hostname} resolves to blocked address ${address}` };
      }
    }

    return {
      ok: true,
      addresses: addresses.map(({ address, family }) => ({
        address,
        family: family as 4 | 6,
      })),
    };
  } catch (err: any) {
    return { ok: false, reason: `DNS lookup failed for ${hostname}: ${err?.message ?? "unknown"}` };
  }
}
