import { describe as suite, expect, it } from 'vitest';
import {
  ADDRESS_SPACE,
  CidrError,
  MASKS,
  MAX_U32,
  broadcastAddress,
  canMerge,
  compareCidr,
  contains,
  describe as summarize,
  formatCidr,
  formatIp,
  isPowerOfTwo,
  makeCidr,
  maskOf,
  merge,
  networkAddress,
  normalize,
  overlaps,
  parseCidr,
  parseIp,
  parseNetwork,
  prefixForAddressCount,
  siblingOf,
  sizeOf,
  split,
  splitToPrefix,
  wildcardOf,
} from '../src/cidr-engine.js';
import { makeRng, randomAddress, randomInt } from './helpers/rand.js';

const PROPERTY_RUNS = 2000;

suite('the signed-int32 trap', () => {
  // These are the exact cases that break naive implementations. If any of them
  // regress, the engine is producing negative or wrapped addresses somewhere.

  it('keeps addresses above 127.x.x.x unsigned', () => {
    expect(parseIp('192.168.1.1')).toBe(3232235777);
    expect(parseIp('255.255.255.255')).toBe(MAX_U32);
    expect(parseIp('128.0.0.0')).toBeGreaterThan(0);
  });

  it('handles /0, where a computed shift would be a no-op', () => {
    expect(maskOf(0)).toBe(0);
    expect(wildcardOf(0)).toBe(MAX_U32);
    expect(sizeOf(0)).toBe(ADDRESS_SPACE);
    const any = parseCidr('255.255.255.255/0');
    expect(formatIp(networkAddress(any))).toBe('0.0.0.0');
    expect(formatIp(broadcastAddress(any))).toBe('255.255.255.255');
  });

  it('handles /32 at the other end of the shift range', () => {
    expect(maskOf(32)).toBe(MAX_U32);
    expect(wildcardOf(32)).toBe(0);
    expect(sizeOf(32)).toBe(1);
    const host = parseCidr('10.1.2.3/32');
    expect(networkAddress(host)).toBe(broadcastAddress(host));
  });

  it('builds every mask as a non-negative value', () => {
    expect(MASKS).toHaveLength(33);
    for (const mask of MASKS) {
      expect(mask).toBeGreaterThanOrEqual(0);
      expect(mask).toBeLessThanOrEqual(MAX_U32);
    }
    expect(MASKS[1]).toBe(2147483648);
    expect(MASKS[24]).toBe(4294967040);
  });

  it('never produces a negative network or broadcast address', () => {
    const rng = makeRng(1);
    for (let i = 0; i < PROPERTY_RUNS; i += 1) {
      const cidr = makeCidr(randomAddress(rng), randomInt(rng, 0, 32));
      expect(networkAddress(cidr)).toBeGreaterThanOrEqual(0);
      expect(broadcastAddress(cidr)).toBeLessThanOrEqual(MAX_U32);
      expect(networkAddress(cidr)).toBeLessThanOrEqual(broadcastAddress(cidr));
    }
  });
});

suite('parseIp', () => {
  it('parses the boundaries', () => {
    expect(parseIp('0.0.0.0')).toBe(0);
    expect(parseIp('10.0.0.0')).toBe(167772160);
    expect(parseIp('  10.0.0.1  ')).toBe(167772161);
  });

  it.each([
    ['1.2.3', 'too few octets'],
    ['1.2.3.4.5', 'too many octets'],
    ['256.0.0.1', 'octet out of range'],
    ['10.0.0.-1', 'negative octet'],
    ['010.0.0.1', 'leading zeros'],
    ['10.0.0.a', 'non-numeric'],
    ['', 'empty'],
    ['10..0.1', 'empty octet'],
    ['1e2.0.0.1', 'exponent notation'],
  ])('rejects %s (%s)', (input) => {
    expect(() => parseIp(input)).toThrow(CidrError);
  });

  it('round-trips every random address', () => {
    const rng = makeRng(2);
    for (let i = 0; i < PROPERTY_RUNS; i += 1) {
      const address = randomAddress(rng);
      expect(parseIp(formatIp(address))).toBe(address);
    }
  });
});

