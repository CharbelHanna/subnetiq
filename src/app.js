/**
 * app.js — DOM wiring and application state.
 *
 * Holds no CIDR maths and no cloud knowledge: it reads from cidr-engine.js,
 * cloud-rules.js and subnet-engine.js and renders the result. Everything
 * user-supplied goes into the DOM through textContent, never innerHTML.
 *
 * Designer state is a history of immutable design documents (see history.js),
 * so undo/redo is a cursor move rather than a set of inverse operations.
 */

import { CidrError, describe, formatCidr, parseCidr } from './cidr-engine.js';
import { PROVIDERS, evaluateAll } from './cloud-rules.js';
import { createDesign, deserializeDesign, serializeDesign } from './design-model.js';
import { SPLIT_FACTORS, collapseNode, findNode, findOverlaps, leafRows, renameNode, setRootCidr, splitBlockReason, splitNode, totals } from './subnet-engine.js';
import { canRedo, canUndo, createHistory, push, redo, undo } from './history.js';
import { attachTooltip, renderDistribution, renderLegend } from './visualization.js';

const DEFAULT_CIDR = '10.0.0.0/24';
const DEFAULT_DESIGN_CIDR = '10.0.0.0/16';
const THEME_KEY = 'subnetiq.theme';
const DESIGN_KEY = 'subnetiq.design';
const THEMES = ['auto', 'light', 'dark'];

const el = {};

const state = {
  view: 'calculator',
  history: null,
  selectedId: null,
  detachTooltip: null,
};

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

function defineList(container, entries) {
  clear(container);
  for (const [label, value, modifier] of entries) {
    const wrapper = node('div');
    const dd = node('dd', { text: value });
    if (modifier) dd.classList.add(modifier);
    wrapper.append(node('dt', { text: label }), dd);
    container.append(wrapper);
  }
}

const groupedNumber = new Intl.NumberFormat('en-GB');
const formatCount = (value) => groupedNumber.format(value);

/* -------------------------------------------------------------------------- */
/* Calculator                                                                  */
/* -------------------------------------------------------------------------- */

function renderSummary(summary) {
  defineList(el.summaryGrid, [
    ['Network address', summary.networkText],
    ['Broadcast address', summary.broadcastText],
    ['Subnet mask', summary.maskText],
    ['Wildcard mask', summary.wildcardText],
    ['Prefix length', `/${summary.prefix}`],
    ['Total addresses', formatCount(summary.totalAddresses)],
  ]);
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

    card.append(
      node('a', {
        text: verified
          ? `Source: ${provider.verification.source}`
          : `Verify against: ${provider.verification.source}`,
        attrs: { href: provider.verification.url, target: '_blank', rel: 'noopener noreferrer' },
      }),
    );

    el.providerCards.append(card);
  }
}

function renderFootnote() {
  const unverified = PROVIDERS.filter((provider) => provider.verification.status !== 'verified').map(
    (provider) => provider.shortName,
  );
  el.footnote.textContent =
    unverified.length === 0
      ? 'All provider rules have been checked against first-party documentation.'
      : `Pending verification against first-party documentation: ${unverified.join(', ')}. Do not rely on these figures for production sizing yet.`;
}

function showCalculatorError(message) {
  el.errorBanner.textContent = message;
  el.errorBanner.hidden = false;
  el.normalizeBanner.hidden = true;
  el.results.hidden = true;
  el.input.setAttribute('aria-invalid', 'true');
}

function updateCalculator({ pushHash = true } = {}) {
  const raw = el.input.value;
  if (raw.trim() === '') {
    el.errorBanner.hidden = true;
    el.input.setAttribute('aria-invalid', 'false');
    el.normalizeBanner.hidden = true;
    el.results.hidden = true;
    return;
  }

  let cidr;
  try {
    cidr = parseCidr(raw);
  } catch (error) {
    showCalculatorError(error instanceof CidrError ? error.message : String(error));
    return;
  }

  el.errorBanner.hidden = true;
  el.input.setAttribute('aria-invalid', 'false');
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

  if (pushHash) writeHash();
}

