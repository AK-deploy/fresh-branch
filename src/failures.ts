// What kind of failure stopped a step, so the worker can tell an item's own trouble from the whole night's.
// Item failures park the item; transient errors are tried again at the next poll; a window limit is waited out;
// a Tirion attempt that ended with nothing is run again in a new session; only a whole-night cause ends the worker.
import type { TirionClass } from "./tirion.js";

/** A cause that ends the whole night: missing configuration, or GitHub or git refusing the credentials at start-up. */
export class NightStopped extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NightStopped";
  }
}

/** Tirion stopped without an answer. The classification says what the worker does next. */
export class TirionStopped extends Error {
  constructor(
    readonly classification: Exclude<TirionClass, "ok">,
    message: string,
    /** When Tirion said the Claude window resets, in milliseconds since the epoch, or null when it did not say. */
    readonly resetAt: number | null = null,
  ) {
    super(message);
    this.name = "TirionStopped";
  }
}

/**
 * The item cannot go on this night and is parked at once, without the two tries again: someone else pushed to its
 * port branch, or its worktree has no test runner. The message is the sentence the ledger shows.
 */
export class ParkItem extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParkItem";
  }
}

/** A network failure, a time-out or a 5xx answer from GitHub or SonarQube: worth trying again later. */
export class TransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientError";
  }
}

const TRANSIENT_WORDS =
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|network|timed? ?out|timeout|connection (?:reset|refused|closed)|could not resolve host|fetch failed|\b5\d\d\b/i;

/** True for a failure that a later try may not see: the network, a time-out or a 5xx answer. */
export function isTransient(error: unknown): boolean {
  if (error instanceof TransientError) return true;
  if (error instanceof NightStopped || error instanceof TirionStopped || error instanceof ParkItem) return false;
  const text = error instanceof Error ? `${error.name} ${error.message} ${String((error as { code?: unknown }).code ?? "")}` : String(error);
  return TRANSIENT_WORDS.test(text);
}

/** The first sentence of an error's message, for a ledger line. */
export function firstSentence(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
  if (text === "") return "It failed without saying why.";
  const match = /^.*?[.!?](?=\s|$)/.exec(text);
  return match ? match[0] : `${text}.`;
}
