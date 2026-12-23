import { describe as suite, expect, it } from 'vitest';
import { CidrError, parseCidr } from '../src/cidr-engine.js';
import { createDesign, createNode, validateDesign } from '../src/design-model.js';
import {
  SPLIT_FACTORS,
  canSplit,
  collapseNode,
  depth,
  findNode,
  findOverlaps,
  leafRows,
  leaves,
  mergeTargetFor,
  parentOf,
  renameNode,
  setRootCidr,
  splitBlockReason,
  splitNode,
  tilesRootExactly,
  totals,
  updateNode,
} from '../src/subnet-engine.js';
import { makeRng, randomInt } from './helpers/rand.js';

const design = (cidr = '10.0.0.0/24', provider = 'azure') =>
  createDesign({ name: 'Test', provider, cidr });

/** A fresh root node. Each call is a different document, so capture it once. */
const rootOf = (cidr = '10.0.0.0/24') => design(cidr).root;

const cidrsOf = (root) => leaves(root).map((leaf) => leaf.cidr);

suite('splitNode', () => {
  it('divides the root into equal subnets in address order', () => {
    const base = rootOf();
    const root = splitNode(base, base.id, 4);
    expect(root.children).toHaveLength(4);
    expect(cidrsOf(root)).toEqual([
      '10.0.0.0/26',
      '10.0.0.64/26',
      '10.0.0.128/26',
      '10.0.0.192/26',
    ]);
  });

  it('divides recursively', () => {
    const base = rootOf();
    const once = splitNode(base, base.id, 2); // two /25
    const twice = splitNode(once, once.children[0].id, 4); // the first /25 into four /27
    expect(cidrsOf(twice)).toEqual([
      '10.0.0.0/27',
      '10.0.0.32/27',
      '10.0.0.64/27',
      '10.0.0.96/27',
      '10.0.0.128/25',
    ]);
    expect(depth(twice)).toBe(2);
  });

  it('does not mutate the tree it was given', () => {
    const base = rootOf();
    const snapshot = JSON.stringify(base);
    splitNode(base, base.id, 8);
    expect(JSON.stringify(base)).toBe(snapshot);
  });

  it('keeps untouched branches identical by reference', () => {
    const start = rootOf();
    const base = splitNode(start, start.id, 2);
    const next = splitNode(base, base.children[0].id, 2);
    expect(next.children[1]).toBe(base.children[1]);
    expect(next.children[0]).not.toBe(base.children[0]);
  });

  it('names children after their parent', () => {
    const base = rootOf();
    const root = splitNode(renameNode(base, base.id, 'Hub'), base.id, 2);
    expect(root.children.map((child) => child.name)).toEqual(['Hub-1', 'Hub-2']);
  });

  it('falls back to "Subnet" when the parent is unnamed', () => {
    const base = rootOf();
    expect(splitNode(base, base.id, 2).children.map((child) => child.name)).toEqual([
      'Subnet-1',
      'Subnet-2',
    ]);
  });

  it('refuses to divide a subnet that is already divided', () => {
    const base = rootOf();
    const once = splitNode(base, base.id, 2);
    expect(splitBlockReason(once, 2)).toMatch(/already divided/);
    expect(() => splitNode(once, once.id, 2)).toThrow(CidrError);
  });

  it('refuses a division the provider would reject, and explains why', () => {
    const root = rootOf('10.0.0.0/27');
    // Azure's smallest subnet is /29, so /27 into 8 would need /30 blocks.
    expect(canSplit(root, 4, 'azure')).toBe(true);
    expect(canSplit(root, 8, 'azure')).toBe(false);
    expect(splitBlockReason(root, 8, 'azure')).toMatch(/smaller than \/29/);
    // Without a provider, only the maths applies.
    expect(canSplit(root, 8, null)).toBe(true);
  });

  it('refuses a division that would pass /32', () => {
    const root = rootOf('10.0.0.0/31');
    expect(splitBlockReason(root, 4)).toMatch(/would need a \/33/);
  });

  it('throws for an unknown node id', () => {
    expect(() => splitNode(rootOf(), 'node_missing', 2)).toThrow(/No node with id/);
  });

  it('offers the division factors from the proposal', () => {
    expect(SPLIT_FACTORS).toEqual([2, 4, 8, 16, 32]);
  });
});

