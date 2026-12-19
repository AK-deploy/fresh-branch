// How long to wait through a network outage. A transient failure (see `isTransient`) is no fault of the item: the
// same step is tried again after 30 seconds, then 1, 2 and 4 minutes, then every 5 minutes.
// Product design: section 6 "The run".
import { firstSentence, isTransient } from "./failures.js";

const MINUTE = 60_000;
/** The first wait after a transient failure. */
export const FIRST_NETWORK_WAIT_MS = 30_000;
/** The longest single wait. */
export const MAX_NETWORK_WAIT_MS = 5 * MINUTE;
/** An outage longer than this stops new work for the rest of the night. */
export const LONG_OUTAGE_MS = 45 * MINUTE;
/** How long the start-up checks keep trying through transient failures before the worker exits. */
export const STARTUP_NETWORK_LIMIT_MS = 10 * MINUTE;

/** The wait after `previous`: 30 s first, doubling, at most 5 min. */
export function nextNetworkWait(previous: number | null): number {
  if (previous === null || previous <= 0) return FIRST_NETWORK_WAIT_MS;
  return Math.min(previous * 2, MAX_NETWORK_WAIT_MS);
}

/** Minutes between two moments, to one decimal, for a ledger line. */
export function outageMinutes(fromMs: number, toMs: number): number {
  return Math.round(((toMs - fromMs) / MINUTE) * 10) / 10;
}

export interface WaitClock {
  now(): Date;
  sleep(ms: number): Promise<void>;
}

/**
 * Runs `fn`, and runs it again after each transient failure, waiting 30 s doubling to 5 min, until it succeeds or
 * `limitMs` has passed since the first failure; then the last failure is thrown. A failure that is not transient is
 * thrown at once. `onWait` hears each wait before it starts.
 */
export async function retryTransient<T>(fn: () => Promise<T>, clock: WaitClock, limitMs: number, onWait?: (waitMs: number, error: unknown) => void): Promise<T> {
  let startedAt: number | null = null;
  let wait: number | null = null;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      if (!isTransient(error)) throw error;
      const now = clock.now().getTime();
      startedAt ??= now;
      const left = startedAt + limitMs - now;
      if (left <= 0) throw error;
      wait = nextNetworkWait(wait);
      const ms = Math.min(wait, left);
      onWait?.(ms, error);
      await clock.sleep(ms);
    }
  }
}

/** The sentence for one wait, as the log shows it. */
export function waitSentence(what: string, waitMs: number, error: unknown): string {
  const seconds = Math.round(waitMs / 1000);
  const span = seconds < 60 ? `${seconds} seconds` : `${Math.round((seconds / 60) * 10) / 10} minutes`;
  return `${what} could not reach the network, so it is tried again in ${span}. ${firstSentence(error)}`;
}
