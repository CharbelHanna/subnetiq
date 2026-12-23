/**
 * cloud-rules.js — provider reserved-address rules and prefix limits.
 *
 * This file is CONFIGURATION, not logic. Everything a provider does differently
 * lives in the data below; the functions underneath are generic. Adding a fifth
 * provider should mean adding one entry and nothing else.
 *
 * Deliberately NOT hardcoded anywhere else in the codebase:
 *   - how many addresses a provider reserves (it is not always 5)
 *   - WHICH addresses it reserves (leading vs trailing changes first/last usable)
 *   - the smallest and largest subnet it supports (these differ per provider)
 *
 * Every entry carries a `verification` block. Reserved-address rules change, and
 * a planner that quietly reports stale numbers is worse than no planner. The UI
 * surfaces any entry that has not been checked against first-party docs.
 */

import {
  broadcastAddress,
  formatIp,
  maskOf,
  networkAddress,
  normalize,
  sizeOf,
  wildcardOf,
} from './cidr-engine.js';

/** Bump when the shape of PROVIDERS changes. */
export const RULES_SCHEMA_VERSION = 1;

/**
 * `prefixRange` uses prefix-length numbers, which run opposite to block size:
 *   min = 2  means the LARGEST supported block is /2
 *   max = 29 means the SMALLEST supported block is /29
 */
export const PROVIDERS = Object.freeze([
  Object.freeze({
    id: 'traditional',
    name: 'Traditional IPv4',
    shortName: 'Traditional',
    accent: '#6b7280',
    reserved: Object.freeze({
      leading: Object.freeze(['Network address']),
      trailing: Object.freeze(['Broadcast address']),
    }),
    prefixRange: Object.freeze({ min: 0, max: 32 }),
    notes: Object.freeze([
      'A /31 carries no usable hosts under classic rules, but RFC 3021 allows both addresses on point-to-point links.',
      'A /32 is a single host route rather than a subnet.',
    ]),
    verification: Object.freeze({
      status: 'verified',
      source: 'RFC 950 / RFC 1878 (classic subnetting)',
      url: 'https://datatracker.ietf.org/doc/html/rfc3021',
      checkedOn: '2026-12-23',
    }),
  }),

  Object.freeze({
    id: 'azure',
    name: 'Microsoft Azure',
    shortName: 'Azure',
    accent: '#0078d4',
    reserved: Object.freeze({
      leading: Object.freeze([
        'Network identifier',
        'Default gateway',
        'Azure DNS mapping',
        'Azure DNS mapping',
      ]),
      trailing: Object.freeze(['Broadcast address']),
    }),
    prefixRange: Object.freeze({ min: 2, max: 29 }),
    notes: Object.freeze([
      'Azure reserves the first four addresses and the last address of every subnet.',
      'IPv6 subnets must be exactly /64. SubnetIQ v1 covers IPv4 only.',
    ]),
    verification: Object.freeze({
      status: 'verified',
      source: 'Microsoft Learn — IP address planning for Azure virtual networks',
      url: 'https://learn.microsoft.com/azure/networking/design-guide/ip-planning#azure-reserved-addresses',
      checkedOn: '2026-12-23',
    }),
  }),

  Object.freeze({
    id: 'aws',
    name: 'Amazon Web Services',
    shortName: 'AWS',
    accent: '#ff9900',
    reserved: Object.freeze({
      leading: Object.freeze([
        'Network address',
        'VPC router',
        'Amazon-provided DNS',
        'Reserved for future use',
      ]),
      trailing: Object.freeze(['Network broadcast address']),
    }),
    prefixRange: Object.freeze({ min: 16, max: 28 }),
    notes: Object.freeze([
      'A VPC CIDR and each subnet within it must be between /16 and /28.',
      'Subnets do not span Availability Zones; plan one subnet per AZ per tier.',
    ]),
    verification: Object.freeze({
      status: 'unverified',
      source: 'AWS VPC User Guide — subnet CIDR blocks',
      url: 'https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html',
      checkedOn: null,
    }),
  }),

  Object.freeze({
    id: 'gcp',
    name: 'Google Cloud',
    shortName: 'GCP',
    accent: '#34a853',
    reserved: Object.freeze({
      leading: Object.freeze(['Network address', 'Default gateway']),
      trailing: Object.freeze([
        'Second-to-last address (reserved by Google)',
        'Broadcast address',
      ]),
    }),
    prefixRange: Object.freeze({ min: 8, max: 29 }),
    notes: Object.freeze([
      'These figures cover the PRIMARY IPv4 range only. Secondary ranges and proxy-only subnets follow different rules.',
      'Google has changed the second-to-last-address reservation over time; confirm the behaviour for newly created subnets before relying on this.',
    ]),
    verification: Object.freeze({
      status: 'unverified',
      source: 'Google Cloud VPC documentation — reserved IP addresses in subnets',
      url: 'https://cloud.google.com/vpc/docs/subnets#reserved_ip_addresses_in_every_subnet',
      checkedOn: null,
    }),
  }),
]);

