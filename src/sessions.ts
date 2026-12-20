// The Tirion sessions that built a port: read from the journal at commit time, written as trailers on the commit and as
// one sentence in the copy pull request body. Pure; the journal and the logs are read by the caller's functions.
import type { JournalEntry } from "./journal.js";
import { parseJsonl } from "./tirion.js";

/** The trailer that names one Tirion session on a commit. */
export const SESSION_TRAILER = "Tirion-Session:";

/** The steps of the port leg where the Porter works: its first call and each send-back. */
export const PORTER_STEPS: ReadonlySet<string> = new Set(["port", "port_again", "send_back", "review_send_back", "late_send_back"]);

/** A session id the outgoing text cleaning leaves alone: letters, digits, underscores and dashes only. */
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

/**
 * The distinct session ids of the item's port-leg Porter calls, in the order the calls started. A call whose log is
 * missing or names no session adds nothing, and neither does an id with a character the outgoing cleaning could change.
 * The id is read as `parseJsonl` reads it for every other call.
 */
export function portSessionIds(entries: readonly JournalEntry[], item: string, readLog: (path: string) => string | null): string[] {
  const calls = entries
    .filter((entry) => entry.item === item && entry.leg === "port" && PORTER_STEPS.has(entry.step))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.key.localeCompare(b.key));
  const ids: string[] = [];
  for (const call of calls) {
    const text = readLog(call.logPath);
    const id = text === null ? null : parseJsonl(text).sessionId;
    if (id !== null && SAFE_ID.test(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** One `Tirion-Session: <id>` line for each id, in order. */
export function sessionTrailers(ids: readonly string[]): string[] {
  return ids.map((id) => `${SESSION_TRAILER} ${id}`);
}

/** The sentence that ends the pull request body's built part, or an empty text when there are no sessions. */
export function builtSentence(ids: readonly string[]): string {
  if (ids.length === 0) return "";
  return `Built by Tirion in ${ids.length === 1 ? "session" : "sessions"} ${ids.join(", ")}.`;
}
