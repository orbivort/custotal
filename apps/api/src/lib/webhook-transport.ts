// SSRF-resistant outbound webhook transport.
//
// Destination origins are operator-approved. Each attempt resolves the host,
// validates every returned address, and connects to a validated pinned address
// while preserving the original SNI/Host for certificate and virtual-host
// checks. Redirects, URL credentials, query strings, proxies and TLS bypasses
// are not supported.
import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import https from 'node:https';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import { classifyIp, ipInCidrs, parseIp, type CidrRule, type IpFamily } from './ip-policy.ts';

export interface WebhookPolicy {
  allowedOrigins: readonly string[];
  allowedCidrs: readonly CidrRule[];
}

export interface WebhookTarget {
  url: URL;
  hostname: string;
  port: number;
  path: string;
}

export type AddressLookup = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

export interface PinnedAddress {
  address: string;
  family: IpFamily;
}

export class WebhookTransportError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, retryable: boolean) {
    super(code);
    this.name = 'WebhookTransportError';
    this.code = code;
    this.retryable = retryable;
  }
}

function defaultLookup(hostname: string): Promise<Array<{ address: string; family: number }>> {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

/** Validate a configured destination against operator policy. */
export function validateWebhookTarget(raw: string, policy: WebhookPolicy): WebhookTarget {
  if (raw !== raw.trim()) throw new WebhookTransportError('invalid_target', false);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebhookTransportError('invalid_target', false);
  }
  if (url.protocol !== 'https:') throw new WebhookTransportError('invalid_target', false);
  if (url.username || url.password) throw new WebhookTransportError('invalid_target', false);
  if (url.search || url.hash) throw new WebhookTransportError('invalid_target', false);
  if (!url.hostname) throw new WebhookTransportError('invalid_target', false);
  if (!policy.allowedOrigins.includes(url.origin)) {
    throw new WebhookTransportError('origin_not_allowed', false);
  }
  if (!url.pathname || !url.pathname.startsWith('/')) {
    throw new WebhookTransportError('invalid_target', false);
  }
  return {
    url,
    hostname: url.hostname,
    port: url.port ? Number(url.port) : 443,
    path: `${url.pathname}${url.search}`,
  };
}

/** Resolve once and reject the target if any answer is forbidden. */
export async function resolveAllowedTarget(
  target: WebhookTarget,
  policy: WebhookPolicy,
  lookup: AddressLookup = defaultLookup,
): Promise<PinnedAddress> {
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(target.hostname);
  } catch {
    throw new WebhookTransportError('dns_lookup_failed', true);
  }
  if (addresses.length === 0) throw new WebhookTransportError('dns_lookup_failed', true);

  let pinned: PinnedAddress | null = null;
  for (const entry of addresses) {
    const parsed = parseIp(entry.address);
    const classification = classifyIp(entry.address);
    if (!parsed || !classification) throw new WebhookTransportError('address_not_allowed', false);
    if (classification === 'forbidden') {
      throw new WebhookTransportError('address_not_allowed', false);
    }
    if (classification === 'private' && !ipInCidrs(entry.address, policy.allowedCidrs)) {
      throw new WebhookTransportError('address_not_allowed', false);
    }
    if (!pinned) pinned = { address: entry.address, family: parsed.family };
  }
  return pinned!;
}

export function pinnedRequestOptions(input: {
  target: WebhookTarget;
  pinned: PinnedAddress;
  headers: Record<string, string>;
  bodyLength: number;
}): https.RequestOptions {
  const { target, pinned } = input;
  const hostname = target.hostname;
  const bareHost =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  return {
    host: pinned.address,
    family: pinned.family,
    port: target.port,
    path: target.path,
    method: 'POST',
    agent: false,
    rejectUnauthorized: true,
    servername: isIP(bareHost) ? undefined : hostname,
    checkServerIdentity: (hostnameArg: string, cert: PeerCertificate) => {
      // Validate against the configured host, not the pinned address.
      void hostnameArg;
      return checkServerIdentity(bareHost, cert);
    },
    headers: {
      Host: target.url.host,
      'Content-Type': 'application/json',
      'Content-Length': String(input.bodyLength),
      'User-Agent': 'Custotal-Automation/1.0',
      ...input.headers,
    },
  };
}

/** Send one signed POST. Response contents are never parsed or returned. */
export async function sendWebhook(input: {
  url: string;
  body: string;
  headers: Record<string, string>;
  policy: WebhookPolicy;
  lookup?: AddressLookup;
}): Promise<{ statusCode: number }> {
  const target = validateWebhookTarget(input.url, input.policy);
  const pinned = await resolveAllowedTarget(target, input.policy, input.lookup);
  const body = Buffer.from(input.body, 'utf8');
  const options = pinnedRequestOptions({
    target,
    pinned,
    headers: input.headers,
    bodyLength: body.length,
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, statusCode?: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      if (error) reject(error);
      else resolve({ statusCode: statusCode! });
    };

    const request = https.request(options, (response) => {
      const statusCode = response.statusCode ?? 0;
      let read = 0;
      response.on('data', (chunk: Buffer) => {
        read += chunk.length;
        if (read > 4096) response.destroy();
      });
      response.on('end', () => finish(null, statusCode));
      response.on('error', () => finish(null, statusCode));
      response.on('close', () => finish(null, statusCode));
    });

    const totalTimer = setTimeout(() => {
      request.destroy();
      finish(new WebhookTransportError('timeout', true));
    }, 10_000);

    request.setTimeout(5_000, () => {
      request.destroy();
      finish(new WebhookTransportError('timeout', true));
    });
    request.on('error', (error: NodeJS.ErrnoException) => {
      const code = error.code ?? 'network_error';
      const permanent = /CERT|SSL|TLS|HOSTNAME|UNABLE_TO_VERIFY/.test(code);
      finish(new WebhookTransportError(permanent ? 'tls_failed' : 'network_error', !permanent));
    });
    request.end(body);
  });
}