suite('collapseNode', () => {
  it('is the exact inverse of splitNode', () => {
    const rng = makeRng(21);
    for (let i = 0; i < 200; i += 1) {
      const root = rootOf(`10.0.0.0/${randomInt(rng, 16, 24)}`);
      const factor = SPLIT_FACTORS[randomInt(rng, 0, SPLIT_FACTORS.length - 1)];
      const divided = splitNode(root, root.id, factor);
      const merged = collapseNode(divided, root.id);
      expect(merged.children).toEqual([]);
      expect(merged.cidr).toBe(root.cidr);
      expect(cidrsOf(merged)).toEqual(cidrsOf(root));
    }
  });

  it('merges one branch without touching its siblings', () => {
    const start = rootOf();
    const base = splitNode(start, start.id, 2);
    const deepened = splitNode(base, base.children[0].id, 4);
    const merged = collapseNode(deepened, base.children[0].id);
    expect(cidrsOf(merged)).toEqual(['10.0.0.0/25', '10.0.0.128/25']);
  });

  it('refuses to merge an undivided subnet', () => {
    const root = rootOf();
    expect(() => collapseNode(root, root.id)).toThrow(/nothing to merge/);
  });

  it('points a leaf at its parent as the merge target', () => {
    const start = rootOf();
    const base = splitNode(start, start.id, 2);
    expect(mergeTargetFor(base, base.children[0].id).id).toBe(base.id);
    expect(mergeTargetFor(base, base.id)).toBeNull();
  });
});

suite('tree invariants', () => {
  it('leaves always tile the root exactly, however it is divided', () => {
    const rng = makeRng(22);
    for (let run = 0; run < 150; run += 1) {
      let root = rootOf('10.0.0.0/20');
      for (let step = 0; step < 5; step += 1) {
        const candidates = leaves(root).filter((leaf) => canSplit(leaf, 2));
        if (candidates.length === 0) break;
        const target = candidates[randomInt(rng, 0, candidates.length - 1)];
        const factor = SPLIT_FACTORS[randomInt(rng, 0, 2)];
        if (!canSplit(target, factor)) continue;
        root = splitNode(root, target.id, factor);
      }
      expect(tilesRootExactly(root)).toBe(true);
      expect(findOverlaps(root)).toEqual([]);
      expect(validateDesign({ ...design(), root }).valid).toBe(true);
    }
  });

  it('an undivided root is its own single leaf', () => {
    const root = rootOf();
    expect(leaves(root)).toEqual([root]);
    expect(tilesRootExactly(root)).toBe(true);
    expect(depth(root)).toBe(0);
  });

  it('finds overlaps in a hand-built tree that division could never produce', () => {
    const broken = {
      ...rootOf(),
      children: [
        createNode({ name: 'A', cidr: '10.0.0.0/25' }),
        createNode({ name: 'B', cidr: '10.0.0.64/26' }),
      ],
    };
    const conflicts = findOverlaps(broken);
    expect(conflicts).toHaveLength(1);
    expect([conflicts[0].a.cidr, conflicts[0].b.cidr].sort()).toEqual([
      '10.0.0.0/25',
      '10.0.0.64/26',
    ]);
    expect(tilesRootExactly(broken)).toBe(false);
  });
});

suite('lookup and update', () => {
  it('finds nodes and parents', () => {
    const start = rootOf();
    const root = splitNode(start, start.id, 2);
    const child = root.children[1];
    expect(findNode(root, child.id)).toBe(child);
    expect(findNode(root, 'nope')).toBeNull();
    expect(parentOf(root, child.id)).toBe(root);
    expect(parentOf(root, root.id)).toBeNull();
  });

  it('renames without disturbing anything else', () => {
    const start = rootOf();
    const root = splitNode(start, start.id, 2);
    const renamed = renameNode(root, root.children[0].id, 'Application');
    expect(renamed.children[0].name).toBe('Application');
    expect(renamed.children[0].cidr).toBe(root.children[0].cidr);
    expect(renamed.children[1]).toBe(root.children[1]);
  });

  it('throws rather than silently ignoring an unknown id', () => {
    expect(() => updateNode(rootOf(), 'nope', (n) => n)).toThrow(/No node with id/);
  });

  it('discards the division when the root range changes', () => {
    const start = rootOf();
    const root = splitNode(start, start.id, 4);
    const moved = setRootCidr(root, '192.168.8.0/22');
    expect(moved.cidr).toBe('192.168.8.0/22');
    expect(moved.children).toEqual([]);
  });

  it('normalizes a new root range', () => {
    expect(setRootCidr(rootOf(), '192.168.1.77/26').cidr).toBe('192.168.1.64/26');
  });
});

