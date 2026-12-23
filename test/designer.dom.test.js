// @vitest-environment jsdom
/**
 * End-to-end tests for the Phase 2 designer.
 *
 * Loads the real index.html and the real app.js, then drives the interface the
 * way a user does — clicking buttons and reading the rendered tables — so a
 * regression in the wiring fails here rather than in a browser.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, beforeEach, describe as suite, expect, it } from 'vitest';
import { deserializeDesign } from '../src/design-model.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let ui;

const $ = (selector) => document.querySelector(selector);
const rows = () => [...document.querySelectorAll('#subnet-body tr')];
const cidrs = () => rows().map((row) => row.children[1].textContent);
const totalsValues = () =>
  Object.fromEntries(
    [...document.querySelectorAll('#totals-strip > div')].map((entry) => [
      entry.querySelector('dt').textContent,
      entry.querySelector('dd').textContent,
    ]),
  );

/** Buttons in a leaf row: ÷2, ÷4, ÷8, Merge. */
const rowButton = (rowIndex, label) =>
  [...rows()[rowIndex].querySelectorAll('button')].find((b) => b.textContent === label);

const rootSplit = (factor) =>
  [...document.querySelectorAll('#root-split-buttons button')].find(
    (b) => b.textContent === `÷${factor}`,
  );

function setValue(element, value) {
  element.value = value;
  element.dispatchEvent(new window.Event('change', { bubbles: true }));
}

beforeAll(async () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  document.documentElement.innerHTML = html
    .replace(/^[\s\S]*?<html[^>]*>/i, '')
    .replace(/<\/html>[\s\S]*$/i, '');
  await import('../src/app.js');
  ui = {
    tabDesigner: $('#tab-designer'),
    tabCalculator: $('#tab-calculator'),
    cidr: $('#design-cidr'),
    provider: $('#design-provider'),
    name: $('#design-name'),
    undo: $('#undo-button'),
    redo: $('#redo-button'),
    reset: $('#reset-button'),
    exportButton: $('#export-button'),
    error: $('#design-error'),
  };
});

beforeEach(() => {
  ui.tabDesigner.click();
  ui.reset.click();
  setValue(ui.cidr, '10.0.0.0/24');
});

suite('view switching', () => {
  it('shows the designer and hides the calculator', () => {
    expect($('#view-designer').hidden).toBe(false);
    expect($('#view-calculator').hidden).toBe(true);
    expect(ui.tabDesigner.getAttribute('aria-selected')).toBe('true');

    ui.tabCalculator.click();
    expect($('#view-calculator').hidden).toBe(false);
    expect(ui.tabDesigner.getAttribute('aria-selected')).toBe('false');
    ui.tabDesigner.click();
  });

  it('carries the calculator range across with "Design this range"', () => {
    ui.tabCalculator.click();
    const input = $('#cidr-input');
    input.value = '192.168.4.0/22';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    $('#send-to-designer').click();

    expect($('#view-designer').hidden).toBe(false);
    expect(ui.cidr.value).toBe('192.168.4.0/22');
    expect(cidrs()).toEqual(['192.168.4.0/22']);
  });
});

suite('dividing and merging', () => {
  it('starts undivided, as a single row', () => {
    expect(cidrs()).toEqual(['10.0.0.0/24']);
    expect(totalsValues().Subnets).toBe('1');
  });

  it('divides the whole range from the toolbar', () => {
    rootSplit(4).click();
    expect(cidrs()).toEqual([
      '10.0.0.0/26',
      '10.0.0.64/26',
      '10.0.0.128/26',
      '10.0.0.192/26',
    ]);
  });

  it('divides one subnet again from its own row', () => {
    rootSplit(2).click();
    rowButton(0, '÷4').click();
    expect(cidrs()).toEqual([
      '10.0.0.0/27',
      '10.0.0.32/27',
      '10.0.0.64/27',
      '10.0.0.96/27',
      '10.0.0.128/25',
    ]);
  });

  it('merges a subnet back together with its siblings', () => {
    rootSplit(2).click();
    rowButton(0, '÷4').click();
    rowButton(0, 'Merge').click();
    expect(cidrs()).toEqual(['10.0.0.0/25', '10.0.0.128/25']);
  });

  it('disables Merge on the undivided whole range', () => {
    expect(rowButton(0, 'Merge').disabled).toBe(true);
    rootSplit(2).click();
    expect(rowButton(0, 'Merge').disabled).toBe(false);
  });

  it('disables a division the provider would reject and says why', () => {
    setValue(ui.cidr, '10.0.0.0/27'); // Azure floor is /29
    expect(rootSplit(4).disabled).toBe(false);
    expect(rootSplit(8).disabled).toBe(true);
    expect(rootSplit(8).getAttribute('title')).toMatch(/smaller than \/29/);
  });

  it('disables the root division buttons once the range is divided', () => {
    rootSplit(2).click();
    expect(rootSplit(2).disabled).toBe(true);
    expect($('#root-split-label').textContent).toMatch(/merge a subnet/);
  });
});

