/**
 * subnet-engine.js — division, merging and totals over a design tree.
 *
 * Every operation is IMMUTABLE: it returns a new root with structural sharing
 * rather than mutating in place. That is what makes undo/redo in history.js a
 * plain array of roots instead of a log of reversible commands, and it means a
 * stale reference can never silently alias live state.
 *
 * Pure: no DOM. It knows the node shape from design-model.js and asks
 * cloud-rules.js for per-provider numbers, but makes no rendering decisions.
 */

import { CidrError, broadcastAddress, compareCidr, formatCidr, networkAddress, normalize, overlaps, parseCidr, sizeOf, split } from './cidr-engine.js';
import { evaluate, getProvider } from './cloud-rules.js';
import { createNode, walk } from './design-model.js';

/** Division factors offered in the interface (proposal section 4B). */
export const SPLIT_FACTORS = Object.freeze([2, 4, 8, 16, 32]);

/* -------------------------------------------------------------------------- */
/* Lookup                                                                      */
/* -------------------------------------------------------------------------- */

/** Find a node by id, or null. */
export function findNode(root, id) {
  let found = null;
  walk(root, (node) => {
    if (found === null && node.id === id) found = node;
  });
  return found;
}

/** Find a node's parent, or null for the root and for an unknown id. */
export function parentOf(root, id) {
  let found = null;
  walk(root, (node) => {
    if (found === null && node.children.some((child) => child.id === id)) found = node;
  });
  return found;
}

/** True when the node has no children. */
export const isLeaf = (node) => node.children.length === 0;

/** Every leaf, in address order. */
export function leaves(root) {
  const result = [];
  walk(root, (node) => {
    if (isLeaf(node)) result.push(node);
  });
  return result.sort((a, b) => compareCidr(parseCidr(a.cidr), parseCidr(b.cidr)));
}

/** Depth of the deepest node below the root (root itself is 0). */
export function depth(root) {
  let max = 0;
  walk(root, (_node, nodeDepth) => {
    if (nodeDepth > max) max = nodeDepth;
  });
  return max;
}

/* -------------------------------------------------------------------------- */
/* Immutable updates                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Return a new tree with `updater` applied to the node with `id`.
 * Untouched branches keep their identity, so renders can compare by reference.
 * Throws when the id is not in the tree — a silent no-op here would show up
 * much later as a button that mysteriously does nothing.
 */
export function updateNode(root, id, updater) {
  const result = updateNodeInner(root, id, updater);
  if (result === null) {
    throw new Error(`No node with id "${id}" in this design`);
  }
  return result;
}

