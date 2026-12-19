// For the tests that feed a reader long hostile input: how long it took.
import { performance } from "node:perf_hooks";

/** How many times a hostile input repeats the character a backtracking pattern would have tried again and again. */
export const LONG = 50_000;
/** The most a reader may take on a hostile input, in milliseconds. */
export const FAST_MS = 100;

/** What `run` returned and how long it took, in milliseconds. */
export function timed<T>(run: () => T): { value: T; ms: number } {
  const start = performance.now();
  const value = run();
  return { value, ms: performance.now() - start };
}

/** What the promise `run` gives resolved to and how long it took, in milliseconds. */
export async function timedAsync<T>(run: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now();
  const value = await run();
  return { value, ms: performance.now() - start };
}
