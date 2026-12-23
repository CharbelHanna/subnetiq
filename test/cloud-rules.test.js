import { describe as suite, expect, it } from 'vitest';
import { PROVIDERS, evaluate, evaluateAll, getProvider, reservedCount } from '../src/cloud-rules.js';
import { makeCidr, normalize, parseCidr } from '../src/cidr-engine.js';
import { makeRng, randomAddress, randomInt } from './helpers/rand.js';

const usable = (cidr, provider) => evaluate(parseCidr(cidr), provider).usableCount;

suite('golden values from the proposal', () => {
  // Section 3 of Multi-Cloud_Subnet_Planner_Proposal.md. These numbers are the
  // product's core claim; if one changes, it must change deliberately.
  it.each([
    ['traditional', 2, 254, 62, 14],
    ['azure', 5, 251, 59, 11],
    ['aws', 5, 251, 59, 11],
    ['gcp', 4, 252, 60, 12],
  ])('%s reserves %i and leaves %i / %i / %i usable in a /24, /26, /28', (id, reserved, u24, u26, u28) => {
    expect(reservedCount(getProvider(id))).toBe(reserved);
    expect(usable('10.0.0.0/24', id)).toBe(u24);
    expect(usable('10.0.0.0/26', id)).toBe(u26);
    expect(usable('10.0.0.0/28', id)).toBe(u28);
  });

  it('matches the Azure VLSM worked example in section 4C', () => {
    // Application /25, Backend /26, Management /27, Private endpoints /28.
    expect(usable('10.0.0.0/25', 'azure')).toBe(123);
    expect(usable('10.0.0.128/26', 'azure')).toBe(59);
    expect(usable('10.0.0.192/27', 'azure')).toBe(27);
    expect(usable('10.0.0.224/28', 'azure')).toBe(11);
  });

  it('matches the Azure smallest-subnet figure from Microsoft Learn', () => {
    const result = evaluate(parseCidr('10.0.0.0/29'), 'azure');
    expect(result.totalAddresses).toBe(8);
    expect(result.usableCount).toBe(3);
    expect(result.supported).toBe(true);
  });
});

suite('usable range placement', () => {
  it('skips the four leading reserved addresses on Azure', () => {
    const result = evaluate(parseCidr('10.0.0.0/24'), 'azure');
    expect(result.firstUsableText).toBe('10.0.0.4');
    expect(result.lastUsableText).toBe('10.0.0.254');
  });

  it('skips two leading and two trailing addresses on GCP', () => {
    const result = evaluate(parseCidr('10.0.0.0/24'), 'gcp');
    expect(result.firstUsableText).toBe('10.0.0.2');
    expect(result.lastUsableText).toBe('10.0.0.253');
  });

  it('uses the classic first/last host on a traditional network', () => {
    const result = evaluate(parseCidr('192.168.1.0/24'), 'traditional');
    expect(result.firstUsableText).toBe('192.168.1.1');
    expect(result.lastUsableText).toBe('192.168.1.254');
  });

  it('reports no usable range when the block is all reserved', () => {
    const result = evaluate(parseCidr('10.0.0.0/31'), 'traditional');
    expect(result.usableCount).toBe(0);
    expect(result.firstUsable).toBeNull();
    expect(result.lastUsableText).toBeNull();
  });

  it('normalizes a host address before evaluating', () => {
    const result = evaluate(parseCidr('10.0.0.199/24'), 'azure');
    expect(result.networkText).toBe('10.0.0.0');
    expect(result.usableCount).toBe(251);
  });
});

