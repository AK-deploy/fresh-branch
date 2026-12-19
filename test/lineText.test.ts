import { describe, expect, it } from "vitest";
import { DECORATION, LINE_LEAD, afterLead, isSpace, isWordChar, linesOf, trimEndOf, trimOf, trimStartOf, withoutStop } from "../src/lineText.js";
import { FAST_MS, LONG, timed } from "./fast.js";

describe("isSpace and isWordChar", () => {
  it("read one character as \\s and \\w do", () => {
    for (const ch of [" ", "\t", "\n", "\r", "\v", "\f", "\u00a0", "\u2028", "\u3000", "\ufeff"]) expect(isSpace(ch)).toBe(true);
    for (const ch of ["", "a", ".", "_", "\u200b"]) expect(isSpace(ch)).toBe(false);
    for (const ch of ["a", "Z", "0", "9", "_"]) expect(isWordChar(ch)).toBe(true);
    for (const ch of [undefined, "", "-", ".", " ", "é", "ab"]) expect(isWordChar(ch)).toBe(false);
  });
});

describe("trimEndOf, trimStartOf and trimOf", () => {
  it("drop the runs of the given characters, and of white space when asked, and nothing else", () => {
    expect(trimEndOf("runs/x///", "/")).toBe("runs/x");
    expect(trimEndOf("/", "/")).toBe("");
    expect(trimEndOf("a. . \n", ".")).toBe("a. . \n");
    expect(trimEndOf("a. . \n", ".", true)).toBe("a");
    expect(trimStartOf("**  x**", DECORATION, true)).toBe("x**");
    expect(trimStartOf("**  x", DECORATION)).toBe("  x");
    expect(trimOf("--a-b--", "-")).toBe("a-b");
    expect(trimOf("", "-")).toBe("");
  });

  it("take no time on a long run that does not reach the end", () => {
    for (const ch of [" ", ".", "/", "\n", "-", "`"]) {
      const hostile = `${ch.repeat(LONG)}x`;
      const { value, ms } = timed(() => [trimEndOf(hostile, ch, true), trimStartOf(`x${ch.repeat(LONG)}`, ch, true), trimOf(hostile, ch, true)]);
      expect(value).toEqual([hostile, `x${ch.repeat(LONG)}`, "x"]);
      expect(ms).toBeLessThan(FAST_MS);
    }
  });
});

describe("withoutStop", () => {
  it("drops the full stops and white space at the end of a sentence, as /[.\\s]+$/ did", () => {
    expect(withoutStop("The token is missing. \n")).toBe("The token is missing");
    expect(withoutStop("v1.2 is out")).toBe("v1.2 is out");
    expect(withoutStop(" . ")).toBe("");
  });

  it("is quick on a long run of spaces and stops before a word", () => {
    const hostile = `a${" .".repeat(LONG)}x`;
    const { value, ms } = timed(() => withoutStop(hostile));
    expect(value).toBe(hostile);
    expect(ms).toBeLessThan(FAST_MS);
  });
});

describe("afterLead and linesOf", () => {
  it("read a label after white space, quotes, list markers and decorations", () => {
    expect(LINE_LEAD).toBe("`*_>-");
    expect(afterLead("  > - **PORT:** DONE", "PORT:")).toBe("** DONE");
    expect(afterLead("Say PORT: DONE", "PORT:")).toBeNull();
    expect(linesOf("a\nb\r\nc\u2028d\u2029e\rf")).toEqual(["a", "b", "", "c", "d", "e", "f"]);
  });

  it("is quick on a long line of lead characters", () => {
    const { value, ms } = timed(() => afterLead(`${"> ".repeat(LONG)}x`, "PORT:"));
    expect(value).toBeNull();
    expect(ms).toBeLessThan(FAST_MS);
  });
});