function updateNodeInner(node, id, updater) {
  if (node.id === id) return updater(node);
  for (const [index, child] of node.children.entries()) {
    const updated = updateNodeInner(child, id, updater);
    if (updated !== null) {
      const children = [...node.children];
      children[index] = updated;
      return { ...node, children };
    }
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Division                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Why a node cannot be divided into `count` parts, or null when it can.
 * Returns a reason string so the interface can explain a disabled button
 * instead of just greying it out.
 */
export function splitBlockReason(node, count, providerId = null) {
  if (!isLeaf(node)) return 'This subnet is already divided. Merge it first.';
  const block = parseCidr(node.cidr);
  const steps = Math.log2(count);
  if (!Number.isInteger(steps) || steps < 1) return `${count} is not a power of two.`;
  const newPrefix = block.prefix + steps;
  if (newPrefix > 32) {
    return `A /${block.prefix} cannot be divided into ${count}; that would need a /${newPrefix}.`;
  }
  if (providerId !== null) {
    const { shortName, prefixRange } = getProvider(providerId);
    if (newPrefix > prefixRange.max) {
      return `${shortName} does not support subnets smaller than /${prefixRange.max}; this would create /${newPrefix} blocks.`;
    }
  }
  return null;
}

/** True when `splitNode` would succeed. */
export function canSplit(node, count, providerId = null) {
  return splitBlockReason(node, count, providerId) === null;
}

/**
 * Divide one leaf into `count` equal subnets.
 * `providerId` is advisory: pass it to refuse divisions the provider would
 * reject, omit it to allow any mathematically valid division.
 */
export function splitNode(root, id, count, providerId = null) {
  const target = findNode(root, id);
  if (target === null) throw new Error(`No node with id "${id}" in this design`);

  const reason = splitBlockReason(target, count, providerId);
  if (reason !== null) throw new CidrError(reason, 'ERR_SPLIT_REFUSED');

  const blocks = split(parseCidr(target.cidr), count);
  return updateNode(root, id, (node) => ({
    ...node,
    children: blocks.map((block, index) =>
      createNode({
        name: childName(node.name, index),
        cidr: formatCidr(block),
      }),
    ),
  }));
}

function childName(parentName, index) {
  const base = parentName.trim() === '' ? 'Subnet' : parentName.trim();
  return `${base}-${index + 1}`;
}

/* -------------------------------------------------------------------------- */
/* Merging                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Collapse a node back into a single undivided subnet, discarding its subtree.
 * This is the inverse of `splitNode`; the interface offers it on a leaf's
 * parent, which is how "merge aligned siblings" presents to the user.
 */
export function collapseNode(root, id) {
  const target = findNode(root, id);
  if (target === null) throw new Error(`No node with id "${id}" in this design`);
  if (isLeaf(target)) {
    throw new CidrError(`${target.cidr} is not divided, so there is nothing to merge.`, 'ERR_MERGE_LEAF');
  }
  return updateNode(root, id, (node) => ({ ...node, children: [] }));
}

/**
 * The node that a leaf's "Merge" button should collapse, or null when the leaf
 * is the root (nothing to merge into).
 */
export function mergeTargetFor(root, id) {
  return parentOf(root, id);
}

/* -------------------------------------------------------------------------- */
/* Naming                                                                      */
/* -------------------------------------------------------------------------- */

/** Rename a node. */
export function renameNode(root, id, name) {
  return updateNode(root, id, (node) => ({ ...node, name: String(name) }));
}

/**
 * Replace the root block, discarding any division (the tree no longer fits).
 * Snaps to the network boundary: an unnormalized cidr would fail the design
 * model's own validation the moment it was saved or exported.
 */
export function setRootCidr(root, cidrText) {
  return { ...root, cidr: formatCidr(normalize(parseCidr(cidrText))), children: [] };
}

/* -------------------------------------------------------------------------- */
/* Totals and validation                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Live totals for the whole design under one provider.
 *
 * `reservedOverhead` is the point of the exercise: dividing a range multiplies
 * the per-subnet reserved addresses, so a /24 split into four /26 blocks on
 * Azure loses 20 addresses to overhead instead of 5. That cost is invisible in
 * a plain CIDR calculator.
 */
export function totals(root, providerId) {
  const provider = getProvider(providerId);
  const list = leaves(root);
  const rootBlock = parseCidr(root.cidr);

  let usable = 0;
  let reserved = 0;
  let unsupported = 0;
  for (const leaf of list) {
    const result = evaluate(parseCidr(leaf.cidr), providerId);
    usable += result.usableCount;
    reserved += result.reservedCount;
    if (!result.supported) unsupported += 1;
  }

  const undivided = evaluate(rootBlock, providerId);
  return Object.freeze({
    provider,
    subnetCount: list.length,
    totalAddresses: sizeOf(rootBlock.prefix),
    usableAddresses: usable,
    reservedAddresses: reserved,
    unsupportedCount: unsupported,
    /** Reserved addresses this design costs beyond leaving the range undivided. */
    reservedOverhead: reserved - undivided.reservedCount,
    /** Usable addresses lost to that overhead. */
    usableIfUndivided: undivided.usableCount,
    depth: depth(root),
  });
}

/** Per-leaf rows for the designer table, in address order. */
export function leafRows(root, providerId) {
  return leaves(root).map((node) => {
    const result = evaluate(parseCidr(node.cidr), providerId);
    const parent = parentOf(root, node.id);
    return Object.freeze({
      node,
      id: node.id,
      name: node.name,
      cidr: node.cidr,
      prefix: result.prefix,
      totalAddresses: result.totalAddresses,
      usableCount: result.usableCount,
      reservedCount: result.reservedCount,
      firstUsableText: result.firstUsableText,
      lastUsableText: result.lastUsableText,
      supported: result.supported,
      warnings: result.warnings,
      /** Share of the root range, for the proportional bar. */
      share: result.totalAddresses / sizeOf(parseCidr(root.cidr).prefix),
      mergeTargetId: parent === null ? null : parent.id,
    });
  });
}

/**
 * Find overlapping leaves. Division cannot produce an overlap, so this exists
 * for imported or hand-edited designs — and as the invariant that Phase 5's
 * peering and landing-zone checks will build on.
 */
export function findOverlaps(root) {
  const list = leaves(root).map((node) => ({ node, block: parseCidr(node.cidr) }));
  const conflicts = [];
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      if (overlaps(list[i].block, list[j].block)) {
        conflicts.push({ a: list[i].node, b: list[j].node });
      }
    }
  }
  return conflicts;
}

/**
 * True when the leaves tile the root exactly: no gap, no overlap, nothing
 * outside. Division maintains this; it is asserted in the tests and used to
 * reject a corrupt import.
 */
export function tilesRootExactly(root) {
  const rootBlock = parseCidr(root.cidr);
  const list = leaves(root).map((node) => parseCidr(node.cidr));
  if (list.length === 0) return false;
  if (networkAddress(list[0]) !== networkAddress(rootBlock)) return false;
  if (broadcastAddress(list.at(-1)) !== broadcastAddress(rootBlock)) return false;
  for (let i = 1; i < list.length; i += 1) {
    if (networkAddress(list[i]) !== broadcastAddress(list[i - 1]) + 1) return false;
  }
  return true;
}
