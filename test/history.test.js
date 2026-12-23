import { describe as suite, expect, it } from 'vitest';
import {
  MAX_HISTORY,
  canRedo,
  canUndo,
  createHistory,
  push,
  redo,
  reset,
  undo,
} from '../src/history.js';

const run = (history, steps) => steps.reduce((acc, value) => push(acc, value), history);

suite('createHistory', () => {
  it('starts with one snapshot and nothing to undo', () => {
    const history = createHistory('a');
    expect(history.present).toBe('a');
    expect(canUndo(history)).toBe(false);
    expect(canRedo(history)).toBe(false);
  });

  it('rejects a nonsensical limit', () => {
    expect(() => createHistory('a', 0)).toThrow(/positive integer/);
    expect(() => createHistory('a', 1.5)).toThrow(/positive integer/);
  });
});

suite('push, undo and redo', () => {
  it('walks back and forward through snapshots', () => {
    let history = run(createHistory('a'), ['b', 'c']);
    expect(history.present).toBe('c');

    history = undo(history);
    expect(history.present).toBe('b');
    history = undo(history);
    expect(history.present).toBe('a');
    expect(canUndo(history)).toBe(false);

    history = redo(history);
    expect(history.present).toBe('b');
    history = redo(history);
    expect(history.present).toBe('c');
    expect(canRedo(history)).toBe(false);
  });

  it('returns the same object when there is nothing to do', () => {
    const history = createHistory('a');
    expect(undo(history)).toBe(history);
    expect(redo(history)).toBe(history);
  });

  it('discards the redo stack on a new edit', () => {
    let history = undo(run(createHistory('a'), ['b', 'c']));
    expect(canRedo(history)).toBe(true);
    history = push(history, 'd');
    expect(canRedo(history)).toBe(false);
    expect(history.present).toBe('d');
    expect(undo(history).present).toBe('b');
  });

  it('ignores a push of the identical value, so re-renders do not fill the stack', () => {
    const history = createHistory('a');
    expect(push(history, 'a')).toBe(history);
    expect(canUndo(push(history, 'a'))).toBe(false);
  });

  it('treats an equal-but-distinct object as a real edit', () => {
    const first = { n: 1 };
    const history = push(createHistory(first), { n: 1 });
    expect(canUndo(history)).toBe(true);
    expect(undo(history).present).toBe(first);
  });

  it('never mutates the history it was given', () => {
    const history = createHistory('a');
    push(history, 'b');
    expect(history.past).toEqual([]);
    expect(history.present).toBe('a');
    expect(Object.isFrozen(history)).toBe(true);
  });
});

suite('limit', () => {
  it('drops the oldest snapshots past the limit', () => {
    let history = createHistory(0, 3);
    for (let i = 1; i <= 10; i += 1) history = push(history, i);

    expect(history.present).toBe(10);
    expect(history.past).toHaveLength(3);
    expect(history.past).toEqual([7, 8, 9]);

    for (let i = 0; i < 3; i += 1) history = undo(history);
    expect(history.present).toBe(7);
    expect(canUndo(history)).toBe(false);
  });

  it('defaults to MAX_HISTORY', () => {
    expect(createHistory('a').limit).toBe(MAX_HISTORY);
    expect(MAX_HISTORY).toBeGreaterThan(10);
  });
});

suite('reset', () => {
  it('replaces the present and clears both stacks', () => {
    const history = reset(run(createHistory('a'), ['b', 'c']), 'fresh');
    expect(history.present).toBe('fresh');
    expect(canUndo(history)).toBe(false);
    expect(canRedo(history)).toBe(false);
  });

  it('keeps the original limit', () => {
    expect(reset(createHistory('a', 7), 'b').limit).toBe(7);
  });
});