/* -------------------------------------------------------------------------- */
/* Designer                                                                    */
/* -------------------------------------------------------------------------- */

const currentDesign = () => state.history.present;

/** Record a new design snapshot: history step, persistence, re-render. */
function commit(next) {
  state.history = push(state.history, next);
  persistDesign();
  renderDesigner();
}

/** Replace the design and clear history — for loading or changing the root. */
function replaceDesign(next) {
  state.history = createHistory(next);
  state.selectedId = null;
  persistDesign();
  renderDesigner();
}

function persistDesign() {
  try {
    window.localStorage.setItem(DESIGN_KEY, serializeDesign(currentDesign()));
  } catch {
    /* storage unavailable — the design still lives in memory for this session */
  }
}

function restoreDesign() {
  try {
    const saved = window.localStorage.getItem(DESIGN_KEY);
    if (saved !== null) return deserializeDesign(saved);
  } catch {
    /* unreadable or from an incompatible build — fall back to a fresh design */
  }
  return createDesign({ name: 'Untitled design', provider: 'azure', cidr: DEFAULT_DESIGN_CIDR });
}

function showDesignError(message) {
  el.designError.textContent = message;
  el.designError.hidden = false;
}

function clearDesignError() {
  el.designError.hidden = true;
}

/** Apply an engine operation, surfacing a refusal instead of throwing at the user. */
function applyOperation(operation) {
  try {
    clearDesignError();
    commit(operation());
  } catch (error) {
    showDesignError(error instanceof CidrError ? error.message : String(error));
  }
}

function renderRootSplitButtons(design, rows) {
  clear(el.rootSplitButtons);
  for (const factor of SPLIT_FACTORS) {
    const reason = splitBlockReason(design.root, factor, design.provider);
    const button = node('button', {
      className: 'mini-button',
      text: `÷${factor}`,
      attrs: { type: 'button', title: reason ?? `Divide into ${factor} equal subnets` },
    });
    button.disabled = reason !== null;
    button.addEventListener('click', () => applyOperation(() => ({
      ...design,
      root: splitNode(design.root, design.root.id, factor, design.provider),
    })));
    el.rootSplitButtons.append(button);
  }
  el.rootSplitLabel.textContent =
    rows.length > 1 ? 'The range is divided; merge a subnet to change it:' : 'Divide the whole range:';
}

function renderTotals(design) {
  const summary = totals(design.root, design.provider);
  defineList(el.totalsStrip, [
    ['Subnets', formatCount(summary.subnetCount)],
    ['Usable addresses', formatCount(summary.usableAddresses)],
    ['Reserved addresses', formatCount(summary.reservedAddresses)],
    [
      'Reserved overhead',
      summary.reservedOverhead === 0 ? '0' : `+${formatCount(summary.reservedOverhead)}`,
      summary.reservedOverhead > 0 ? 'warn' : null,
    ],
  ]);

  const { shortName } = summary.provider;
  el.overheadNote.textContent =
    summary.reservedOverhead === 0
      ? `Undivided, ${design.root.cidr} gives ${formatCount(summary.usableIfUndivided)} usable addresses on ${shortName}.`
      : `Dividing ${design.root.cidr} into ${summary.subnetCount} subnets costs ${formatCount(summary.reservedOverhead)} extra reserved addresses on ${shortName} — ${formatCount(summary.reservedAddresses)} instead of ${formatCount(summary.reservedAddresses - summary.reservedOverhead)}. Usable capacity falls from ${formatCount(summary.usableIfUndivided)} to ${formatCount(summary.usableAddresses)}.`;

  return summary;
}

