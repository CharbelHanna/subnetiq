/**
 * Deterministic pseudo-random generator for property tests.
 *
 * Seeded on purpose: a property test that fails only sometimes is worse than no
 * test. Every run exercises the same thousands of cases, so a failure is always
 * reproducible from the test name alone.
 */

/** mulberry32 — small, fast, good enough for test input generation. */
export function makeRng(seed = 0x5ab1e7) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random unsigned 32-bit address. */
export function randomAddress(rng) {
  return Math.floor(rng() * 4294967296);
}

/** Random integer in [min, max]. */
export function randomInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}
