/**
 * visualization.js — the proportional subnet distribution bar.
 *
 * Form: one horizontal segmented bar spanning the whole parent range. Each leaf
 * is a segment sized by its share of the address space, in address order, so
 * horizontal position means the same thing as it does in the table below.
 *
 * Colour encodes SUBNET SIZE on a single-hue sequential ramp (bigger block =
 * more ink), not subnet identity. Identity would mean cycling categorical hues
 * once a design has more than a handful of subnets, which is never correct; size
 * is the magnitude the reader actually wants off the bar, and identity is
 * carried by the direct labels, the tooltip and the table.
 *
 * The ramps are CSS custom properties (see styles.css) rather than hex literals
 * here, so the theme toggle restyles the chart without a re-render. Both ramps
 * were checked with the palette validator against this application's own
 * surfaces: 5 steps, monotone lightness, adjacent gaps >= 0.06, and the step
 * nearest the surface clearing the 2:1 floor (light 2.06:1, dark 2.95:1).
 *
 * A subnet the provider would reject is drawn in the reserved "critical" status
 * colour and carries a "!" glyph, so the state never rests on colour alone.
 */

/** Steps in the size ramp. More distinct sizes than this clamp to the last step. */
export const RAMP_STEPS = 5;

const SVG_NS = 'http://www.w3.org/2000/svg';
const BAR_HEIGHT = 46;
const BAR_TOP = 4;
const END_RADIUS = 4;
const SEGMENT_GAP = 2; // surface gap between fills, per the mark spec
const MIN_WIDTH_FOR_PREFIX = 30;
const MIN_WIDTH_FOR_NAME = 86;
const FALLBACK_WIDTH = 960;

let clipSeed = 0;

function svg(tag, attrs = {}) {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== null && value !== undefined) element.setAttribute(key, String(value));
  }
  return element;
}

/**
 * Map each distinct block size to a ramp step: index 0 is the largest block.
 * Returns a Map from prefix length to step index.
 */
export function rampIndexByPrefix(rows) {
  const prefixes = [...new Set(rows.map((row) => row.prefix))].sort((a, b) => a - b);
  const map = new Map();
  for (const [index, prefix] of prefixes.entries()) {
    map.set(prefix, Math.min(index, RAMP_STEPS - 1));
  }
  return map;
}

/**
 * Approximate advance width of the 12px semibold label face. Used to truncate
 * rather than to lay out: SVG text does not wrap or clip to its own segment, so
 * an untruncated long name would run across its neighbours.
 */
const CHAR_WIDTH = 6.6;
const LABEL_PADDING = 10;

export function fitLabel(text, width) {
  const budget = Math.floor((width - LABEL_PADDING) / CHAR_WIDTH);
  if (budget < 3) return '';
  if (text.length <= budget) return text;
  return `${text.slice(0, budget - 1).trimEnd()}…`;
}

function segmentLabel(row, width) {
  const name = row.name.trim();
  if (width >= MIN_WIDTH_FOR_NAME && name !== '') {
    const fitted = fitLabel(name, width);
    if (fitted !== '') return [fitted, `/${row.prefix}`];
  }
  if (width >= MIN_WIDTH_FOR_PREFIX) return [`/${row.prefix}`];
  return [];
}

/**
 * Render the bar into `container`, replacing whatever was there.
 *
 * @param {Element} container
 * @param {Array} rows            leafRows() output, in address order
 * @param {object} [options]
 * @param {number} [options.width]      pixel width; defaults to the container's
 * @param {string} [options.selectedId] leaf id to outline
 * @param {(id: string) => void} [options.onSelect]
 */