function renderSubnetTable(design, rows) {
  clear(el.subnetBody);
  for (const row of rows) {
    const tr = node('tr');
    if (row.id === state.selectedId) tr.classList.add('is-selected');
    if (!row.supported) tr.classList.add('unsupported');

    const nameCell = node('td');
    const nameInput = node('input', {
      className: 'name-input',
      attrs: { type: 'text', value: row.name, 'aria-label': `Name for ${row.cidr}`, spellcheck: 'false' },
    });
    nameInput.value = row.name;
    nameInput.addEventListener('change', () => {
      applyOperation(() => ({ ...design, root: renameNode(design.root, row.id, nameInput.value) }));
    });
    nameCell.append(nameInput);

    const actions = node('td');
    const group = node('div', { className: 'row-actions' });
    for (const factor of [2, 4, 8]) {
      const reason = splitBlockReason(row.node, factor, design.provider);
      const button = node('button', {
        className: 'mini-button',
        text: `÷${factor}`,
        attrs: { type: 'button', title: reason ?? `Divide ${row.cidr} into ${factor}` },
      });
      button.disabled = reason !== null;
      button.addEventListener('click', () => applyOperation(() => ({
        ...design,
        root: splitNode(design.root, row.id, factor, design.provider),
      })));
      group.append(button);
    }
    const mergeButton = node('button', {
      className: 'mini-button',
      text: 'Merge',
      attrs: {
        type: 'button',
        title:
          row.mergeTargetId === null
            ? 'This is the whole range; there is nothing to merge into.'
            : 'Merge this subnet back together with its siblings',
      },
    });
    mergeButton.disabled = row.mergeTargetId === null;
    mergeButton.addEventListener('click', () => applyOperation(() => ({
      ...design,
      root: collapseNode(design.root, row.mergeTargetId),
    })));
    group.append(mergeButton);
    actions.append(group);

    tr.append(
      nameCell,
      node('td', { className: 'mono', text: row.cidr }),
      node('td', { className: 'numeric', text: formatCount(row.totalAddresses) }),
      node('td', { className: 'numeric usable-cell', text: formatCount(row.usableCount) }),
      node('td', { className: 'numeric', text: formatCount(row.reservedCount) }),
      node('td', {
        className: 'mono',
        text: row.firstUsableText === null ? '—' : `${row.firstUsableText} – ${row.lastUsableText}`,
      }),
      actions,
    );
    tr.addEventListener('click', (event) => {
      if (event.target.closest('button, input') === null) selectSubnet(row.id);
    });
    el.subnetBody.append(tr);
  }
}

function selectSubnet(id) {
  state.selectedId = state.selectedId === id ? null : id;
  renderDesigner();
}

function renderDesigner() {
  const design = currentDesign();
  const rows = leafRows(design.root, design.provider);

  if (document.activeElement !== el.designCidr) el.designCidr.value = design.root.cidr;
  if (document.activeElement !== el.designName) el.designName.value = design.name;
  el.designProvider.value = design.provider;

  renderRootSplitButtons(design, rows);
  const summary = renderTotals(design);
  renderSubnetTable(design, rows);

  if (state.detachTooltip !== null) {
    state.detachTooltip();
    state.detachTooltip = null;
  }
  renderDistribution(el.distribution, rows, {
    selectedId: state.selectedId,
    onSelect: selectSubnet,
  });
  renderLegend(el.distributionLegend, rows);
  state.detachTooltip = attachTooltip(el.distribution, rows);

  el.undoButton.disabled = !canUndo(state.history);
  el.redoButton.disabled = !canRedo(state.history);

  const conflicts = findOverlaps(design.root);
  if (conflicts.length > 0) {
    el.overlapWarning.textContent = `Overlapping subnets: ${conflicts
      .map((pair) => `${pair.a.cidr} and ${pair.b.cidr}`)
      .join('; ')}. Peering or routing between these networks will fail.`;
    el.overlapWarning.hidden = false;
  } else {
    el.overlapWarning.hidden = true;
  }

  if (summary.unsupportedCount > 0) {
    showDesignError(
      `${summary.unsupportedCount} subnet${summary.unsupportedCount === 1 ? '' : 's'} ${summary.unsupportedCount === 1 ? 'is' : 'are'} outside the sizes ${summary.provider.shortName} supports (/${summary.provider.prefixRange.min} to /${summary.provider.prefixRange.max}).`,
    );
  }

  writeHash();
}