suite('live totals', () => {
  it('reports the reserved overhead that division costs', () => {
    rootSplit(4).click();
    const values = totalsValues();
    expect(values.Subnets).toBe('4');
    expect(values['Usable addresses']).toBe('236');
    expect(values['Reserved addresses']).toBe('20');
    expect(values['Reserved overhead']).toBe('+15');
    expect($('#overhead-note').textContent).toMatch(/15 extra reserved addresses on Azure/);
  });

  it('shows no overhead before the range is divided', () => {
    expect(totalsValues()['Reserved overhead']).toBe('0');
    expect($('#overhead-note').textContent).toMatch(/251 usable addresses/);
  });

  it('recalculates when the provider changes', () => {
    rootSplit(4).click();
    expect(totalsValues()['Usable addresses']).toBe('236');
    setValue(ui.provider, 'traditional');
    expect(totalsValues()['Usable addresses']).toBe('248');
    expect(totalsValues()['Reserved overhead']).toBe('+6');
  });

  it('warns when a provider change leaves subnets it cannot accept', () => {
    setValue(ui.cidr, '10.0.0.0/28');
    setValue(ui.provider, 'traditional');
    rootSplit(4).click(); // four /30 — fine traditionally, below Azure's floor
    expect(ui.error.hidden).toBe(true);
    setValue(ui.provider, 'azure');
    expect(ui.error.hidden).toBe(false);
    expect(ui.error.textContent).toMatch(/4 subnets are outside the sizes Azure supports/);
  });
});

suite('the distribution bar', () => {
  it('draws one segment per subnet with a legend', () => {
    rootSplit(4).click();
    expect(document.querySelectorAll('#distribution .segment')).toHaveLength(4);
    expect($('#distribution-legend').textContent).toContain('/26 × 4');
  });

  it('selects the matching table row when a segment is clicked', () => {
    rootSplit(2).click();
    document
      .querySelectorAll('#distribution .segment')[1]
      .dispatchEvent(new window.Event('click', { bubbles: true }));
    expect(rows()[1].classList.contains('is-selected')).toBe(true);
    expect(rows()[0].classList.contains('is-selected')).toBe(false);
  });
});

suite('undo and redo', () => {
  it('steps back and forward through divisions', () => {
    rootSplit(2).click();
    rowButton(0, '÷2').click();
    expect(cidrs()).toHaveLength(3);

    ui.undo.click();
    expect(cidrs()).toEqual(['10.0.0.0/25', '10.0.0.128/25']);
    ui.undo.click();
    expect(cidrs()).toEqual(['10.0.0.0/24']);
    expect(ui.undo.disabled).toBe(true);

    ui.redo.click();
    expect(cidrs()).toEqual(['10.0.0.0/25', '10.0.0.128/25']);
    ui.redo.click();
    expect(cidrs()).toHaveLength(3);
    expect(ui.redo.disabled).toBe(true);
  });

  it('starts with both buttons disabled', () => {
    expect(ui.undo.disabled).toBe(true);
    expect(ui.redo.disabled).toBe(true);
  });

  it('responds to Ctrl+Z and Ctrl+Y', () => {
    rootSplit(4).click();
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    expect(cidrs()).toEqual(['10.0.0.0/24']);
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true }));
    expect(cidrs()).toHaveLength(4);
  });

  it('discards the redo stack after a new division', () => {
    rootSplit(2).click();
    ui.undo.click();
    expect(ui.redo.disabled).toBe(false);
    rootSplit(4).click();
    expect(ui.redo.disabled).toBe(true);
  });
});

suite('naming', () => {
  it('renames a subnet from the table', () => {
    rootSplit(2).click();
    const field = rows()[0].querySelector('.name-input');
    setValue(field, 'Application');
    expect(rows()[0].querySelector('.name-input').value).toBe('Application');
    expect(cidrs()).toEqual(['10.0.0.0/25', '10.0.0.128/25']);
  });

  it('is undoable like any other edit', () => {
    rootSplit(2).click();
    setValue(rows()[0].querySelector('.name-input'), 'Application');
    ui.undo.click();
    expect(rows()[0].querySelector('.name-input').value).toBe('Subnet-1');
  });
});

suite('the parent range', () => {
  it('normalizes a host address to its network', () => {
    setValue(ui.cidr, '192.168.1.200/26');
    expect(cidrs()).toEqual(['192.168.1.192/26']);
  });

  it('reports an invalid range without losing the current design', () => {
    rootSplit(2).click();
    setValue(ui.cidr, '10.0.0.999/24');
    expect(ui.error.hidden).toBe(false);
    expect(ui.error.textContent).toMatch(/must be 0-255/);
    expect(cidrs()).toEqual(['10.0.0.0/25', '10.0.0.128/25']);
  });

  it('discards the division when the range genuinely changes', () => {
    rootSplit(4).click();
    setValue(ui.cidr, '172.16.0.0/20');
    expect(cidrs()).toEqual(['172.16.0.0/20']);
    expect(ui.undo.disabled).toBe(true); // a new document, not an undoable edit
  });
});

suite('persistence and export', () => {
  it('saves a valid design to local storage on every edit', () => {
    rootSplit(4).click();
    const saved = deserializeDesign(window.localStorage.getItem('subnetiq.design'));
    expect(saved.root.cidr).toBe('10.0.0.0/24');
    expect(saved.root.children).toHaveLength(4);
    expect(saved.provider).toBe('azure');
  });

  it('keeps the design name', () => {
    setValue(ui.name, 'Production landing zone');
    const saved = deserializeDesign(window.localStorage.getItem('subnetiq.design'));
    expect(saved.name).toBe('Production landing zone');
  });

  it('exports without throwing', () => {
    rootSplit(2).click();
    expect(() => ui.exportButton.click()).not.toThrow();
  });

  it('puts the design in the permalink', () => {
    setValue(ui.cidr, '172.16.0.0/20');
    const hash = decodeURIComponent(window.location.hash);
    expect(hash).toContain('view=designer');
    expect(hash).toContain('cidr=172.16.0.0/20');
    expect(hash).toContain('provider=azure');
  });
});
