// For the tests that feed a reader long hostile input: they measure how the time grows, not how long it is.
// One run on a small input measures JIT warm-up and garbage collection, so the sizes are chosen to take
// real time, and the least of several runs is compared on each side.
import { performance } from "node:perf_hooks";
import { expect } from "vitest";

/** How many times a hostile input repeats the character a backtracking pattern would have tried again and again. */
export const LONG = 50_000;
/** How many times larger the second, larger input is than the first. */
export const GROWTH = 8;
/** The most the time may grow when the input grows by GROWTH. Linear growth gives about 8; backtracking gives 64 or more. */
export const MAX_RATIO = 30;
/** How many runs warm the reader up before anything is timed. */
const WARM_UP_RUNS = 3;
/** How many runs are timed at each size; the least of them counts. */
const TIMED_RUNS = 5;
/** The smallest time, in milliseconds, that a run on the first size must take to be worth comparing. */
const MIN_RUN_MS = 10;
/** The largest first size; a reader that is still faster than MIN_RUN_MS here is compared at this size. */
const MAX_SIZE = 1_000_000;

async function timedAsync(run: () => Promise<unknown>): Promise<number> {
  const start = performance.now();
  await run();
  return performance.now() - start;
}

function timedSync(run: () => unknown): number {
  const start = performance.now();
  run();
  return performance.now() - start;
}

function expectSmallGrowth(smallMs: number, bigMs: number): void {
  const why = `the least run on ${GROWTH} times the input took ${bigMs.toFixed(1)} ms after ${smallMs.toFixed(1)} ms on the first`;
  expect(bigMs, why).toBeLessThan(MAX_RATIO * smallMs);
}

/**
 * Runs `run` 3 times to warm up, doubles the size from `n` until one run takes at least 10 ms (up to a cap),
 * then takes the least of 5 runs on that size and the least of 5 on 8 times it, and requires the second
 * to be under 30 times the first. `run` builds its hostile input from the size it is given.
 * Returns what the first run, on `n`, gave back.
 */
export function grows<T>(run: (n: number) => T, n: number = LONG): T {
  const first = run(n);
  for (let i = 1; i < WARM_UP_RUNS; i++) run(n);
  let size = n;
  while (size < MAX_SIZE && timedSync(() => run(size)) < MIN_RUN_MS) size *= 2;
  const least = (at: number): number => Math.min(...Array.from({ length: TIMED_RUNS }, () => timedSync(() => run(at))));
  expectSmallGrowth(least(size), least(size * GROWTH));
  return first;
}

/** The same as `grows` for a function that gives a promise. */
export async function growsAsync<T>(run: (n: number) => Promise<T>, n: number = LONG): Promise<T> {
  const first = await run(n);
  for (let i = 1; i < WARM_UP_RUNS; i++) await run(n);
  let size = n;
  while (size < MAX_SIZE && (await timedAsync(() => run(size))) < MIN_RUN_MS) size *= 2;
  const least = async (at: number): Promise<number> => {
    let best = Infinity;
    for (let i = 0; i < TIMED_RUNS; i++) best = Math.min(best, await timedAsync(() => run(at)));
    return best;
  };
  expectSmallGrowth(await least(size), await least(size * GROWTH));
  return first;
}