function exportDesign() {
  const text = serializeDesign(currentDesign());
  const name = `${(currentDesign().name || 'subnetiq-design').replace(/[^\w.-]+/g, '-').toLowerCase()}.json`;
  if (typeof URL.createObjectURL !== 'function') return text;
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = node('a', { attrs: { href: url, download: name } });
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return text;
}

/* -------------------------------------------------------------------------- */
/* Views and permalink                                                         */
/* -------------------------------------------------------------------------- */

function setView(view) {
  state.view = view;
  const isCalculator = view === 'calculator';
  el.viewCalculator.hidden = !isCalculator;
  el.viewDesigner.hidden = isCalculator;
  el.tabCalculator.setAttribute('aria-selected', String(isCalculator));
  el.tabDesigner.setAttribute('aria-selected', String(!isCalculator));
  if (!isCalculator) renderDesigner();
  writeHash();
}

function writeHash() {
  const params = new URLSearchParams();
  if (state.view === 'designer') {
    params.set('view', 'designer');
    params.set('cidr', currentDesign().root.cidr);
    params.set('provider', currentDesign().provider);
  } else {
    const raw = el.input.value.trim();
    if (raw === '') return;
    try {
      params.set('cidr', describe(parseCidr(raw)).text);
    } catch {
      return; // mid-typing; leave the last good permalink alone
    }
  }
  const hash = `#${params.toString()}`;
  if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
}