export function renderDistribution(container, rows, options = {}) {
  const { selectedId = null, onSelect = null } = options;
  const width = Math.max(240, options.width || container.clientWidth || FALLBACK_WIDTH);
  const height = BAR_HEIGHT + BAR_TOP * 2;

  container.replaceChildren();
  if (rows.length === 0) return;

  const ramp = rampIndexByPrefix(rows);
  const clipId = `subnetiq-bar-clip-${(clipSeed += 1)}`;

  const root = svg('svg', {
    width: '100%',
    height,
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `Address space distribution: ${rows.length} subnet${rows.length === 1 ? '' : 's'} from ${rows[0].cidr} to ${rows.at(-1).cidr}. The table below lists every subnet.`,
    class: 'distribution-bar',
  });

  const defs = svg('defs');
  const clip = svg('clipPath', { id: clipId });
  clip.append(svg('rect', { x: 0, y: BAR_TOP, width, height: BAR_HEIGHT, rx: END_RADIUS }));
  defs.append(clip);
  root.append(defs);

  const group = svg('g', { 'clip-path': `url(#${clipId})` });
  root.append(group);

  // Lay segments out on exact cumulative shares so rounding never leaves a gap
  // at the right-hand end.
  let cursor = 0;
  rows.forEach((row, index) => {
    const start = cursor;
    cursor += row.share;
    const x = start * width;
    const rawWidth = cursor * width - x;

    const isFirst = index === 0;
    const isLast = index === rows.length - 1;
    const insetLeft = isFirst ? 0 : SEGMENT_GAP / 2;
    const insetRight = isLast ? 0 : SEGMENT_GAP / 2;
    const drawWidth = Math.max(1, rawWidth - insetLeft - insetRight);
    const step = ramp.get(row.prefix) ?? 0;

    const cell = svg('g', { class: 'segment', 'data-id': row.id });
    const rect = svg('rect', {
      x: x + insetLeft,
      y: BAR_TOP,
      width: drawWidth,
      height: BAR_HEIGHT,
      fill: row.supported ? `var(--viz-step-${step + 1})` : 'var(--viz-critical)',
      class: row.supported ? 'segment-fill' : 'segment-fill segment-unsupported',
    });
    cell.append(rect);

    if (row.id === selectedId) {
      cell.append(
        svg('rect', {
          x: x + insetLeft + 1,
          y: BAR_TOP + 1,
          width: Math.max(1, drawWidth - 2),
          height: BAR_HEIGHT - 2,
          fill: 'none',
          class: 'segment-selected',
          'stroke-width': 2,
        }),
      );
    }

    const lines = segmentLabel(row, drawWidth);
    if (lines.length > 0) {
      const ink = row.supported ? `var(--viz-ink-${step + 1})` : 'var(--viz-ink-critical)';
      const centreX = x + insetLeft + drawWidth / 2;
      const firstY = BAR_TOP + (lines.length === 1 ? BAR_HEIGHT / 2 + 4 : BAR_HEIGHT / 2 - 3);
      lines.forEach((line, lineIndex) => {
        const label = svg('text', {
          x: centreX,
          y: firstY + lineIndex * 14,
          fill: ink,
          'text-anchor': 'middle',
          class: lineIndex === 0 ? 'segment-label' : 'segment-sublabel',
        });
        label.textContent = line;
        cell.append(label);
      });
    }

    if (!row.supported && drawWidth >= 12) {
      const glyph = svg('text', {
        x: x + insetLeft + drawWidth / 2,
        y: BAR_TOP + 13,
        fill: 'var(--viz-ink-critical)',
        'text-anchor': 'middle',
        class: 'segment-glyph',
      });
      glyph.textContent = '!';
      cell.append(glyph);
    }

    if (onSelect !== null) {
      cell.classList.add('is-clickable');
      cell.addEventListener('click', () => onSelect(row.id));
    }
    group.append(cell);
  });

  container.append(root);
}

/**
 * Legend for the bar: one swatch per size present, plus the status chip when a
 * subnet is unsupported. Text stays in the interface ink; the swatch beside it
 * carries the colour.
 */
export function renderLegend(container, rows) {
  container.replaceChildren();
  if (rows.length === 0) return;

  const ramp = rampIndexByPrefix(rows);
  const list = document.createElement('ul');
  list.className = 'viz-legend';

  for (const [prefix, step] of [...ramp.entries()].sort((a, b) => a[0] - b[0])) {
    const item = document.createElement('li');
    const swatch = document.createElement('span');
    swatch.className = 'legend-swatch';
    swatch.style.background = `var(--viz-step-${step + 1})`;
    const label = document.createElement('span');
    const count = rows.filter((row) => row.prefix === prefix && row.supported).length;
    label.textContent = `/${prefix} × ${count}`;
    item.append(swatch, label);
    if (count > 0) list.append(item);
  }

  const unsupported = rows.filter((row) => !row.supported).length;
  if (unsupported > 0) {
    const item = document.createElement('li');
    const swatch = document.createElement('span');
    swatch.className = 'legend-swatch legend-swatch-critical';
    swatch.textContent = '!';
    const label = document.createElement('span');
    label.textContent = `Unsupported × ${unsupported}`;
    item.append(swatch, label);
    list.append(item);
  }

  container.append(list);
}

/**
 * Attach a hover tooltip to a rendered bar. `container` must be positioned
 * (the stylesheet sets `position: relative`).
 */
export function attachTooltip(container, rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const tip = document.createElement('div');
  tip.className = 'viz-tooltip';
  tip.hidden = true;
  container.append(tip);

  const show = (event) => {
    const cell = event.target.closest('.segment');
    if (cell === null) return;
    const row = byId.get(cell.dataset.id);
    if (row === undefined) return;

    tip.replaceChildren();
    const title = document.createElement('strong');
    title.textContent = row.name.trim() === '' ? row.cidr : `${row.name} — ${row.cidr}`;
    tip.append(title);
    const lines = [
      `${row.totalAddresses.toLocaleString('en-GB')} addresses`,
      `${row.usableCount.toLocaleString('en-GB')} usable, ${row.reservedCount} reserved`,
    ];
    if (!row.supported) lines.push('! Not a supported size for this provider');
    for (const text of lines) {
      const line = document.createElement('span');
      line.textContent = text;
      tip.append(line);
    }

    const bounds = container.getBoundingClientRect();
    tip.hidden = false;
    const offset = event.clientX - bounds.left;
    tip.style.left = `${Math.min(Math.max(offset, 8), Math.max(8, bounds.width - 8))}px`;
  };

  const hide = () => {
    tip.hidden = true;
  };

  container.addEventListener('mousemove', show);
  container.addEventListener('mouseleave', hide);
  return () => {
    container.removeEventListener('mousemove', show);
    container.removeEventListener('mouseleave', hide);
    tip.remove();
  };
}
