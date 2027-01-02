// IP classification for outbound webhook calls. Operator policy can allow a
// private n8n deployment, but loopback, link-local/metadata, multicast and
// reserved ranges can never be enabled from configuration.

export type IpFamily = 4 | 6;
export type IpClass = 'public' | 'private' | 'forbidden';

export interface ParsedIp {
  family: IpFamily;
  value: bigint;
}

export interface CidrRule {
  family: IpFamily;
  network: bigint;
  prefix: number;
}

function ipv4ToBigInt(ip: string): bigint | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function ipv6ToBigInt(input: string): bigint | null {
  if (input.includes('%')) return null;
  let ip = input.toLowerCase();
  // Convert an embedded dotted-quad tail to two hexadecimal groups.
  const lastColon = ip.lastIndexOf(':');
  if (ip.includes('.')) {
    if (lastColon === -1) return null;
    const tail = ip.slice(lastColon + 1);
    const v4 = ipv4ToBigInt(tail);
    if (v4 === null) return null;
    const hi = Number((v4 >> 16n) & 0xffffn).toString(16);
    const lo = Number(v4 & 0xffffn).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const doubleColon = ip.indexOf('::');
  if (doubleColon !== ip.lastIndexOf('::')) return null;
  let head: string[];
  let tail: string[] = [];
  if (doubleColon !== -1) {
    const left = ip.slice(0, doubleColon);
    const right = ip.slice(doubleColon + 2);
    head = left === '' ? [] : left.split(':');
    tail = right === '' ? [] : right.split(':');
    if (head.length + tail.length >= 8) return null;
  } else {
    head = ip.split(':');
    if (head.length !== 8) return null;
  }
  const groups = [
    ...head,
    ...Array.from({ length: 8 - head.length - tail.length }, () => '0'),
    ...tail,
  ];
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

export function parseIp(ip: string): ParsedIp | null {
  if (ip.includes(':')) {
    const value = ipv6ToBigInt(ip);
    return value === null ? null : { family: 6, value };
  }
  const value = ipv4ToBigInt(ip);
  return value === null ? null : { family: 4, value };
}

function inCidr(value: bigint, family: IpFamily, network: bigint, prefix: number): boolean {
  const bits = family === 4 ? 32 : 128;
  if (prefix < 0 || prefix > bits) return false;
  if (prefix === 0) return true;
  const shift = BigInt(bits - prefix);
  return value >> shift === network >> shift;
}

export function parseCidr(input: string): CidrRule | null {
  const trimmed = input.trim();
  const slash = trimmed.indexOf('/');
  if (slash === -1) return null;
  const ipPart = trimmed.slice(0, slash);
  const prefixPart = trimmed.slice(slash + 1);
  if (!/^\d{1,3}$/.test(prefixPart)) return null;
  const parsed = parseIp(ipPart);
  if (!parsed) return null;
  const max = parsed.family === 4 ? 32 : 128;
  const prefix = Number(prefixPart);
  if (prefix < 0 || prefix > max) return null;
  const hostBits = BigInt(max - prefix);
  const network = hostBits === 0n ? parsed.value : (parsed.value >> hostBits) << hostBits;
  return { family: parsed.family, network, prefix };
}

const V4_FORBIDDEN: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

const V4_PRIVATE: Array<[string, number]> = [
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
];

const V6_FORBIDDEN: Array<[string, number]> = [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fec0::', 10],
  ['fe80::', 10],
  ['ff00::', 8],
];

const V6_PRIVATE: Array<[string, number]> = [['fc00::', 7]];

function matchesAny(
  value: bigint,
  family: IpFamily,
  ranges: ReadonlyArray<[string, number]>,
): boolean {
  for (const [network, prefix] of ranges) {
    const parsed = parseIp(network);
    if (parsed && parsed.family === family && inCidr(value, family, parsed.value, prefix)) {
      return true;
    }
  }
  return false;
}

/** Classify an address without considering operator allowlist policy. */
export function classifyIp(input: string): IpClass | null {
  const parsed = parseIp(input);
  if (!parsed) return null;

  // IPv4-mapped IPv6 (::ffff:a.b.c.d) must be judged as IPv4.
  if (parsed.family === 6 && parsed.value >> 32n === 0xffffn) {
    const v4 = parsed.value & 0xffffffffn;
    const octets = [24n, 16n, 8n, 0n].map((shift) => Number((v4 >> shift) & 0xffn));
    return classifyIp(octets.join('.'));
  }

  if (parsed.family === 4) {
    if (matchesAny(parsed.value, 4, V4_FORBIDDEN)) return 'forbidden';
    if (matchesAny(parsed.value, 4, V4_PRIVATE)) return 'private';
    return 'public';
  }
  if (matchesAny(parsed.value, 6, V6_FORBIDDEN)) return 'forbidden';
  if (matchesAny(parsed.value, 6, V6_PRIVATE)) return 'private';
  return 'public';
}

export function ipInCidrs(ip: string, cidrs: readonly CidrRule[]): boolean {
  const parsed = parseIp(ip);
  if (!parsed) return false;
  return cidrs.some(
    (rule) =>
      rule.family === parsed.family &&
      inCidr(parsed.value, parsed.family, rule.network, rule.prefix),
  );
}
