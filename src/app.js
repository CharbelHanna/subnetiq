/**
 * app.js — DOM wiring and application state.
 *
 * Holds no CIDR maths and no cloud knowledge: it reads from cidr-engine.js and
 * cloud-rules.js and renders the result. Everything user-supplied goes into the
 * DOM through textContent, never innerHTML.
 */

import { CidrError, describe, formatCidr, parseCidr } from './cidr-engine.js';
import { evaluateAll } from './cloud-rules.js';

const DEFAULT_CIDR = '10.0.0.0/24';
const THEME_KEY = 'subnetiq.theme';
const THEMES = ['auto', 'light', 'dark'];

const el = {};

/* -------------------------------------------------------------------------- */
/* Small DOM helpers                                                           */
/* -------------------------------------------------------------------------- */

function node(tag, { className, text, attrs } = {}) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value !== null && value !== undefined) element.setAttribute(key, String(value));
    }
  }
  return element;
}

function clear(element) {
  while (element.firstChild) element.removeChild(element.firstChild);
}

const groupedNumber = new Intl.NumberFormat('en-GB');
const formatCount = (value) => groupedNumber.format(value);

/* -------------------------------------------------------------------------- */
/* Rendering                                                                   */
/* -------------------------------------------------------------------------- */

function renderSummary(summary) {
  const rows = [
    ['Network address', summary.networkText],
    ['Broadcast address', summary.broadcastText],
    ['Subnet mask', summary.maskText],
    ['Wildcard mask', summary.wildcardText],
    ['Prefix length', `/${summary.prefix}`],
    ['Total addresses', formatCount(summary.totalAddresses)],
  ];
  clear(el.summaryGrid);
  for (const [label, value] of rows) {
    const wrapper = node('div');
    wrapper.append(node('dt', { text: label }), node('dd', { text: value }));
    el.summaryGrid.append(wrapper);
  }
}

function renderComparison(evaluations) {
  clear(el.comparisonBody);
  for (const result of evaluations) {
    const row = node('tr');
    if (!result.supported) row.classList.add('unsupported');

    const nameCell = node('th', { attrs: { scope: 'row' } });
    const nameWrap = node('span', { className: 'provider-name' });
    const swatch = node('span', { className: 'swatch', attrs: { 'aria-hidden': 'true' } });
    swatch.style.background = result.provider.accent;
    nameWrap.append(swatch, node('span', { text: result.provider.name }));
    nameCell.append(nameWrap);

    const supported = node('td');
    supported.append(
      node('span', {
        className: result.supported ? 'status-yes' : 'status-no',
        text: result.supported ? 'Yes' : 'No',
      }),
    );

    row.append(
      nameCell,
      node('td', { className: 'numeric', text: formatCount(result.totalAddresses) }),
      node('td', { className: 'numeric', text: formatCount(result.reservedCount) }),
      node('td', { className: 'numeric usable-cell', text: formatCount(result.usableCount) }),
      node('td', { className: 'mono', text: result.firstUsableText ?? '—' }),
      node('td', { className: 'mono', text: result.lastUsableText ?? '—' }),
      supported,
    );
    el.comparisonBody.append(row);
  }
}

function renderProviderCards(evaluations) {
  clear(el.providerCards);
  for (const result of evaluations) {
    const { provider } = result;
    const card = node('article', { className: 'provider-card' });
    card.style.setProperty('--card-accent', provider.accent);

    const heading = node('h3', { text: `${provider.name} ` });
    const verified = provider.verification.status === 'verified';
    heading.append(
      node('span', {
        className: `badge ${verified ? 'badge-verified' : 'badge-unverified'}`,
        text: verified ? 'verified' : 'unverified',
      }),
    );
    card.append(heading);

    card.append(
      node('p', {
        className: 'help',
        text: `Reserves ${result.reservedCount} per subnet · supports /${provider.prefixRange.min} to /${provider.prefixRange.max}`,
      }),
    );

    const list = node('ul', { className: 'reserved-list' });
    if (result.reservedAddresses.length === 0) {
      list.append(node('li', { text: 'Block is too small to show reserved addresses.' }));
    } else {
      for (const entry of result.reservedAddresses) {
        const item = node('li');
        item.append(
          node('span', { className: 'addr', text: entry.text }),
          node('span', { className: 'purpose', text: entry.purpose }),
        );
        list.append(item);
      }
    }
    card.append(list);

    for (const warning of result.warnings) {
      card.append(node('p', { className: `card-warning level-${warning.level}`, text: warning.message }));
    }

    if (provider.notes.length > 0) {
      const notes = node('ul', { className: 'note-list' });
      for (const text of provider.notes) notes.append(node('li', { text }));
      card.append(notes);
    }

    const link = node('a', {
      text: verified
        ? `Source: ${provider.verification.source}`
        : `Verify against: ${provider.verification.source}`,
      attrs: { href: provider.verification.url, target: '_blank', rel: 'noopener noreferrer' },
    });
    card.append(link);

    el.providerCards.append(card);
  }
}

