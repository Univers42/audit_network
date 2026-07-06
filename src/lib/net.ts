/**
 * net.ts — pure IPv4 subnet math, the NetPractice way.
 *
 * Every function works on plain 32-bit unsigned integers, exactly like a
 * real IP stack: an address is just a number, and every subnet question is
 * a single AND / OR / NOT on that number.
 *
 * JS gotcha explained once: bitwise operators (& | ~ <<) return SIGNED
 * 32-bit values, so `192.168.1.1 & mask` can come out negative. Appending
 * `>>> 0` (unsigned shift by zero) forces the result back into 0..2^32-1.
 */

// ---------------------------------------------------------------- parsing

/**
 * "192.168.1.10" -> 3232235786, or null if the text is not a valid
 * dotted-quad (four numbers, each 0–255).
 */
export function parseIp(text: string): number | null {
  const m = text.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  let value = 0;
  for (let i = 1; i <= 4; i++) {
    const octet = Number(m[i]);
    if (octet > 255) return null;
    value = ((value << 8) | octet) >>> 0; // shift previous octets left, append this one
  }
  return value;
}

/**
 * Parse a mask written either as CIDR ("/24", "24") or dotted decimal
 * ("255.255.255.0") into a 32-bit number — WITHOUT checking contiguity.
 * The auditor validates contiguity separately so it can show you exactly
 * which mask is broken and why (better teaching than a silent null).
 */
export function parseMaskAny(text: string): number | null {
  const t = text.trim();
  const cidr = t.match(/^\/?(\d{1,2})$/);
  if (cidr) {
    const prefix = Number(cidr[1]);
    return prefix > 32 ? null : maskFromPrefix(prefix);
  }
  return parseIp(t); // dotted form reuses the IP parser — a mask is just 32 bits too
}

/** Strict variant: parse AND require a contiguous (valid) mask. */
export function parseMask(text: string): number | null {
  const mask = parseMaskAny(text);
  return mask !== null && isValidMask(mask) ? mask : null;
}

/** /24 -> 255.255.255.0 as a number. `x << 32` is a no-op in JS, so /0 is special-cased. */
export function maskFromPrefix(prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

/** 255.255.255.0 -> 24. Counts set bits (only meaningful for a valid mask). */
export function prefixFromMask(mask: number): number {
  let count = 0;
  let m = mask >>> 0;
  while (m) {
    count += m & 1;
    m >>>= 1;
  }
  return count;
}

// ------------------------------------------------------------- core rules

/**
 * A valid mask in binary is an unbroken run of 1s followed by an unbroken
 * run of 0s (e.g. 11111111.11111111.11111111.00000000). Trick: invert the
 * mask — a valid mask inverts to 0…01…1, and a number of that shape has the
 * property `n & (n + 1) === 0`. Any "gap" in the mask breaks it.
 */
export function isValidMask(mask: number): boolean {
  const inverted = ~mask >>> 0;
  return ((inverted + 1) & inverted) === 0;
}

/** The network address: host bits forced to 0. THE core NetPractice operation. */
export function networkAddress(ip: number, mask: number): number {
  return (ip & mask) >>> 0;
}

/** The broadcast address: host bits forced to 1. */
export function broadcastAddress(ip: number, mask: number): number {
  return ((ip & mask) | ~mask) >>> 0;
}

/**
 * A machine can only use an address strictly between network and broadcast.
 * Host bits all 0 = the subnet's own name; all 1 = broadcast. Under classic
 * rules /31 and /32 therefore have no usable hosts at all (RFC 3021
 * point-to-point /31s exist in the real world but not in NetPractice).
 */
export function isUsableHost(ip: number, mask: number): boolean {
  if (mask === 0xffffffff) return false; // /32: zero host bits
  return ip !== networkAddress(ip, mask) && ip !== broadcastAddress(ip, mask);
}

/** Two addresses are on the same subnet iff `ip AND mask` matches. */
export function sameSubnet(ipA: number, ipB: number, mask: number): boolean {
  return networkAddress(ipA, mask) === networkAddress(ipB, mask);
}

/**
 * Usable host range of the subnet containing `ip`:
 * network+1 … broadcast−1. Null for /31 and /32 (no room under classic rules).
 */
export function hostRange(
  ip: number,
  mask: number,
): { first: number; last: number; count: number } | null {
  const prefix = prefixFromMask(mask);
  if (prefix >= 31) return null;
  const net = networkAddress(ip, mask);
  const bcast = broadcastAddress(ip, mask);
  return { first: (net + 1) >>> 0, last: (bcast - 1) >>> 0, count: 2 ** (32 - prefix) - 2 };
}

// ------------------------------------------------------------- formatting

/** 3232235786 -> "192.168.1.10" */
export function ipToString(value: number): string {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.');
}

/** 3232235786 -> "11000000.10101000.00000001.00001010" — for the "show the math" views. */
export function toBinary(value: number): string {
  return [24, 16, 8, 0].map((s) => ((value >>> s) & 255).toString(2).padStart(8, '0')).join('.');
}
