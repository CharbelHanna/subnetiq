// @vitest-environment jsdom
/**
 * End-to-end smoke test for the Phase 1 interface.
 *
 * Loads the real index.html into jsdom and imports the real app.js, so a broken
 * element id or a renderer that stops matching the markup fails here rather than
 * in a browser. ES modules are cached per file, so app.js initialises once and
 * the tests below drive it through the input element.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe as suite, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let input;

function type(value) {
  input.value = value;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

const rowValues = () =>
  [...document.querySelectorAll('#comparison-body tr')].map((row) =>
    [...row.children].map((cell) => cell.textContent.trim()),
  );

beforeAll(async () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  document.documentElement.innerHTML = html
    .replace(/^[\s\S]*?<html[^>]*>/i, '')
    .replace(/<\/html>[\s\S]*$/i, '');
  await import('../src/app.js');
  input = document.getElementById('cidr-input');
});

suite('interface boot', () => {
  it('renders the default range without an error', () => {
    expect(input.value).toBe('10.0.0.0/24');
    expect(document.getElementById('error-banner').hidden).toBe(true);
    expect(document.getElementById('results').hidden).toBe(false);
  });

  it('fills the network summary', () => {
    const values = [...document.querySelectorAll('#summary-grid dd')].map((dd) => dd.textContent);
    expect(values).toContain('10.0.0.0');
    expect(values).toContain('255.255.255.0');
    expect(values).toContain('0.0.0.255');
    expect(values).toContain('256');
  });

  it('shows one comparison row per provider with the right usable counts', () => {
    const rows = rowValues();
    expect(rows).toHaveLength(4);
    expect(rows.map((cells) => cells[0])).toEqual([
      'Traditional IPv4',
      'Microsoft Azure',
      'Amazon Web Services',
      'Google Cloud',
    ]);
    expect(rows.map((cells) => cells[3])).toEqual(['254', '251', '251', '252']);
    expect(rows[1].slice(4, 6)).toEqual(['10.0.0.4', '10.0.0.254']);
  });

  it('renders a card per provider with its reserved addresses', () => {
    const cards = document.querySelectorAll('.provider-card');
    expect(cards).toHaveLength(4);
    const azure = cards[1];
    expect(azure.querySelectorAll('.reserved-list li')).toHaveLength(5);
    expect(azure.textContent).toContain('Default gateway');
  });
});

suite('live updates', () => {
  it('recalculates as the user types', () => {
    type('192.168.1.0/26');
    expect(rowValues().map((cells) => cells[3])).toEqual(['62', '59', '59', '60']);
  });

  it('reports an invalid address instead of rendering stale results', () => {
    type('10.0.0.999/24');
    const banner = document.getElementById('error-banner');
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toMatch(/must be 0-255/);
    expect(document.getElementById('results').hidden).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('tells the user when the input was snapped to the network boundary', () => {
    type('10.1.2.3/29');
    const banner = document.getElementById('normalize-banner');
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain('10.1.2.0/29');
    expect(rowValues().map((cells) => cells[3])).toEqual(['6', '3', '3', '4']);
  });

  it('marks a size the provider will reject', () => {
    type('10.0.0.0/30');
    const rows = rowValues();
    expect(rows[1].at(-1)).toBe('No'); // Azure: smallest is /29
    expect(rows[0].at(-1)).toBe('Yes'); // Traditional: no such limit
  });

  it('clears the results when the field is emptied', () => {
    type('   ');
    expect(document.getElementById('results').hidden).toBe(true);
    expect(document.getElementById('error-banner').hidden).toBe(true);
  });

  it('keeps the permalink hash in step with the input', () => {
    type('172.16.0.0/20');
    expect(decodeURIComponent(window.location.hash)).toBe('#cidr=172.16.0.0/20');
  });
});

suite('example chips', () => {
  it('loads a range when a chip is clicked', () => {
    document.querySelector('[data-example="172.16.0.0/28"]').click();
    expect(input.value).toBe('172.16.0.0/28');
    expect(rowValues().map((cells) => cells[3])).toEqual(['14', '11', '11', '12']);
  });
});

suite('theme toggle', () => {
  it('cycles auto to light to dark and back', () => {
    const toggle = document.getElementById('theme-toggle');
    const start = document.documentElement.getAttribute('data-theme');
    const order = ['auto', 'light', 'dark'];
    const next = (theme) => order[(order.indexOf(theme) + 1) % order.length];

    toggle.click();
    expect(document.documentElement.getAttribute('data-theme')).toBe(next(start));
    expect(toggle.textContent).toContain(next(start));

    toggle.click();
    toggle.click();
    expect(document.documentElement.getAttribute('data-theme')).toBe(start);
  });
});