function readHash() {
  const raw = window.location.hash.replace(/^#/, '');
  if (raw === '') return { cidr: null, view: null, provider: null };
  const params = new URLSearchParams(raw);
  return {
    cidr: params.get('cidr'),
    view: params.get('view'),
    provider: params.get('provider'),
  };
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

function cacheElements() {
  const ids = {
    input: 'cidr-input',
    form: 'cidr-form',
    errorBanner: 'error-banner',
    normalizeBanner: 'normalize-banner',
    results: 'results',
    summaryGrid: 'summary-grid',
    comparisonBody: 'comparison-body',
    providerCards: 'provider-cards',
    themeToggle: 'theme-toggle',
    footnote: 'verification-footnote',
    tabCalculator: 'tab-calculator',
    tabDesigner: 'tab-designer',
    viewCalculator: 'view-calculator',
    viewDesigner: 'view-designer',
    sendToDesigner: 'send-to-designer',
    designCidr: 'design-cidr',
    designProvider: 'design-provider',
    designName: 'design-name',
    designError: 'design-error',
    undoButton: 'undo-button',
    redoButton: 'redo-button',
    rootSplitButtons: 'root-split-buttons',
    rootSplitLabel: 'root-split-label',
    resetButton: 'reset-button',
    exportButton: 'export-button',
    totalsStrip: 'totals-strip',
    overheadNote: 'overhead-note',
    distribution: 'distribution',
    distributionLegend: 'distribution-legend',
    subnetBody: 'subnet-body',
    overlapWarning: 'overlap-warning',
  };
  for (const [key, id] of Object.entries(ids)) {
    const found = document.getElementById(id);
    if (found === null) throw new Error(`Missing element #${id} in index.html`);
    el[key] = found;
  }
}

function wireCalculator() {
  el.input.addEventListener('input', () => updateCalculator());
  el.form.addEventListener('submit', (event) => {
    event.preventDefault();
    updateCalculator();
  });
  for (const chip of document.querySelectorAll('[data-example]')) {
    chip.addEventListener('click', () => {
      el.input.value = chip.dataset.example;
      el.input.focus();
      updateCalculator();
    });
  }
  el.sendToDesigner.addEventListener('click', () => {
    try {
      const text = describe(parseCidr(el.input.value)).text;
      replaceDesign({ ...currentDesign(), root: setRootCidr(currentDesign().root, text) });
      setView('designer');
    } catch (error) {
      showCalculatorError(error instanceof CidrError ? error.message : String(error));
    }
  });
}

function wireDesigner() {
  for (const provider of PROVIDERS) {
    el.designProvider.append(node('option', { text: provider.name, attrs: { value: provider.id } }));
  }

  el.designProvider.addEventListener('change', () => {
    commit({ ...currentDesign(), provider: el.designProvider.value });
  });

  el.designName.addEventListener('change', () => {
    commit({ ...currentDesign(), name: el.designName.value.trim() || 'Untitled design' });
  });

  el.designCidr.addEventListener('change', () => {
    const design = currentDesign();
    try {
      const next = setRootCidr(design.root, el.designCidr.value);
      el.designCidr.setAttribute('aria-invalid', 'false');
      clearDesignError();
      if (next.cidr === design.root.cidr) {
        el.designCidr.value = design.root.cidr;
        return;
      }
      replaceDesign({ ...design, root: next });
    } catch (error) {
      el.designCidr.setAttribute('aria-invalid', 'true');
      showDesignError(error instanceof CidrError ? error.message : String(error));
    }
  });

  el.undoButton.addEventListener('click', () => {
    state.history = undo(state.history);
    persistDesign();
    renderDesigner();
  });
  el.redoButton.addEventListener('click', () => {
    state.history = redo(state.history);
    persistDesign();
    renderDesigner();
  });

  el.resetButton.addEventListener('click', () => {
    replaceDesign(createDesign({ name: 'Untitled design', provider: currentDesign().provider, cidr: DEFAULT_DESIGN_CIDR }));
  });

  el.exportButton.addEventListener('click', exportDesign);

  document.addEventListener('keydown', (event) => {
    if (state.view !== 'designer') return;
    if (!(event.ctrlKey || event.metaKey)) return;
    const tag = event.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    const key = event.key.toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      el.undoButton.click();
    } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
      event.preventDefault();
      el.redoButton.click();
    }
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (state.view !== 'designer') return;
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(renderDesigner, 120);
  });
}

function init() {
  cacheElements();
  applyTheme(readStoredTheme());
  renderFootnote();

  const fromHash = readHash();
  state.history = createHistory(restoreDesign());
  if (fromHash.provider !== null && PROVIDERS.some((p) => p.id === fromHash.provider)) {
    state.history = createHistory({ ...currentDesign(), provider: fromHash.provider });
  }

  wireCalculator();
  wireDesigner();

  el.input.value = fromHash.cidr ?? DEFAULT_CIDR;
  updateCalculator({ pushHash: false });

  if (fromHash.view === 'designer') {
    if (fromHash.cidr) {
      try {
        state.history = createHistory({
          ...currentDesign(),
          root: setRootCidr(currentDesign().root, fromHash.cidr),
        });
      } catch {
        /* a bad permalink should not stop the page loading */
      }
    }
    setView('designer');
  } else {
    setView('calculator');
  }

  el.tabCalculator.addEventListener('click', () => setView('calculator'));
  el.tabDesigner.addEventListener('click', () => setView('designer'));

  el.themeToggle.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') ?? 'auto';
    applyTheme(THEMES[(THEMES.indexOf(current) + 1) % THEMES.length]);
  });

  window.addEventListener('hashchange', () => {
    const next = readHash();
    if (next.cidr !== null && next.view !== 'designer' && next.cidr !== el.input.value) {
      el.input.value = next.cidr;
      updateCalculator({ pushHash: false });
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
