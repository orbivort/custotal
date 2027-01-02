import { describe, expect, it } from 'vitest';
import { classifyIp, ipInCidrs, parseCidr, parseIp } from '../../../src/lib/ip-policy.ts';

describe('parseIp', () => {
  it('parses IPv4 addresses', () => {
    expect(parseIp('192.168.1.1')).toEqual({
      family: 4,
      value: (192n << 24n) | (168n << 16n) | (1n << 8n) | 1n,
    });
  });

  it('parses expanded IPv6 addresses', () => {
    expect(parseIp('::1')).toEqual({ family: 6, value: 1n });
    expect(parseIp('2001:db8:0:0:0:0:0:1')).toEqual({
      family: 6,
      value: (0x2001n << 112n) | (0xdb8n << 96n) | 1n,
    });
  });

  it('rejects malformed addresses', () => {
    expect(parseIp('999.1.1.1')).toBeNull();
    expect(parseIp('1.2.3')).toBeNull();
    expect(parseIp('not-an-ip')).toBeNull();
    expect(parseIp('1.2.3.4:80')).toBeNull();
    expect(parseIp('fe80::1%eth0')).toBeNull();
    expect(parseIp('1:2:3:4:5:6:7:8:9')).toBeNull();
  });
});

describe('classifyIp', () => {
  it('classes public addresses', () => {
    expect(classifyIp('93.184.216.34')).toBe('public');
    expect(classifyIp('2606:2800:220:1:248:1893:25c8:1946')).toBe('public');
  });

  it('classes private addresses', () => {
    expect(classifyIp('10.0.0.1')).toBe('private');
    expect(classifyIp('172.16.0.1')).toBe('private');
    expect(classifyIp('172.31.255.255')).toBe('private');
    expect(classifyIp('172.32.0.1')).toBe('public');
    expect(classifyIp('192.168.0.1')).toBe('private');
    expect(classifyIp('100.64.0.1')).toBe('private');
    expect(classifyIp('fc00::1')).toBe('private');
  });

  it('always forbids loopback, link-local and metadata ranges', () => {
    expect(classifyIp('127.0.0.1')).toBe('forbidden');
    expect(classifyIp('169.254.169.254')).toBe('forbidden');
    expect(classifyIp('0.0.0.0')).toBe('forbidden');
    expect(classifyIp('224.0.0.1')).toBe('forbidden');
    expect(classifyIp('::1')).toBe('forbidden');
    expect(classifyIp('fe80::1')).toBe('forbidden');
    expect(classifyIp('ff02::1')).toBe('forbidden');
  });

  it('judges IPv4-mapped IPv6 by the embedded IPv4 address', () => {
    expect(classifyIp('::ffff:127.0.0.1')).toBe('forbidden');
    expect(classifyIp('::ffff:10.0.0.5')).toBe('private');
    expect(classifyIp('::ffff:93.184.216.34')).toBe('public');
  });

  it('returns null for unparseable input', () => {
    expect(classifyIp('nope')).toBeNull();
  });
});

describe('parseCidr', () => {
  it('normalizes host bits to the network address', () => {
    expect(parseCidr('10.1.2.3/8')).toEqual({ family: 4, network: 10n << 24n, prefix: 8 });
    expect(parseCidr('2001:db8::1/32')).toEqual({
      family: 6,
      network: 0x20010db8n << 96n,
      prefix: 32,
    });
  });

  it('rejects malformed rules', () => {
    expect(parseCidr('10.0.0.0')).toBeNull();
    expect(parseCidr('10.0.0.0/33')).toBeNull();
    expect(parseCidr('10.0.0.0/-1')).toBeNull();
    expect(parseCidr('nope/8')).toBeNull();
  });
});

describe('ipInCidrs', () => {
  const rules = [parseCidr('10.0.0.0/8'), parseCidr('192.168.1.0/24')].filter(
    (rule): rule is NonNullable<typeof rule> => rule !== null,
  );

  it('matches addresses inside the rules', () => {
    expect(ipInCidrs('10.255.255.255', rules)).toBe(true);
    expect(ipInCidrs('192.168.1.200', rules)).toBe(true);
  });

  it('rejects addresses outside the rules', () => {
    expect(ipInCidrs('11.0.0.1', rules)).toBe(false);
    expect(classifyIp('11.0.0.1')).toBe('public');
    expect(ipInCidrs('192.168.2.1', rules)).toBe(false);
  });

  it('never matches across families', () => {
    expect(ipInCidrs('::ffff:10.0.0.1', rules)).toBe(false);
  });
});
