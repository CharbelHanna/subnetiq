// @vitest-environment jsdom
import { beforeEach, describe as suite, expect, it } from 'vitest';
import { createDesign } from '../src/design-model.js';
import { leafRows, splitNode } from '../src/subnet-engine.js';
import {
  RAMP_STEPS,
  attachTooltip,
  fitLabel,
  rampIndexByPrefix,
  renderDistribution,
  renderLegend,
} from '../src/visualization.js';
import { renameNode } from '../src/subnet-engine.js';

const WIDTH = 1000;

function rowsFor(cidr, splits) {
  let root = createDesign({ cidr, provider: 'azure' }).root;
  for (const [index, factor] of splits.entries()) {
    const target = index === 0 ? root : root.children[0];
    root = splitNode(root, target.id, factor);
  }
  return leafRows(root, 'azure');
}

let container;

beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement('div');
  container.className = 'distribution-wrap';
  document.body.append(container);
});

suite('rampIndexByPrefix', () => {
  it('gives the largest block the first step', () => {
    const rows = rowsFor('10.0.0.0/24', [2, 4]);
    const ramp = rampIndexByPrefix(rows);
    expect(ramp.get(25)).toBe(0); // the undivided half — largest block
    expect(ramp.get(27)).toBe(1);
  });

  it('clamps beyond the last step rather than inventing a colour', () => {
    const rows = [20, 21, 22, 23, 24, 25, 26].map((prefix) => ({ prefix }));
    const ramp = rampIndexByPrefix(rows);
    expect(ramp.get(20)).toBe(0);
    expect(ramp.get(24)).toBe(RAMP_STEPS - 1);
    expect(ramp.get(26)).toBe(RAMP_STEPS - 1);
    expect(Math.max(...ramp.values())).toBeLessThan(RAMP_STEPS);
  });
});

suite('renderDistribution', () => {
  it('draws one segment per subnet, in address order', () => {
    renderDistribution(container, rowsFor('10.0.0.0/24', [4]), { width: WIDTH });
    const segments = container.querySelectorAll('.segment');
    expect(segments).toHaveLength(4);
    expect([...segments].map((s) => s.dataset.id)).toHaveLength(4);
  });

  it('sizes segments in proportion to their share of the range', () => {
    const rows = rowsFor('10.0.0.0/24', [2, 4]); // one /25 plus four /27
    renderDistribution(container, rows, { width: WIDTH });
    const widths = [...container.querySelectorAll('.segment-fill')].map((rect) =>
      Number(rect.getAttribute('width')),
    );
    // Four /27 at 1/8, then a /25 at 1/2. Each internal boundary costs a 2px
    // surface gap (1px from each neighbour); the outer ends keep their full width.
    expect(widths[0]).toBeCloseTo(WIDTH / 8 - 1, 6); // first: no inset on the left
    for (const width of widths.slice(1, 4)) expect(width).toBeCloseTo(WIDTH / 8 - 2, 6);
    expect(widths.at(-1)).toBeCloseTo(WIDTH / 2 - 1, 6); // last: no inset on the right
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(WIDTH - 2 * (rows.length - 1), 6);
  });

  it('leaves no gap at the right-hand end however uneven the division', () => {
    const rows = rowsFor('10.0.0.0/22', [8, 8]);
    renderDistribution(container, rows, { width: WIDTH });
    const last = [...container.querySelectorAll('.segment-fill')].at(-1);
    const right = Number(last.getAttribute('x')) + Number(last.getAttribute('width'));
    expect(right).toBeCloseTo(WIDTH, 6);
  });

  it('colours by size from the ramp, not by identity', () => {
    renderDistribution(container, rowsFor('10.0.0.0/24', [2, 4]), { width: WIDTH });
    const fills = [...container.querySelectorAll('.segment-fill')].map((rect) =>
      rect.getAttribute('fill'),
    );
    // Four equal /27 share one step; the larger /25 takes the first step.
    expect(new Set(fills).size).toBe(2);
    expect(fills.at(-1)).toBe('var(--viz-step-1)');
    expect(fills[0]).toBe('var(--viz-step-2)');
  });

  it('marks an unsupported subnet with the status colour and a glyph', () => {
    const rows = rowsFor('10.0.0.0/28', []).map((row) => ({ ...row, supported: false }));
    renderDistribution(container, rows, { width: WIDTH });
    const rect = container.querySelector('.segment-fill');
    expect(rect.getAttribute('fill')).toBe('var(--viz-critical)');
    expect(rect.classList.contains('segment-unsupported')).toBe(true);
    expect(container.querySelector('.segment-glyph').textContent).toBe('!');
  });

  it('labels wide segments and leaves narrow ones to the table', () => {
    renderDistribution(container, rowsFor('10.0.0.0/24', [32]), { width: 300 });
    // 32 segments across 300px is ~9px each — too narrow for any label.
    expect(container.querySelectorAll('.segment-label')).toHaveLength(0);

    renderDistribution(container, rowsFor('10.0.0.0/24', [2]), { width: WIDTH });
    const labels = [...container.querySelectorAll('.segment-label')].map((t) => t.textContent);
    expect(labels).toEqual(['Subnet-1', 'Subnet-2']);
    expect([...container.querySelectorAll('.segment-sublabel')].map((t) => t.textContent)).toEqual([
      '/25',
      '/25',
    ]);
  });

  it('truncates a name that would overrun its segment', () => {
    // SVG text neither wraps nor clips to its own segment, so an untruncated
    // name would be drawn straight across its neighbours.
    let root = createDesign({ cidr: '10.0.0.0/24', provider: 'azure' }).root;
    root = splitNode(root, root.id, 2);
    root = renameNode(root, root.children[0].id, 'Production landing zone application tier');
    renderDistribution(container, leafRows(root, 'azure'), { width: 400 });

    const label = container.querySelector('.segment-label').textContent;
    expect(label.endsWith('…')).toBe(true);
    expect(label.length).toBeLessThan('Production landing zone application tier'.length);
    expect(label.length * 6.6).toBeLessThan(200);
  });

  it('fits a label to the space available', () => {
    expect(fitLabel('Application', 400)).toBe('Application');
    expect(fitLabel('Application', 60)).toBe('Applic…'); // 7 characters fit at 60px
    expect(fitLabel('Application', 20)).toBe(''); // no room at all
  });

  it('describes itself for assistive technology and points at the table', () => {
    renderDistribution(container, rowsFor('10.0.0.0/24', [4]), { width: WIDTH });
    const svg = container.querySelector('svg');
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toMatch(/4 subnets/);
    expect(svg.getAttribute('aria-label')).toMatch(/table below/);
  });

  it('outlines the selected segment and reports clicks', () => {
    const rows = rowsFor('10.0.0.0/24', [2]);
    const clicked = [];
    renderDistribution(container, rows, {
      width: WIDTH,
      selectedId: rows[1].id,
      onSelect: (id) => clicked.push(id),
    });
    expect(container.querySelectorAll('.segment-selected')).toHaveLength(1);
    container.querySelector('.segment').dispatchEvent(new window.Event('click', { bubbles: true }));
    expect(clicked).toEqual([rows[0].id]);
  });

  it('replaces the previous render rather than appending to it', () => {
    renderDistribution(container, rowsFor('10.0.0.0/24', [4]), { width: WIDTH });
    renderDistribution(container, rowsFor('10.0.0.0/24', [2]), { width: WIDTH });
    expect(container.querySelectorAll('svg')).toHaveLength(1);
    expect(container.querySelectorAll('.segment')).toHaveLength(2);
  });

  it('renders nothing for an empty design', () => {
    renderDistribution(container, [], { width: WIDTH });
    expect(container.children).toHaveLength(0);
  });
});

