// Small readers for text from upstream or from a model, each taking time in proportion to the text, so no hostile
// input can make them slow. They replace regular expressions such as `/[.\s]+$/` that backtrack on long runs.

/** The characters a model may put before a label at the start of a line: quotes, list markers, bold and italics. */
export const LINE_LEAD = "`*_>-";
/** The characters a model may put around a word: backticks, bold and italics. */
export const DECORATION = "`*_";

/** Whether one character is white space, as `\s` reads it. */
export function isSpace(ch: string): boolean {
  return ch !== "" && ch.trim() === "";
}

/** Whether one character is a letter, a digit or an underscore, as `\w` reads it. */
export function isWordChar(ch: string | undefined): boolean {
  if (ch === undefined || ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function dropped(ch: string, chars: string, spaces: boolean): boolean {
  return chars.includes(ch) || (spaces && isSpace(ch));
}

/** The text without the run of `chars` (and of white space, when `spaces` is true) at its end. */
export function trimEndOf(text: string, chars: string, spaces = false): string {
  let end = text.length;
  while (end > 0 && dropped(text[end - 1]!, chars, spaces)) end -= 1;
  return text.slice(0, end);
}

/** The text without the run of `chars` (and of white space, when `spaces` is true) at its start. */
export function trimStartOf(text: string, chars: string, spaces = false): string {
  let start = 0;
  while (start < text.length && dropped(text[start]!, chars, spaces)) start += 1;
  return text.slice(start);
}

/** The text without the runs of `chars` (and of white space, when `spaces` is true) at both ends. */
export function trimOf(text: string, chars: string, spaces = false): string {
  return trimStartOf(trimEndOf(text, chars, spaces), chars, spaces);
}

/** A sentence without its closing full stops and white space, ready for a new full stop. */
export function withoutStop(text: string): string {
  return trimEndOf(text, ".", true);
}

/**
 * The rest of one line after `word`, when the line starts with it after white space and the characters of `LINE_LEAD`;
 * otherwise null. `PORT:` read from `` - **PORT:** DONE `` is `** DONE`.
 */
export function afterLead(line: string, word: string): string | null {
  const start = trimStartOf(line, LINE_LEAD, true);
  return start.startsWith(word) ? start.slice(word.length) : null;
}

/**
 * The lines of a text, split once and the same way for every reader: at `\r\n`, `\r`, `\n`, U+2028 and U+2029. A `\r\n` is
 * one break. The scan is linear in the text.
 */
export function lines(text: string): string[] {
  // Most text has only `\n`: a plain split is several times quicker than the pattern, and a night reads the ledger often.
  if (!/[\r\u2028\u2029]/.test(text)) return text.split("\n");
  return text.split(/\r\n|[\n\r\u2028\u2029]/);
}

/**
 * One value as JSON on one line, safe to write to a file that `lines` reads back: U+2028 and U+2029, which JSON allows
 * raw inside a string, are written as escapes so they never read as a line break.
 */
export function jsonLine(value: unknown): string {
  return JSON.stringify(value).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

/** Whether a full stop, `!` or `?` at `at` ends a sentence: white space follows it, or the text ends there. */
function endsSentence(text: string, at: number): boolean {
  const ch = text[at];
  return (ch === "." || ch === "!" || ch === "?") && (at + 1 >= text.length || isSpace(text[at + 1]!));
}

/**
 * The text cut to at most `limit` characters, the cut text included. A text that fits is returned as it is. A longer one is
 * cut at the last sentence end before the limit, else at the last word boundary, and a cut text ends with "…". A word is
 * never cut in two, and nor is a code span, so no backtick is left open. A text with no boundary at all is cut at the limit.
 */
export function cutText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const room = Math.max(limit - 1, 0);
  let sentenceEnd = room - 1;
  while (sentenceEnd >= 0 && !endsSentence(text, sentenceEnd)) sentenceEnd -= 1;
  let kept = sentenceEnd >= 0 ? text.slice(0, sentenceEnd + 1) : "";
  if (kept === "") {
    // The text goes on past the window, so the window's last word is whole only when white space follows it.
    kept = text.slice(0, room);
    if (!isSpace(text[room] ?? "")) {
      let end = kept.length;
      while (end > 0 && !isSpace(kept[end - 1]!)) end -= 1;
      if (end > 0) kept = kept.slice(0, end);
    }
    // An odd number of backticks leaves a code span open: go back to before the backtick that opened it.
    if ([...kept].filter((ch) => ch === "`").length % 2 === 1) {
      const open = kept.lastIndexOf("`");
      const before = kept.slice(0, open);
      let end = before.length;
      while (end > 0 && !isSpace(before[end - 1]!)) end -= 1;
      kept = end > 0 ? before.slice(0, end) : before;
    }
  }
  return `${trimEndOf(kept, "", true)}…`;
}