function renderFootnote() {
  const unverified = evaluateAll(parseCidr('10.0.0.0/24'))
    .map((result) => result.provider)
    .filter((provider) => provider.verification.status !== 'verified')
    .map((provider) => provider.shortName);
  el.footnote.textContent =
    unverified.length === 0
      ? 'All provider rules have been checked against first-party documentation.'
      : `Pending verification against first-party documentation: ${unverified.join(', ')}. Do not rely on these figures for production sizing yet.`;
}

/* -------------------------------------------------------------------------- */
/* State                                                                       */
/* -------------------------------------------------------------------------- */

function showError(message) {
  el.errorBanner.textContent = message;
  el.errorBanner.hidden = false;
  el.normalizeBanner.hidden = true;
  el.results.hidden = true;
  el.input.setAttribute('aria-invalid', 'true');
}

function clearError() {
  el.errorBanner.hidden = true;
  el.input.setAttribute('aria-invalid', 'false');
}

function update({ pushHash = true } = {}) {
  const raw = el.input.value;
  if (raw.trim() === '') {
    clearError();
    el.normalizeBanner.hidden = true;
    el.results.hidden = true;
    return;
  }

  let cidr;
  try {
    cidr = parseCidr(raw);
  } catch (error) {
    showError(error instanceof CidrError ? error.message : String(error));
    return;
  }

  clearError();
  const summary = describe(cidr);

  if (summary.wasNormalized) {
    el.normalizeBanner.textContent = `${formatCidr(cidr)} is a host address inside ${summary.text}. Results are shown for the network ${summary.text}.`;
    el.normalizeBanner.hidden = false;
  } else {
    el.normalizeBanner.hidden = true;
  }

  renderSummary(summary);
  const evaluations = evaluateAll(cidr);
  renderComparison(evaluations);
  renderProviderCards(evaluations);
  el.results.hidden = false;

  if (pushHash) {
    const hash = `#cidr=${encodeURIComponent(summary.text)}`;
    if (window.location.hash !== hash) {
      window.history.replaceState(null, '', hash);
    }
  }
}

function readCidrFromHash() {
  const hash = window.location.hash.replace(/^#/, '');
  if (hash === '') return null;
  const params = new URLSearchParams(hash);
  const value = params.get('cidr');
  return value && value.trim() !== '' ? value : null;
}

/* -------------------------------------------------------------------------- */
/* Theme                                                                       */
/* -------------------------------------------------------------------------- */

function readStoredTheme() {
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    return THEMES.includes(stored) ? stored : 'auto';
  } catch {
    return 'auto'; // private browsing / storage disabled
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  el.themeToggle.textContent = `Theme: ${theme}`;
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* storage unavailable — the in-page setting still applies */
  }
}

/* -------------------------------------------------------------------------- */
/* Boot                                                                        */
/* -------------------------------------------------------------------------- */

function init() {
  el.input = document.getElementById('cidr-input');
  el.form = document.getElementById('cidr-form');
  el.errorBanner = document.getElementById('error-banner');
  el.normalizeBanner = document.getElementById('normalize-banner');
  el.results = document.getElementById('results');
  el.summaryGrid = document.getElementById('summary-grid');
  el.comparisonBody = document.getElementById('comparison-body');
  el.providerCards = document.getElementById('provider-cards');
  el.themeToggle = document.getElementById('theme-toggle');
  el.footnote = document.getElementById('verification-footnote');

  applyTheme(readStoredTheme());
  renderFootnote();

  el.input.value = readCidrFromHash() ?? DEFAULT_CIDR;
  update({ pushHash: false });

  el.input.addEventListener('input', () => update());
  el.form.addEventListener('submit', (event) => {
    event.preventDefault();
    update();
  });

  for (const chip of document.querySelectorAll('[data-example]')) {
    chip.addEventListener('click', () => {
      el.input.value = chip.dataset.example;
      el.input.focus();
      update();
    });
  }

  el.themeToggle.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') ?? 'auto';
    applyTheme(THEMES[(THEMES.indexOf(current) + 1) % THEMES.length]);
  });

  window.addEventListener('hashchange', () => {
    const fromHash = readCidrFromHash();
    if (fromHash !== null && fromHash !== el.input.value) {
      el.input.value = fromHash;
      update({ pushHash: false });
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