suite('renderLegend', () => {
  it('lists each size present with a count', () => {
    renderLegend(container, rowsFor('10.0.0.0/24', [2, 4]));
    const items = [...container.querySelectorAll('.viz-legend li')].map((li) => li.textContent);
    expect(items).toEqual(['/25 × 1', '/27 × 4']);
  });

  it('adds a status chip with a glyph when a subnet is unsupported', () => {
    const rows = rowsFor('10.0.0.0/24', [2]).map((row, index) =>
      index === 0 ? { ...row, supported: false } : row,
    );
    renderLegend(container, rows);
    const critical = container.querySelector('.legend-swatch-critical');
    expect(critical).not.toBeNull();
    expect(critical.textContent).toBe('!');
    expect(container.textContent).toContain('Unsupported × 1');
  });
});

suite('attachTooltip', () => {
  it('shows subnet detail on hover and hides it on leave', () => {
    const rows = rowsFor('10.0.0.0/24', [2]);
    renderDistribution(container, rows, { width: WIDTH });
    attachTooltip(container, rows);

    const tip = container.querySelector('.viz-tooltip');
    expect(tip.hidden).toBe(true);

    const segment = container.querySelector('.segment');
    segment.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 40 }));
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toContain('10.0.0.0/25');
    expect(tip.textContent).toContain('128 addresses');
    expect(tip.textContent).toContain('123 usable, 5 reserved');

    container.dispatchEvent(new window.MouseEvent('mouseleave', { bubbles: false }));
    expect(tip.hidden).toBe(true);
  });

  it('removes its listeners and element when detached', () => {
    const rows = rowsFor('10.0.0.0/24', [2]);
    renderDistribution(container, rows, { width: WIDTH });
    const detach = attachTooltip(container, rows);
    detach();
    expect(container.querySelector('.viz-tooltip')).toBeNull();
  });
});
