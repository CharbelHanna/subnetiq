/**
 * history.js — undo/redo over immutable snapshots.
 *
 * Because every subnet-engine operation returns a new tree, history is just a
 * list of past values plus a cursor. No inverse operations to write, no command
 * objects to keep in step with the engine, and nothing to get wrong when a new
 * operation is added later.
 *
 * The history object itself is immutable too: each function returns a new one.
 */

/** Snapshots kept. Beyond this the oldest are dropped. */
export const MAX_HISTORY = 100;

/** Create a history containing a single snapshot. */
export function createHistory(initial, limit = MAX_HISTORY) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error('History limit must be a positive integer');
  }
  return Object.freeze({ past: Object.freeze([]), present: initial, future: Object.freeze([]), limit });
}

/**
 * Record a new snapshot. Discards the redo stack, which is what every editor
 * does: branching after an undo would need a tree, not a list.
 * Pushing a value identical by reference to the present is a no-op, so a
 * re-render or a no-change edit does not fill the stack.
 */
export function push(history, next) {
  if (next === history.present) return history;
  const past = [...history.past, history.present];
  return Object.freeze({
    past: Object.freeze(past.length > history.limit ? past.slice(past.length - history.limit) : past),
    present: next,
    future: Object.freeze([]),
    limit: history.limit,
  });
}

export const canUndo = (history) => history.past.length > 0;
export const canRedo = (history) => history.future.length > 0;

/** Step back one snapshot. Returns the same history when there is nothing to undo. */
export function undo(history) {
  if (!canUndo(history)) return history;
  return Object.freeze({
    past: Object.freeze(history.past.slice(0, -1)),
    present: history.past.at(-1),
    future: Object.freeze([history.present, ...history.future]),
    limit: history.limit,
  });
}

/** Step forward one snapshot. Returns the same history when there is nothing to redo. */
export function redo(history) {
  if (!canRedo(history)) return history;
  return Object.freeze({
    past: Object.freeze([...history.past, history.present]),
    present: history.future[0],
    future: Object.freeze(history.future.slice(1)),
    limit: history.limit,
  });
}

/**
 * Replace the present without recording a step, and clear both stacks.
 * For loading a different document, where undoing into the previous one would
 * be surprising.
 */
export function reset(history, value) {
  return createHistory(value, history.limit);
}
