import { describe as suite, expect, it } from 'vitest';
import {
  DESIGN_SCHEMA_VERSION,
  createDesign,
  createNode,
  deserializeDesign,
  migrateDesign,
  serializeDesign,
  validateDesign,
  walk,
} from '../src/design-model.js';

function designWithChildren(children) {
  const design = createDesign({ name: 'Test', provider: 'azure', cidr: '10.0.0.0/24' });
  design.root.children = children;
  return design;
}

suite('createDesign', () => {
  it('produces a valid, current-version document', () => {
    const design = createDesign({ name: 'Hub', provider: 'azure', cidr: '10.0.0.0/16' });
    expect(design.schemaVersion).toBe(DESIGN_SCHEMA_VERSION);
    expect(design.root.cidr).toBe('10.0.0.0/16');
    expect(validateDesign(design)).toEqual({ valid: true, errors: [] });
  });

  it('normalizes the root to its network boundary', () => {
    expect(createDesign({ cidr: '10.0.0.77/24' }).root.cidr).toBe('10.0.0.0/24');
  });

  it('rejects an unknown provider up front', () => {
    expect(() => createDesign({ provider: 'oracle' })).toThrow(/Unknown provider/);
  });
});

suite('validateDesign', () => {
  it('accepts a correctly nested tree', () => {
    const design = designWithChildren([
      createNode({ name: 'App', cidr: '10.0.0.0/25' }),
      createNode({ name: 'Data', cidr: '10.0.0.128/25' }),
    ]);
    expect(validateDesign(design).valid).toBe(true);
  });

  it('rejects a child outside its parent', () => {
    const design = designWithChildren([
      createNode({ name: 'App', cidr: '10.0.0.0/25' }),
      createNode({ name: 'Stray', cidr: '10.9.9.0/25' }),
    ]);
    const { valid, errors } = validateDesign(design);
    expect(valid).toBe(false);
    expect(errors.some((e) => /not inside parent/.test(e.message))).toBe(true);
  });

  it('rejects overlapping siblings', () => {
    const design = designWithChildren([
      createNode({ name: 'A', cidr: '10.0.0.0/25' }),
      createNode({ name: 'B', cidr: '10.0.0.64/26' }),
    ]);
    const { valid, errors } = validateDesign(design);
    expect(valid).toBe(false);
    expect(errors.some((e) => /overlaps sibling/.test(e.message))).toBe(true);
  });

  it('rejects a cidr that is not on its network boundary', () => {
    const design = designWithChildren([]);
    design.root.cidr = '10.0.0.5/24';
    const { valid, errors } = validateDesign(design);
    expect(valid).toBe(false);
    expect(errors.some((e) => /network boundary/.test(e.message))).toBe(true);
  });

  it('rejects duplicate node ids', () => {
    const shared = createNode({ name: 'A', cidr: '10.0.0.0/25' });
    const clone = { ...createNode({ name: 'B', cidr: '10.0.0.128/25' }), id: shared.id };
    const { valid, errors } = validateDesign(designWithChildren([shared, clone]));
    expect(valid).toBe(false);
    expect(errors.some((e) => /Duplicate node id/.test(e.message))).toBe(true);
  });

  it('rejects a split node with a single child', () => {
    const design = designWithChildren([createNode({ name: 'Only', cidr: '10.0.0.0/25' })]);
    const { valid, errors } = validateDesign(design);
    expect(valid).toBe(false);
    expect(errors.some((e) => /at least two children/.test(e.message))).toBe(true);
  });

  it('reports every problem at once rather than the first', () => {
    const design = designWithChildren([
      createNode({ name: 'A', cidr: '10.9.9.0/25' }),
      createNode({ name: 'B', cidr: '10.8.8.0/25' }),
    ]);
    expect(validateDesign(design).errors.length).toBeGreaterThan(1);
  });

  it('rejects a non-object', () => {
    expect(validateDesign(null).valid).toBe(false);
    expect(validateDesign('10.0.0.0/24').valid).toBe(false);
  });
});

suite('serialization', () => {
  it('round-trips through JSON', () => {
    const design = designWithChildren([
      createNode({ name: 'App', cidr: '10.0.0.0/25' }),
      createNode({ name: 'Data', cidr: '10.0.0.128/25' }),
    ]);
    const restored = deserializeDesign(serializeDesign(design));
    expect(restored.root.children.map((child) => child.cidr)).toEqual([
      '10.0.0.0/25',
      '10.0.0.128/25',
    ]);
  });

  it('refuses an invalid document with a readable message', () => {
    expect(() => deserializeDesign('{ not json')).toThrow(/Not valid JSON/);
    expect(() => deserializeDesign(JSON.stringify({ schemaVersion: 1, root: {} }))).toThrow(
      /Invalid design/,
    );
  });

  it('refuses a document from a newer build instead of guessing', () => {
    expect(() => migrateDesign({ schemaVersion: 99 })).toThrow(/newer version of SubnetIQ/);
    expect(() => migrateDesign({ schemaVersion: 'one' })).toThrow(/Unrecognised schemaVersion/);
  });
});

suite('walk', () => {
  it('visits parents before children with the right depth', () => {
    const design = designWithChildren([
      createNode({
        name: 'App',
        cidr: '10.0.0.0/25',
        children: [
          createNode({ name: 'App-A', cidr: '10.0.0.0/26' }),
          createNode({ name: 'App-B', cidr: '10.0.0.64/26' }),
        ],
      }),
      createNode({ name: 'Data', cidr: '10.0.0.128/25' }),
    ]);
    expect(validateDesign(design).valid).toBe(true);

    const seen = [];
    walk(design.root, (node, depth) => seen.push([node.name, depth]));
    expect(seen).toEqual([
      ['', 0], // the root is the whole range; it carries no name of its own

      ['App', 1],
      ['App-A', 2],
      ['App-B', 2],
      ['Data', 1],
    ]);
  });
});