suite('parseCidr', () => {
  it('treats a bare address as /32', () => {
    expect(parseCidr('10.0.0.5')).toEqual({ address: 167772165, prefix: 32 });
  });

  it('does not normalize on parse', () => {
    const cidr = parseCidr('10.0.0.5/24');
    expect(formatCidr(cidr)).toBe('10.0.0.5/24');
    expect(formatCidr(normalize(cidr))).toBe('10.0.0.0/24');
  });

  it.each(['10.0.0.0/33', '10.0.0.0/-1', '10.0.0.0/', '10.0.0.0//24', '10.0.0.0/2a', ''])(
    'rejects %s',
    (input) => {
      expect(() => parseCidr(input)).toThrow(CidrError);
    },
  );

  it('reports a readable message for a bad prefix', () => {
    expect(() => parseCidr('10.0.0.0/33')).toThrow(/between 0 and 32/);
  });
});

suite('normalize', () => {
  it('is idempotent', () => {
    const rng = makeRng(3);
    for (let i = 0; i < PROPERTY_RUNS; i += 1) {
      const cidr = makeCidr(randomAddress(rng), randomInt(rng, 0, 32));
      const once = normalize(cidr);
      expect(normalize(once)).toEqual(once);
    }
  });

  it('snaps a host address down to its network', () => {
    expect(formatCidr(parseNetwork('192.168.1.200/26'))).toBe('192.168.1.192/26');
    expect(formatCidr(parseNetwork('10.1.2.3/29'))).toBe('10.1.2.0/29');
  });
});

suite('split', () => {
  it('divides a /24 into four /26 blocks', () => {
    expect(split(parseCidr('10.0.0.0/24'), 4).map(formatCidr)).toEqual([
      '10.0.0.0/26',
      '10.0.0.64/26',
      '10.0.0.128/26',
      '10.0.0.192/26',
    ]);
  });

  it('splits from an unnormalized input against the containing network', () => {
    expect(split(parseCidr('10.0.0.200/24'), 2).map(formatCidr)).toEqual([
      '10.0.0.0/25',
      '10.0.0.128/25',
    ]);
  });

  it('rejects a non-power-of-two count and an impossible widening', () => {
    expect(() => split(parseCidr('10.0.0.0/24'), 3)).toThrow(/power of two/);
    expect(() => split(parseCidr('10.0.0.0/32'), 2)).toThrow(CidrError);
    expect(() => splitToPrefix(parseCidr('10.0.0.0/24'), 16)).toThrow(/larger/);
  });

  it('produces contiguous, non-overlapping children that exactly tile the parent', () => {
    const rng = makeRng(4);
    for (let i = 0; i < 500; i += 1) {
      const prefix = randomInt(rng, 0, 30);
      const parent = normalize(makeCidr(randomAddress(rng), prefix));
      const steps = randomInt(rng, 1, Math.min(8, 32 - prefix));
      const children = split(parent, 2 ** steps);

      expect(children).toHaveLength(2 ** steps);
      expect(networkAddress(children[0])).toBe(networkAddress(parent));
      expect(broadcastAddress(children.at(-1))).toBe(broadcastAddress(parent));

      let total = 0;
      for (const [index, child] of children.entries()) {
        expect(contains(parent, child)).toBe(true);
        total += sizeOf(child.prefix);
        if (index > 0) {
          const previous = children[index - 1];
          expect(networkAddress(child)).toBe(broadcastAddress(previous) + 1);
          expect(overlaps(previous, child)).toBe(false);
        }
      }
      expect(total).toBe(sizeOf(parent.prefix));
    }
  });
});

