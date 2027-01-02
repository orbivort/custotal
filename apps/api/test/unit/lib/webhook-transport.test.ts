// Unit tests for the SSRF-resistant webhook transport: target validation, DNS
// resolution with IP-policy checks, and the pinned request options. The raw
// network send (sendWebhook) is exercised by the integration tier — this tier
// never opens sockets.
import { describe, expect, it } from 'vitest';
import {
  pinnedRequestOptions,
  resolveAllowedTarget,
  validateWebhookTarget,
  WebhookTransportError,
  type AddressLookup,
  type WebhookPolicy,
} from '../../../src/lib/webhook-transport.ts';
import { parseCidr } from '../../../src/lib/ip-policy.ts';

const POLICY: WebhookPolicy = {
  allowedOrigins: [
    'https://hooks.example.com',
    'https://10.internal.example.net:8443',
    'https://93.184.216.34',
    'https://[2606:2800:220:1:248:1893:25c8:1946]',
  ],
  allowedCidrs: [parseCidr('10.0.0.0/8')!],
};

function lookup(addresses: Array<{ address: string; family: number }>): AddressLookup {
  return async () => addresses;
}

function expectTransportError(run: () => unknown, code: string, retryable?: boolean): void {
  let caught: unknown;
  try {
    const result = run();
    if (result instanceof Promise) {
      throw new Error('expected a synchronous throw');
    }
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(WebhookTransportError);
  expect((caught as WebhookTransportError).code).toBe(code);
  if (retryable !== undefined) {
    expect((caught as WebhookTransportError).retryable).toBe(retryable);
  }
}

describe('validateWebhookTarget', () => {
  it('accepts an https origin from the allowlist', () => {
    const target = validateWebhookTarget('https://hooks.example.com/hook', POLICY);
    expect(target.hostname).toBe('hooks.example.com');
    expect(target.port).toBe(443);
    expect(target.path).toBe('/hook');
  });

  it('preserves an explicit port and longer paths', () => {
    const target = validateWebhookTarget('https://10.internal.example.net:8443/a/b', POLICY);
    expect(target.port).toBe(8443);
    expect(target.path).toBe('/a/b');
  });

  it('rejects unparsable or padded URLs', () => {
    expectTransportError(() => validateWebhookTarget('not a url', POLICY), 'invalid_target', false);
    expectTransportError(
      () => validateWebhookTarget(' https://hooks.example.com/hook', POLICY),
      'invalid_target',
      false,
    );
    expectTransportError(() => validateWebhookTarget('', POLICY), 'invalid_target', false);
  });

  it('rejects plain http', () => {
    expectTransportError(
      () => validateWebhookTarget('http://hooks.example.com/hook', POLICY),
      'invalid_target',
      false,
    );
  });

  it('rejects embedded credentials, query strings and fragments', () => {
    expectTransportError(
      () => validateWebhookTarget('https://user:pass@hooks.example.com/hook', POLICY),
      'invalid_target',
      false,
    );
    expectTransportError(
      () => validateWebhookTarget('https://hooks.example.com/hook?x=1', POLICY),
      'invalid_target',
      false,
    );
    expectTransportError(
      () => validateWebhookTarget('https://hooks.example.com/hook#frag', POLICY),
      'invalid_target',
      false,
    );
  });

  it('rejects origins outside the operator allowlist', () => {
    expectTransportError(
      () => validateWebhookTarget('https://evil.example.com/hook', POLICY),
      'origin_not_allowed',
      false,
    );
    // Same host, wrong port — origin comparison is exact.
    expectTransportError(
      () => validateWebhookTarget('https://hooks.example.com:8443/hook', POLICY),
      'origin_not_allowed',
      false,
    );
  });
});

describe('resolveAllowedTarget', () => {
  it('pins the first resolved address for a public target', async () => {
    const target = validateWebhookTarget('https://hooks.example.com/hook', POLICY);
    const pinned = await resolveAllowedTarget(
      target,
      POLICY,
      lookup([
        { address: '93.184.216.34', family: 4 },
        { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
      ]),
    );
    expect(pinned).toEqual({ address: '93.184.216.34', family: 4 });
  });

  it('pins an ipv6 address with family 6', async () => {
    const target = validateWebhookTarget('https://hooks.example.com/hook', POLICY);
    const pinned = await resolveAllowedTarget(
      target,
      POLICY,
      lookup([{ address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }]),
    );
    expect(pinned.family).toBe(6);
  });

  it('maps DNS failures to a retryable transport error', async () => {
    const target = validateWebhookTarget('https://hooks.example.com/hook', POLICY);
    const failing: AddressLookup = async () => {
      throw new Error('resolver offline');
    };
    await expect(resolveAllowedTarget(target, POLICY, failing)).rejects.toMatchObject({
      code: 'dns_lookup_failed',
      retryable: true,
    });
  });

  it('treats an empty answer set as a lookup failure', async () => {
    const target = validateWebhookTarget('https://hooks.example.com/hook', POLICY);
    await expect(resolveAllowedTarget(target, POLICY, lookup([]))).rejects.toMatchObject({
      code: 'dns_lookup_failed',
    });
  });

  it('rejects forbidden addresses even when a private CIDR is allowlisted', async () => {
    const target = validateWebhookTarget('https://hooks.example.com/hook', POLICY);
    await expect(
      resolveAllowedTarget(target, POLICY, lookup([{ address: '127.0.0.1', family: 4 }])),
    ).rejects.toMatchObject({ code: 'address_not_allowed', retryable: false });
    await expect(
      resolveAllowedTarget(target, POLICY, lookup([{ address: '169.254.169.254', family: 4 }])),
    ).rejects.toMatchObject({ code: 'address_not_allowed', retryable: false });
    await expect(
      resolveAllowedTarget(target, POLICY, lookup([{ address: '::1', family: 6 }])),
    ).rejects.toMatchObject({ code: 'address_not_allowed', retryable: false });
  });

  it('rejects private addresses outside the allowlisted CIDRs', async () => {
    const target = validateWebhookTarget('https://hooks.example.com/hook', POLICY);
    await expect(
      resolveAllowedTarget(target, POLICY, lookup([{ address: '192.168.1.10', family: 4 }])),
    ).rejects.toMatchObject({ code: 'address_not_allowed', retryable: false });
  });

  it('allows private addresses inside an allowlisted CIDR', async () => {
    const target = validateWebhookTarget('https://hooks.example.com/hook', POLICY);
    const pinned = await resolveAllowedTarget(
      target,
      POLICY,
      lookup([{ address: '10.1.2.3', family: 4 }]),
    );
    expect(pinned).toEqual({ address: '10.1.2.3', family: 4 });
  });

  it('rejects the whole target if any resolved address is forbidden', async () => {
    const target = validateWebhookTarget('https://hooks.example.com/hook', POLICY);
    await expect(
      resolveAllowedTarget(
        target,
        POLICY,
        lookup([
          { address: '93.184.216.34', family: 4 },
          { address: '127.0.0.1', family: 4 },
        ]),
      ),
    ).rejects.toMatchObject({ code: 'address_not_allowed' });
  });

  it('rejects addresses it cannot parse', async () => {
    const target = validateWebhookTarget('https://hooks.example.com/hook', POLICY);
    await expect(
      resolveAllowedTarget(target, POLICY, lookup([{ address: 'nope', family: 4 }])),
    ).rejects.toMatchObject({ code: 'address_not_allowed' });
  });
});

describe('pinnedRequestOptions', () => {
  const target = validateWebhookTarget('https://hooks.example.com/hook', POLICY);
  const pinned = { address: '93.184.216.34', family: 4 as const };

  it('connects to the pinned address with the original Host and SNI', () => {
    const options = pinnedRequestOptions({
      target,
      pinned,
      headers: {},
      bodyLength: 42,
    });
    expect(options.host).toBe('93.184.216.34');
    expect(options.family).toBe(4);
    expect(options.port).toBe(443);
    expect(options.path).toBe('/hook');
    expect(options.method).toBe('POST');
    expect(options.agent).toBe(false);
    expect(options.rejectUnauthorized).toBe(true);
    expect(options.servername).toBe('hooks.example.com');
    expect(options.headers).toMatchObject({
      Host: 'hooks.example.com',
      'Content-Type': 'application/json',
      'Content-Length': '42',
      'User-Agent': 'Custotal-Automation/1.0',
    });
  });

  it('omits SNI for an IP-literal host so certificate checks still use the host', () => {
    const ipTarget = validateWebhookTarget('https://93.184.216.34/hook', POLICY);
    const options = pinnedRequestOptions({
      target: ipTarget,
      pinned,
      headers: {},
      bodyLength: 10,
    });
    expect(options.servername).toBeUndefined();
    expect(options.headers).toMatchObject({ Host: '93.184.216.34' });
  });

  it('validates the certificate against the configured hostname, not the pinned IP', () => {
    const options = pinnedRequestOptions({ target, pinned, headers: {}, bodyLength: 0 });
    const check = options.checkServerIdentity as (host: string, cert: object) => Error | undefined;
    const matchingCert = {
      subjectaltname: 'DNS:hooks.example.com',
      subject: { CN: 'hooks.example.com' },
    };
    // Express passes the connected address as the hostname argument; the override
    // must ignore it and validate against the configured host.
    expect(check('93.184.216.34', matchingCert)).toBeUndefined();

    const mismatchingCert = {
      subjectaltname: 'DNS:other.example.com',
      subject: { CN: 'other.example.com' },
    };
    expect(check('hooks.example.com', mismatchingCert)).toBeInstanceOf(Error);
  });

  it('merges caller headers without dropping the fixed ones', () => {
    const options = pinnedRequestOptions({
      target,
      pinned,
      headers: { 'X-Custotal-Signature': 't=1,v1=abc' },
      bodyLength: 7,
    });
    expect(options.headers).toMatchObject({
      'X-Custotal-Signature': 't=1,v1=abc',
      'Content-Length': '7',
    });
  });

  it('strips brackets from an ipv6 literal host for certificate checks', () => {
    const ipv6Target = validateWebhookTarget(
      'https://[2606:2800:220:1:248:1893:25c8:1946]/h',
      POLICY,
    );
    const options = pinnedRequestOptions({
      target: ipv6Target,
      pinned: { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
      headers: {},
      bodyLength: 0,
    });
    expect(options.family).toBe(6);
    // An IPv6 literal passes isIP() so no SNI is sent, and the bare address is
    // used for certificate identity.
    expect(options.servername).toBeUndefined();
  });
});