suite('totals', () => {
  it('counts the overhead that division adds', () => {
    // Azure reserves 5 per subnet: undivided /24 loses 5, four /26 blocks lose 20.
    const start = rootOf();
    const root = splitNode(start, start.id, 4);
    const summary = totals(root, 'azure');
    expect(summary.subnetCount).toBe(4);
    expect(summary.totalAddresses).toBe(256);
    expect(summary.usableAddresses).toBe(236); // 4 x 59
    expect(summary.reservedAddresses).toBe(20);
    expect(summary.usableIfUndivided).toBe(251);
    expect(summary.reservedOverhead).toBe(15);
  });

  it('reports no overhead for an undivided range', () => {
    const summary = totals(rootOf(), 'azure');
    expect(summary.subnetCount).toBe(1);
    expect(summary.reservedOverhead).toBe(0);
    expect(summary.usableAddresses).toBe(summary.usableIfUndivided);
  });

  it('changes with the provider, from the same tree', () => {
    const start = rootOf();
    const root = splitNode(start, start.id, 4);
    expect(totals(root, 'traditional').usableAddresses).toBe(248); // 4 x 62
    expect(totals(root, 'gcp').usableAddresses).toBe(240); // 4 x 60
    expect(totals(root, 'traditional').reservedOverhead).toBe(6);
  });

  it('counts subnets the provider cannot accept', () => {
    // A valid division for the maths, but /30 is below Azure's /29 floor.
    const start = rootOf('10.0.0.0/28');
    const root = splitNode(start, start.id, 4);
    expect(totals(root, 'azure').unsupportedCount).toBe(4);
    expect(totals(root, 'traditional').unsupportedCount).toBe(0);
  });

  it('usable plus reserved always equals the parent range', () => {
    const rng = makeRng(23);
    for (let run = 0; run < 200; run += 1) {
      let root = rootOf('10.0.0.0/22');
      for (let step = 0; step < 3; step += 1) {
        const candidates = leaves(root).filter((leaf) => canSplit(leaf, 2));
        if (candidates.length === 0) break;
        root = splitNode(root, candidates[randomInt(rng, 0, candidates.length - 1)].id, 2);
      }
      for (const provider of ['traditional', 'azure', 'aws', 'gcp']) {
        const summary = totals(root, provider);
        expect(summary.usableAddresses + summary.reservedAddresses).toBe(summary.totalAddresses);
      }
    }
  });
});

suite('leafRows', () => {
  it('produces one row per leaf with shares that sum to one', () => {
    const start = rootOf();
    const base = splitNode(start, start.id, 2);
    const root = splitNode(base, base.children[0].id, 4);
    const rows = leafRows(root, 'azure');

    expect(rows.map((row) => row.cidr)).toEqual([
      '10.0.0.0/27',
      '10.0.0.32/27',
      '10.0.0.64/27',
      '10.0.0.96/27',
      '10.0.0.128/25',
    ]);
    expect(rows.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1, 12);
    expect(rows[0].share).toBeCloseTo(32 / 256, 12);
    expect(rows.at(-1).share).toBeCloseTo(128 / 256, 12);
  });

  it('carries the provider verdict and merge target onto each row', () => {
    const start = rootOf('10.0.0.0/28');
    const root = splitNode(start, start.id, 4);
    const rows = leafRows(root, 'azure');
    expect(rows.every((row) => row.supported === false)).toBe(true);
    expect(rows.every((row) => row.mergeTargetId === root.id)).toBe(true);
    expect(rows[0].warnings.some((w) => w.level === 'error')).toBe(true);
  });

  it('gives the root itself a share of one when undivided', () => {
    const rows = leafRows(rootOf(), 'azure');
    expect(rows).toHaveLength(1);
    expect(rows[0].share).toBe(1);
    expect(rows[0].mergeTargetId).toBeNull();
  });

  it('matches the proposal VLSM example sizes', () => {
    const root = parseCidr('10.0.0.0/24');
    expect(root.prefix).toBe(24);
    const rows = leafRows(
      {
        ...rootOf(),
        children: [
          createNode({ name: 'Application', cidr: '10.0.0.0/25' }),
          createNode({ name: 'Backend', cidr: '10.0.0.128/26' }),
          createNode({ name: 'Management', cidr: '10.0.0.192/27' }),
          createNode({ name: 'Private endpoints', cidr: '10.0.0.224/28' }),
          createNode({ name: 'Unallocated', cidr: '10.0.0.240/28' }),
        ],
      },
      'azure',
    );
    expect(rows.map((row) => row.usableCount)).toEqual([123, 59, 27, 11, 11]);
  });
});
