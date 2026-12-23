/**
 * cidr-engine.js — IPv4 and CIDR mathematics.
 *
 * FROZEN ADDRESS REPRESENTATION (Phase 0 decision — do not change without a migration):
 *
 *   An IPv4 address is a plain JavaScript Number holding an UNSIGNED 32-bit value
 *   in the range [0, 4294967295]. Never a signed int32, never a string, never BigInt.
 *
 * Why this matters: JavaScript's bitwise operators coerce their operands to SIGNED
 * int32 and their shift counts are taken mod 32. Both facts silently corrupt CIDR
 * maths:
 *
 *   "192.168.1.1" | 0          === -1062731519   (negative, compares wrong)
 *   0xFFFFFFFF << 32           === 0xFFFFFFFF    (shift is mod 32, so /0 breaks)
 *   2 ** 32                                       is fine as a Number, but `1 << 32` is 1
 *
 * Rules enforced throughout this module:
 *   1. Every expression that uses a bitwise operator ends in `>>> 0`.
 *   2. Masks come from the MASKS lookup table, never from a computed shift.
 *   3. Sizes and offsets use ordinary Number arithmetic (exact below 2^53).
 *
 * This module is pure: no DOM, no cloud knowledge, no I/O.
 */

/** Largest unsigned 32-bit value. */
export const MAX_U32 = 4294967295;

/** Total number of IPv4 addresses (2^32). Exceeds int32 — must stay a Number. */
export const ADDRESS_SPACE = 4294967296;

/** Error thrown for every invalid input in this module. */
export class CidrError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'CidrError';
    this.code = code;
  }
}

/**
 * Netmask for every prefix length, 0..32, as unsigned 32-bit Numbers.
 * Built by accumulation rather than by shifting, because `MAX_U32 << 32` is a no-op.
 */
export const MASKS = Object.freeze(
  (() => {
    const masks = new Array(33);
    let mask = 0;
    masks[0] = 0;
    for (let prefix = 1; prefix <= 32; prefix += 1) {
      // Set the next most-significant bit. ">>> 0" keeps the value unsigned.
      mask = (mask | (1 << (32 - prefix))) >>> 0;
      masks[prefix] = mask;
    }
    return masks;
  })(),
);

/* -------------------------------------------------------------------------- */
/* Validation helpers                                                          */
/* -------------------------------------------------------------------------- */

function assertU32(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new CidrError(`${label} must be an unsigned 32-bit integer`, 'ERR_NOT_U32');
  }
}

/** Throws unless `prefix` is an integer in [0, 32]. */
export function assertPrefix(prefix) {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new CidrError(`Prefix length must be an integer between 0 and 32, got "${prefix}"`, 'ERR_PREFIX_RANGE');
  }
  return prefix;
}

/* -------------------------------------------------------------------------- */
/* Parsing and formatting                                                      */
/* -------------------------------------------------------------------------- */

const OCTET = /^(0|[1-9][0-9]{0,2})$/; // no leading zeros: "010" is ambiguous (octal)

/**
 * Parse a dotted-quad IPv4 address into an unsigned 32-bit Number.
 * Strict: exactly four octets, 0-255 each, no leading zeros, no whitespace inside.
 */
export function parseIp(text) {
  if (typeof text !== 'string') {
    throw new CidrError('IP address must be a string', 'ERR_IP_TYPE');
  }
  const trimmed = text.trim();
  if (trimmed === '') {
    throw new CidrError('IP address is empty', 'ERR_IP_EMPTY');
  }
  const parts = trimmed.split('.');
  if (parts.length !== 4) {
    throw new CidrError(`"${trimmed}" is not a dotted-quad IPv4 address (expected 4 octets, got ${parts.length})`, 'ERR_IP_SHAPE');
  }
  let value = 0;
  for (let i = 0; i < 4; i += 1) {
    const part = parts[i];
    if (!OCTET.test(part)) {
      const hint = /^0[0-9]+$/.test(part) ? ' (leading zeros are not allowed)' : '';
      throw new CidrError(`Octet ${i + 1} of "${trimmed}" is invalid: "${part}"${hint}`, 'ERR_OCTET_SYNTAX');
    }
    const octet = Number(part);
    if (octet > 255) {
      throw new CidrError(`Octet ${i + 1} of "${trimmed}" is ${octet}; must be 0-255`, 'ERR_OCTET_RANGE');
    }
    // Plain arithmetic, not `<<`, to stay unsigned at the top octet.
    value = value * 256 + octet;
  }
  return value;
}

