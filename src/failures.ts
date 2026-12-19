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
 * The night's end came: a step was not started because it would have started at or after the end, or a Tirion call
 * was stopped at the end plus ten minutes. The leg is left where it is, resumable next night. `stoppedTirion` is true
 * when a running Tirion call was stopped.
 */
export class NightEnded extends Error {
  constructor(
    message: string,
    readonly stoppedTirion = false,
  ) {
    super(message);
    this.name = "NightEnded";
  }
}

/**
 * The Reviewer's run gave no answer. `failed`: it exited with an error or did not finish in time. `window_limit`: it said
 * the usage limit was reached (`resetAt`, milliseconds since the epoch, when it said when). `no_answer`: it ended well
 * with no PASS, FIX or DECISION line. The message is the first line of its error, or a sentence for `no_answer`.
 */
export class ReviewerStopped extends Error {
  constructor(
    readonly kind: "failed" | "window_limit" | "no_answer",
    message: string,
    readonly resetAt: number | null = null,
  ) {
    super(message);
    this.name = "ReviewerStopped";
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

/** A network failure, a time-out or a 5xx or 429 answer from GitHub or SonarQube: worth trying again later. */
export class TransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientError";
  }
}

/** GitHub asking us to slow down. A 403 that says this is still transient. */
const RATE_LIMIT = /secondary rate limit|rate limit exceeded|too many requests|\b(?:HTTP|status|answered|code)\s*429\b/i;

/** Answers that a later try will not change: the repository is not there, or the credentials may not use it. */
const PERMANENT = /repository not found|not found in|permission denied|access denied|forbidden|\bHTTP 40[34]\b|answered 40[34]\b|is not written as/i;

/** An expired or missing `gh` token: `gh auth status` failing, or GitHub refusing the token. */
const GH_TOKEN = /"gh auth status"|gh auth login|not logged in(?:to)? any|token\b.*\b(?:expired|invalid)|bad credentials|\bHTTP 401\b/i;

/** DNS, connection and TLS errors, time-outs and 5xx answers. */
const TRANSIENT_WORDS = new RegExp(
  [
    "ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|EPIPE|UND_ERR_\\w+",
    "socket hang up|network is unreachable|network error|\\bnetwork\\b",
    "timed? ?out|timeout",
    "connection (?:reset|refused|closed|aborted)|could not resolve host|failed to connect to|error connecting to|no such host",
    "\\bTLS\\b|\\bSSL\\b|OpenSSL|SSL_ERROR|gnutls|handshake",
    "the remote end hung up unexpectedly|early EOF|unexpected disconnect",
    "fetch failed",
    "\\b(?:HTTP|status|answered|code)\\s*5\\d\\d\\b|\\b5\\d\\d (?:Bad Gateway|Service Unavailable|Gateway Time-?out|Internal Server Error)",
    "service unavailable|bad gateway",
  ].join("|"),
  "i",
);

function errorText(error: unknown, depth = 0): string {
  if (!(error instanceof Error)) {
    if (error !== null && typeof error === "object" && depth > 0) return String((error as { code?: unknown }).code ?? "");
    return String(error);
  }
  const code = String((error as { code?: unknown }).code ?? "");
  const cause = depth < 3 && error.cause !== undefined ? ` ${errorText(error.cause, depth + 1)}` : "";
  return `${error.name} ${error.message} ${code}${cause}`;
}

/**
 * The one test for every failure from `gh`, `git push`/`fetch`/`ls-remote` and SonarQube: true when a later try may
 * not see it. Transient means DNS or connection errors, TLS errors, time-outs, HTTP 5xx or 429, GitHub's secondary
 * rate limit, or an expired `gh` token. Repository not found and permission denied are not transient.
 */
export function isTransient(error: unknown): boolean {
  if (error instanceof TransientError) return true;
  if (error instanceof NightStopped || error instanceof TirionStopped || error instanceof ParkItem || error instanceof NightEnded || error instanceof ReviewerStopped) return false;
  const text = errorText(error);
  if (RATE_LIMIT.test(text)) return true;
  if (PERMANENT.test(text)) return false;
  return GH_TOKEN.test(text) || TRANSIENT_WORDS.test(text);
}

/** The first sentence of an error's message, for a ledger line. */
export function firstSentence(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
  if (text === "") return "It failed without saying why.";
  const match = /^.*?[.!?](?=\s|$)/.exec(text);
  return match ? match[0] : `${text}.`;
}