suite('merge and siblings', () => {
  it('merges the two halves of a split back into the original', () => {
    const rng = makeRng(5);
    for (let i = 0; i < PROPERTY_RUNS; i += 1) {
      const parent = normalize(makeCidr(randomAddress(rng), randomInt(rng, 0, 31)));
      const [left, right] = split(parent, 2);
      expect(canMerge(left, right)).toBe(true);
      expect(canMerge(right, left)).toBe(true);
      expect(merge(left, right)).toEqual(parent);
    }
  });

  it('refuses to merge blocks that are not aligned siblings', () => {
    const a = parseCidr('10.0.0.64/26');
    const b = parseCidr('10.0.0.128/26');
    expect(canMerge(a, b)).toBe(false);
    expect(() => merge(a, b)).toThrow(/not aligned siblings/);
    expect(canMerge(parseCidr('10.0.0.0/26'), parseCidr('10.0.0.128/25'))).toBe(false);
  });

  it('has no sibling for /0', () => {
    expect(siblingOf(parseCidr('0.0.0.0/0'))).toBeNull();
    expect(canMerge(parseCidr('0.0.0.0/0'), parseCidr('0.0.0.0/0'))).toBe(false);
  });

  it('is its own sibling twice over', () => {
    const rng = makeRng(6);
    for (let i = 0; i < PROPERTY_RUNS; i += 1) {
      const cidr = normalize(makeCidr(randomAddress(rng), randomInt(rng, 1, 32)));
      expect(siblingOf(siblingOf(cidr))).toEqual(cidr);
    }
  });
});

suite('contains and overlaps', () => {
  it('a block contains itself and overlaps itself', () => {
    const cidr = parseCidr('172.16.0.0/20');
    expect(contains(cidr, cidr)).toBe(true);
    expect(overlaps(cidr, cidr)).toBe(true);
  });

  it('containment implies overlap, and overlap is symmetric', () => {
    const rng = makeRng(7);
    for (let i = 0; i < PROPERTY_RUNS; i += 1) {
      const a = makeCidr(randomAddress(rng), randomInt(rng, 0, 32));
      const b = makeCidr(randomAddress(rng), randomInt(rng, 0, 32));
      expect(overlaps(a, b)).toBe(overlaps(b, a));
      if (contains(a, b)) expect(overlaps(a, b)).toBe(true);
    }
  });

  it('detects the classic peering overlap', () => {
    expect(overlaps(parseCidr('10.0.0.0/16'), parseCidr('10.0.5.0/24'))).toBe(true);
    expect(overlaps(parseCidr('10.0.0.0/16'), parseCidr('10.1.0.0/16'))).toBe(false);
    expect(contains(parseCidr('10.0.0.0/8'), parseCidr('10.255.255.255/32'))).toBe(true);
  });
});

suite('helpers', () => {
  it('sizes a prefix for a required address count', () => {
    expect(prefixForAddressCount(1)).toBe(32);
    expect(prefixForAddressCount(2)).toBe(31);
    expect(prefixForAddressCount(100)).toBe(25);
    expect(prefixForAddressCount(128)).toBe(25);
    expect(prefixForAddressCount(129)).toBe(24);
    expect(() => prefixForAddressCount(0)).toThrow(CidrError);
  });

  it('identifies powers of two', () => {
    expect([1, 2, 4, 1024].every(isPowerOfTwo)).toBe(true);
    expect([0, 3, 6, -2, 2.5].some(isPowerOfTwo)).toBe(false);
  });

  it('sorts by network address then prefix', () => {
    const sorted = [
      parseCidr('10.0.1.0/24'),
      parseCidr('10.0.0.0/25'),
      parseCidr('10.0.0.0/24'),
    ].sort(compareCidr);
    expect(sorted.map(formatCidr)).toEqual(['10.0.0.0/24', '10.0.0.0/25', '10.0.1.0/24']);
  });

  it('summarizes a block for the UI', () => {
    const summary = summarize(parseCidr('192.168.1.200/26'));
    expect(summary).toMatchObject({
      text: '192.168.1.192/26',
      networkText: '192.168.1.192',
      broadcastText: '192.168.1.255',
      maskText: '255.255.255.192',
      wildcardText: '0.0.0.63',
      totalAddresses: 64,
      wasNormalized: true,
    });
  });
});
