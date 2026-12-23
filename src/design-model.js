/**
 * design-model.js — the saved-design document (Phase 0 freeze).
 *
 * This shape is frozen BEFORE the designer is built, because export/import,
 * LocalStorage, permalinks and the Terraform/Bicep generators all read it. Once
 * a user has saved a design we can only add optional fields; anything else needs
 * a migration step in `migrateDesign`.
 *
 * Shape (schemaVersion 1):
 *
 *   {
 *     schemaVersion: 1,
 *     id: string,                 // stable id for this document
 *     name: string,
 *     provider: string,           // a PROVIDERS id from cloud-rules.js
 *     createdAt: string,          // ISO 8601
 *     updatedAt: string,          // ISO 8601
 *     root: Node,
 *     meta: { [key: string]: unknown }   // free-form, never read by the engine
 *   }
 *
 *   Node = {
 *     id: string,
 *     name: string,
 *     cidr: string,               // "10.0.0.0/24", always on the network boundary
 *     role: string | null,        // a cloud service rule id, filled in Phase 4
 *     children: Node[]            // empty for a leaf; a split node has >= 2
 *   }
 *
 * Invariants the designer must maintain (checked by `validateDesign`):
 *   - every child is contained by its parent
 *   - siblings never overlap
 *   - a node's cidr is already normalized to its network boundary
 */

import {
  CidrError,
  contains,
  formatCidr,
  normalize,
  overlaps,
  parseCidr,
} from './cidr-engine.js';
import { getProvider } from './cloud-rules.js';

export const DESIGN_SCHEMA_VERSION = 1;

function newId(prefix) {
  const random = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${random}`;
}

/** Create an empty design rooted at one CIDR block. */
export function createDesign({ name = 'Untitled design', provider = 'azure', cidr = '10.0.0.0/16' } = {}) {
  getProvider(provider); // fail fast on an unknown provider
  const now = new Date().toISOString();
  return {
    schemaVersion: DESIGN_SCHEMA_VERSION,
    id: newId('design'),
    name,
    provider,
    createdAt: now,
    updatedAt: now,
    // The root node is the whole range; its identity is its CIDR, so it is left
    // unnamed. Naming it after the design would make every child "My design-1".
    root: createNode({ name: '', cidr }),
    meta: {},
  };
}

/** Create one tree node. */
export function createNode({ name = 'Subnet', cidr, role = null, children = [] } = {}) {
  return {
    id: newId('node'),
    name,
    cidr: formatCidr(normalize(parseCidr(cidr))),
    role,
    children,
  };
}

/** Depth-first walk, parents before children. */
export function walk(node, visit, depth = 0, parent = null) {
  visit(node, depth, parent);
  for (const child of node.children) walk(child, visit, depth + 1, node);
}

/**
 * Validate a design document. Returns `{ valid, errors }` rather than throwing,
 * so an import UI can list every problem at once.
 */
export function validateDesign(design) {
  const errors = [];
  const fail = (path, message) => errors.push({ path, message });

  if (design === null || typeof design !== 'object') {
    return { valid: false, errors: [{ path: '', message: 'Design must be an object' }] };
  }
  if (design.schemaVersion !== DESIGN_SCHEMA_VERSION) {
    fail('schemaVersion', `Expected schemaVersion ${DESIGN_SCHEMA_VERSION}, got ${design.schemaVersion}`);
  }
  if (typeof design.name !== 'string' || design.name === '') {
    fail('name', 'Name must be a non-empty string');
  }
  try {
    getProvider(design.provider);
  } catch (error) {
    fail('provider', error.message);
  }
  if (design.root === null || typeof design.root !== 'object') {
    fail('root', 'Design must have a root node');
    return { valid: false, errors };
  }

  const seenIds = new Set();
  validateNode(design.root, 'root', seenIds, fail);
  return { valid: errors.length === 0, errors };
}

function validateNode(node, path, seenIds, fail) {
  if (typeof node.id !== 'string' || node.id === '') {
    fail(`${path}.id`, 'Node id must be a non-empty string');
  } else if (seenIds.has(node.id)) {
    fail(`${path}.id`, `Duplicate node id "${node.id}"`);
  } else {
    seenIds.add(node.id);
  }

  let block = null;
  try {
    block = parseCidr(node.cidr);
    if (block.address !== normalize(block).address) {
      fail(`${path}.cidr`, `"${node.cidr}" is not on its network boundary (expected ${formatCidr(normalize(block))})`);
    }
  } catch (error) {
    fail(`${path}.cidr`, error instanceof CidrError ? error.message : String(error));
  }

  if (!Array.isArray(node.children)) {
    fail(`${path}.children`, 'children must be an array');
    return;
  }
  if (node.children.length === 1) {
    fail(`${path}.children`, 'A split node must have at least two children');
  }

  const childBlocks = [];
  node.children.forEach((child, index) => {
    const childPath = `${path}.children[${index}]`;
    validateNode(child, childPath, seenIds, fail);
    let childBlock = null;
    try {
      childBlock = parseCidr(child.cidr);
    } catch {
      return; // already reported
    }
    if (block && !contains(block, childBlock)) {
      fail(childPath, `${child.cidr} is not inside parent ${node.cidr}`);
    }
    for (const [siblingIndex, sibling] of childBlocks.entries()) {
      if (overlaps(sibling, childBlock)) {
        fail(childPath, `${child.cidr} overlaps sibling ${formatCidr(sibling)} at index ${siblingIndex}`);
      }
    }
    childBlocks.push(childBlock);
  });
}

/**
 * Upgrade an older document to the current schema version.
 * Only version 1 exists today; the branch is here so Phase 2+ never has to
 * invent a migration path under pressure.
 */
export function migrateDesign(design) {
  if (design === null || typeof design !== 'object') {
    throw new Error('Design must be an object');
  }
  const version = design.schemaVersion;
  if (version === DESIGN_SCHEMA_VERSION) return design;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new Error(`Unrecognised schemaVersion: ${version}`);
  }
  if (version > DESIGN_SCHEMA_VERSION) {
    throw new Error(
      `This design was saved by a newer version of SubnetIQ (schema ${version}, this build understands ${DESIGN_SCHEMA_VERSION}).`,
    );
  }
  // No older versions exist yet; add step-by-step upgrades here as they appear.
  throw new Error(`No migration available from schema ${version}`);
}

/** Serialise a design to JSON text. */
export function serializeDesign(design) {
  return JSON.stringify({ ...design, updatedAt: new Date().toISOString() }, null, 2);
}

/** Parse and validate JSON text into a design. Throws with a readable message. */
export function deserializeDesign(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Not valid JSON: ${error.message}`);
  }
  const migrated = migrateDesign(parsed);
  const { valid, errors } = validateDesign(migrated);
  if (!valid) {
    throw new Error(`Invalid design:\n${errors.map((e) => `  ${e.path}: ${e.message}`).join('\n')}`);
  }
  return migrated;
}