suite('per-provider prefix limits', () => {
  it('rejects blocks outside the Azure range of /2 to /29', () => {
    expect(evaluate(parseCidr('10.0.0.0/29'), 'azure').supported).toBe(true);
    expect(evaluate(parseCidr('10.0.0.0/30'), 'azure').supported).toBe(false);
    expect(evaluate(parseCidr('10.0.0.0/1'), 'azure').supported).toBe(false);
  });

  it('rejects blocks outside the AWS range of /16 to /28', () => {
    expect(evaluate(parseCidr('10.0.0.0/28'), 'aws').supported).toBe(true);
    expect(evaluate(parseCidr('10.0.0.0/29'), 'aws').supported).toBe(false);
    expect(evaluate(parseCidr('10.0.0.0/15'), 'aws').supported).toBe(false);
  });

  it('still reports the numbers for an unsupported size, alongside the error', () => {
    const result = evaluate(parseCidr('10.0.0.0/30'), 'azure');
    expect(result.totalAddresses).toBe(4);
    expect(result.warnings.some((w) => w.level === 'error')).toBe(true);
  });

  it('does not treat the same prefix as supported everywhere', () => {
    const supported = evaluateAll(parseCidr('10.0.0.0/29'))
      .filter((result) => result.supported)
      .map((result) => result.provider.id);
    expect(supported).toContain('azure');
    expect(supported).not.toContain('aws');
  });
});

suite('invariants across every provider and prefix', () => {
  it('always satisfies usable = max(0, total - reserved)', () => {
    const rng = makeRng(11);
    for (let i = 0; i < 2000; i += 1) {
      const cidr = normalize(makeCidr(randomAddress(rng), randomInt(rng, 0, 32)));
      for (const provider of PROVIDERS) {
        const result = evaluate(cidr, provider.id);
        expect(result.usableCount).toBe(Math.max(0, result.totalAddresses - result.reservedCount));
        if (result.usableCount > 0) {
          expect(result.lastUsable - result.firstUsable + 1).toBe(result.usableCount);
          expect(result.firstUsable).toBeGreaterThan(result.network);
          expect(result.lastUsable).toBeLessThan(result.broadcast);
        }
      }
    }
  });

  it('lists reserved addresses that are unique and inside the block', () => {
    const rng = makeRng(12);
    for (let i = 0; i < 500; i += 1) {
      const cidr = normalize(makeCidr(randomAddress(rng), randomInt(rng, 0, 32)));
      for (const provider of PROVIDERS) {
        const result = evaluate(cidr, provider.id);
        const addresses = result.reservedAddresses.map((entry) => entry.address);
        expect(new Set(addresses).size).toBe(addresses.length);
        for (const address of addresses) {
          expect(address).toBeGreaterThanOrEqual(result.network);
          expect(address).toBeLessThanOrEqual(result.broadcast);
        }
        if (result.totalAddresses >= result.reservedCount) {
          expect(addresses).toHaveLength(result.reservedCount);
        }
      }
    }
  });
});

suite('rules data hygiene', () => {
  it('gives every provider a complete, well-formed entry', () => {
    for (const provider of PROVIDERS) {
      expect(provider.id).toMatch(/^[a-z]+$/);
      expect(provider.name).toBeTruthy();
      expect(provider.reserved.leading.length).toBeGreaterThan(0);
      expect(provider.prefixRange.min).toBeLessThanOrEqual(provider.prefixRange.max);
      expect(provider.verification.url).toMatch(/^https:\/\//);
      expect(['verified', 'unverified']).toContain(provider.verification.status);
      if (provider.verification.status === 'verified') {
        expect(provider.verification.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
    }
  });

  it('has unique provider ids', () => {
    const ids = PROVIDERS.map((provider) => provider.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('flags unverified providers in the warnings so the UI cannot hide it', () => {
    for (const provider of PROVIDERS) {
      const result = evaluate(parseCidr('10.0.0.0/24'), provider.id);
      const hasNotice = result.warnings.some((w) => /not been verified/.test(w.message));
      expect(hasNotice).toBe(provider.verification.status !== 'verified');
    }
  });

  it('throws on an unknown provider id', () => {
    expect(() => getProvider('oracle')).toThrow(/Unknown provider/);
  });
});