const BY_ID = Object.freeze(
  Object.fromEntries(PROVIDERS.map((provider) => [provider.id, provider])),
);

/** Look up a provider by id. Throws on an unknown id. */
export function getProvider(id) {
  const provider = BY_ID[id];
  if (!provider) {
    throw new Error(`Unknown provider "${id}". Known: ${PROVIDERS.map((p) => p.id).join(', ')}`);
  }
  return provider;
}

/** Total addresses this provider removes from every subnet. */
export function reservedCount(provider) {
  return provider.reserved.leading.length + provider.reserved.trailing.length;
}

/**
 * Apply one provider's rules to one CIDR block.
 *
 * Returns usable counts, the usable range, the individual reserved addresses
 * with their purpose, and any warnings — never throws for an out-of-range
 * prefix, because the UI wants to show the number alongside the warning.
 */
export function evaluate(cidr, providerId) {
  const provider = getProvider(providerId);
  const block = normalize(cidr);
  const network = networkAddress(block);
  const broadcast = broadcastAddress(block);
  const total = sizeOf(block.prefix);
  const reserved = reservedCount(provider);
  const usable = Math.max(0, total - reserved);

  const leadCount = provider.reserved.leading.length;
  const trailCount = provider.reserved.trailing.length;

  // In a block smaller than the reserved count the leading and trailing lists
  // can name the same address twice; keep the first mention and drop anything
  // that falls outside the block.
  const seen = new Set();
  const reservedAddresses = [
    ...provider.reserved.leading.map((purpose, i) => ({
      address: network + i,
      text: formatIp(network + i),
      purpose,
    })),
    ...provider.reserved.trailing.map((purpose, i) => {
      // trailing[0] is the last address, trailing[1] the second-to-last, ...
      const address = broadcast - (trailCount - 1 - i);
      return { address, text: formatIp(address), purpose };
    }),
  ].filter((entry) => {
    if (entry.address < network || entry.address > broadcast) return false;
    if (seen.has(entry.address)) return false;
    seen.add(entry.address);
    return true;
  });

  const warnings = [];
  const { min, max } = provider.prefixRange;
  if (block.prefix > max) {
    warnings.push({
      level: 'error',
      message: `${provider.shortName} does not support subnets smaller than /${max}. A /${block.prefix} will be rejected.`,
    });
  }
  if (block.prefix < min) {
    warnings.push({
      level: 'error',
      message: `${provider.shortName} does not support blocks larger than /${min}. A /${block.prefix} will be rejected.`,
    });
  }
  if (usable === 0 && warnings.length === 0) {
    warnings.push({
      level: 'warning',
      message: `A /${block.prefix} has ${total} address${total === 1 ? '' : 'es'} and ${provider.shortName} reserves ${reserved}, leaving nothing usable.`,
    });
  }
  if (provider.verification.status !== 'verified') {
    warnings.push({
      level: 'info',
      message: `${provider.shortName} figures have not been verified against first-party documentation yet.`,
    });
  }

  return Object.freeze({
    provider,
    cidr: block,
    prefix: block.prefix,
    network,
    networkText: formatIp(network),
    broadcast,
    broadcastText: formatIp(broadcast),
    maskText: formatIp(maskOf(block.prefix)),
    wildcardText: formatIp(wildcardOf(block.prefix)),
    totalAddresses: total,
    reservedCount: reserved,
    usableCount: usable,
    firstUsable: usable > 0 ? network + leadCount : null,
    firstUsableText: usable > 0 ? formatIp(network + leadCount) : null,
    lastUsable: usable > 0 ? broadcast - trailCount : null,
    lastUsableText: usable > 0 ? formatIp(broadcast - trailCount) : null,
    reservedAddresses: Object.freeze(reservedAddresses),
    warnings: Object.freeze(warnings),
    supported: !warnings.some((w) => w.level === 'error'),
  });
}

/** Evaluate one block against every provider, in declaration order. */
export function evaluateAll(cidr) {
  return PROVIDERS.map((provider) => evaluate(cidr, provider.id));
}