/** Format an unsigned 32-bit Number as a dotted-quad IPv4 address. */
export function formatIp(value) {
  assertU32(value, 'Address');
  return [
    (value >>> 24) & 255,
    (value >>> 16) & 255,
    (value >>> 8) & 255,
    value & 255,
  ].join('.');
}

/**
 * A CIDR block: `{ address, prefix }`.
 * `address` is kept exactly as supplied — it is NOT snapped to the network
 * boundary. Use `normalize()` for that, so the UI can tell the user that their
 * input was not already a network address.
 */
export function makeCidr(address, prefix) {
  assertU32(address, 'Address');
  assertPrefix(prefix);
  return Object.freeze({ address, prefix });
}

/**
 * Parse "10.0.0.0/24". A bare address is treated as /32.
 * Does not normalize — see `normalize()`.
 */
export function parseCidr(text) {
  if (typeof text !== 'string') {
    throw new CidrError('CIDR must be a string', 'ERR_CIDR_TYPE');
  }
  const trimmed = text.trim();
  if (trimmed === '') {
    throw new CidrError('Enter a CIDR range, for example 10.0.0.0/24', 'ERR_CIDR_EMPTY');
  }
  const slashCount = (trimmed.match(/\//g) || []).length;
  if (slashCount > 1) {
    throw new CidrError(`"${trimmed}" contains more than one "/"`, 'ERR_CIDR_SHAPE');
  }
  const [ipPart, prefixPart] = trimmed.split('/');
  const address = parseIp(ipPart);
  if (prefixPart === undefined) {
    return makeCidr(address, 32);
  }
  if (!/^(0|[1-9][0-9]?)$/.test(prefixPart.trim())) {
    throw new CidrError(`"${prefixPart}" is not a valid prefix length`, 'ERR_PREFIX_SYNTAX');
  }
  return makeCidr(address, assertPrefix(Number(prefixPart.trim())));
}

/** Format a CIDR block as "10.0.0.0/24". */
export function formatCidr(cidr) {
  return `${formatIp(cidr.address)}/${cidr.prefix}`;
}

/* -------------------------------------------------------------------------- */
/* Core maths                                                                  */
/* -------------------------------------------------------------------------- */

/** Netmask for a prefix length, as an unsigned 32-bit Number. */
export function maskOf(prefix) {
  return MASKS[assertPrefix(prefix)];
}

/** Wildcard (inverse) mask for a prefix length. */
export function wildcardOf(prefix) {
  return (~MASKS[assertPrefix(prefix)]) >>> 0;
}

/** Total number of addresses in a block of this prefix length (2^(32-prefix)). */
export function sizeOf(prefix) {
  return 2 ** (32 - assertPrefix(prefix));
}

/** First address of the block containing `cidr`. */
export function networkAddress(cidr) {
  return (cidr.address & MASKS[cidr.prefix]) >>> 0;
}

/** Last address of the block containing `cidr` (the broadcast address). */
export function broadcastAddress(cidr) {
  return (networkAddress(cidr) + sizeOf(cidr.prefix) - 1);
}

/** True when `cidr.address` already sits on the network boundary. */
export function isNetworkAddress(cidr) {
  return cidr.address === networkAddress(cidr);
}

/** Snap a CIDR down to its network boundary. */
export function normalize(cidr) {
  return makeCidr(networkAddress(cidr), cidr.prefix);
}

/** Parse and normalize in one step. */
export function parseNetwork(text) {
  return normalize(parseCidr(text));
}

/** True when `outer` fully contains `inner` (a block contains itself). */
export function contains(outer, inner) {
  return networkAddress(outer) <= networkAddress(inner)
    && broadcastAddress(inner) <= broadcastAddress(outer);
}

/** True when the two blocks share at least one address. */
export function overlaps(a, b) {
  return networkAddress(a) <= broadcastAddress(b)
    && networkAddress(b) <= broadcastAddress(a);
}

/** Sort comparator: by network address, then by prefix (largest block first). */
export function compareCidr(a, b) {
  const na = networkAddress(a);
  const nb = networkAddress(b);
  if (na !== nb) return na - nb;
  return a.prefix - b.prefix;
}

/* -------------------------------------------------------------------------- */
/* Division and merging                                                        */
/* -------------------------------------------------------------------------- */

/** True for 1, 2, 4, 8, ... */
export function isPowerOfTwo(n) {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

/**
 * Split a block into `count` equal subnets. `count` must be a power of two and
 * the resulting prefix must not exceed /32.
 * Returns normalized, contiguous, non-overlapping children in address order.
 */
export function split(cidr, count) {
  if (!isPowerOfTwo(count)) {
    throw new CidrError(`Subnet count must be a power of two, got ${count}`, 'ERR_SPLIT_COUNT');
  }
  const steps = Math.log2(count);
  return splitToPrefix(cidr, cidr.prefix + steps);
}

/** Split a block into every subnet of `newPrefix` it contains. */
export function splitToPrefix(cidr, newPrefix) {
  assertPrefix(newPrefix);
  if (newPrefix < cidr.prefix) {
    throw new CidrError(`Cannot split /${cidr.prefix} into larger /${newPrefix} blocks`, 'ERR_SPLIT_WIDEN');
  }
  const base = networkAddress(cidr);
  const step = sizeOf(newPrefix);
  const count = sizeOf(cidr.prefix) / step;
  const children = new Array(count);
  for (let i = 0; i < count; i += 1) {
    children[i] = makeCidr(base + i * step, newPrefix);
  }
  return children;
}

/**
 * The sibling block that `cidr` would merge with. Returns null for /0, which
 * has no sibling.
 */
export function siblingOf(cidr) {
  if (cidr.prefix === 0) return null;
  const base = networkAddress(cidr);
  const size = sizeOf(cidr.prefix);
  // Flip the bit that distinguishes the two halves of the parent block.
  const isUpperHalf = (base / size) % 2 === 1;
  return makeCidr(isUpperHalf ? base - size : base + size, cidr.prefix);
}

/** True when `a` and `b` are aligned siblings that can merge into one block. */
export function canMerge(a, b) {
  if (a.prefix !== b.prefix || a.prefix === 0) return false;
  const sibling = siblingOf(a);
  return sibling !== null && networkAddress(sibling) === networkAddress(b);
}

/** Merge two aligned siblings into their parent block. */
export function merge(a, b) {
  if (!canMerge(a, b)) {
    throw new CidrError(`${formatCidr(a)} and ${formatCidr(b)} are not aligned siblings`, 'ERR_MERGE_UNALIGNED');
  }
  return makeCidr(Math.min(networkAddress(a), networkAddress(b)), a.prefix - 1);
}

/* -------------------------------------------------------------------------- */
/* Convenience                                                                 */
/* -------------------------------------------------------------------------- */

/** Smallest prefix length whose block holds at least `count` addresses. */
export function prefixForAddressCount(count) {
  if (!Number.isInteger(count) || count < 1 || count > ADDRESS_SPACE) {
    throw new CidrError(`Address count must be between 1 and ${ADDRESS_SPACE}`, 'ERR_COUNT_RANGE');
  }
  return 32 - Math.ceil(Math.log2(count));
}

/** A summary of a block's pure (cloud-agnostic) properties. */
export function describe(cidr) {
  const network = networkAddress(cidr);
  const broadcast = broadcastAddress(cidr);
  return Object.freeze({
    cidr: normalize(cidr),
    text: `${formatIp(network)}/${cidr.prefix}`,
    prefix: cidr.prefix,
    network,
    networkText: formatIp(network),
    broadcast,
    broadcastText: formatIp(broadcast),
    mask: maskOf(cidr.prefix),
    maskText: formatIp(maskOf(cidr.prefix)),
    wildcard: wildcardOf(cidr.prefix),
    wildcardText: formatIp(wildcardOf(cidr.prefix)),
    totalAddresses: sizeOf(cidr.prefix),
    wasNormalized: !isNetworkAddress(cidr),
    inputText: formatCidr(cidr),
  });
}
