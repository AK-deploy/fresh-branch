import { describe, expect, it } from "vitest";
import { DECORATION, LINE_LEAD, afterLead, cutText, isSpace, isWordChar, jsonLine, lines, trimEndOf, trimOf, trimStartOf, withoutStop } from "../src/lineText.js";
import { LONG, grows } from "./fast.js";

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
      const value = grows((n) => [trimEndOf(`${ch.repeat(n)}x`, ch, true), trimStartOf(`x${ch.repeat(n)}`, ch, true), trimOf(`${ch.repeat(n)}x`, ch, true)]);
      expect(value).toEqual([`${ch.repeat(LONG)}x`, `x${ch.repeat(LONG)}`, "x"]);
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
    const value = grows((n) => withoutStop(`a${" .".repeat(n)}x`));
    expect(value).toBe(`a${" .".repeat(LONG)}x`);
  });
});

describe("afterLead", () => {
  it("read a label after white space, quotes, list markers and decorations", () => {
    expect(LINE_LEAD).toBe("`*_>-");
    expect(afterLead("  > - **PORT:** DONE", "PORT:")).toBe("** DONE");
    expect(afterLead("Say PORT: DONE", "PORT:")).toBeNull();
  });

  it("is quick on a long line of lead characters", () => {
    expect(grows((n) => afterLead(`${"> ".repeat(n)}x`, "PORT:"))).toBeNull();
  });
});

describe("lines", () => {
  it("splits at \\r\\n, \\r, \\n, U+2028 and U+2029, a \\r\\n being one break", () => {
    expect(lines("a\nb\r\nc\u2028d\u2029e\rf")).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(lines("a\r\n\r\nb")).toEqual(["a", "", "b"]);
    expect(lines("a\n\rb")).toEqual(["a", "", "b"]);
    expect(lines("")).toEqual([""]);
    expect(lines("one")).toEqual(["one"]);
  });

  it("is quick on a long run of line breaks", () => {
    expect(grows((n) => lines("\r".repeat(n)).length)).toBe(LONG + 1);
  });
});

describe("jsonLine", () => {
  it("writes one line that lines reads back whole, even with U+2028 and U+2029 in a string", () => {
    const value = { sentence: "a\u2028b\u2029c\nd\re" };
    const text = jsonLine(value);
    expect(lines(text)).toEqual([text]);
    expect(JSON.parse(text)).toEqual(value);
    expect(jsonLine({ n: 1 })).toBe('{"n":1}');
  });
});

describe("cutText", () => {
  it("returns a text that fits as it is", () => {
    expect(cutText("Short one.", 10)).toBe("Short one.");
    expect(cutText("", 5)).toBe("");
  });

  it("cuts at the last sentence end before the limit and ends the cut text with an ellipsis", () => {
    expect(cutText("First one. Second one is longer than the room.", 30)).toBe("First one.…");
    expect(cutText("Is it? Yes! And then some more words follow here.", 25)).toBe("Is it? Yes!…");
  });

  it("does not take a full stop inside a word for a sentence end", () => {
    expect(cutText("It reads schedule.ts and then goes on for a long while", 30)).toBe("It reads schedule.ts and then…");
  });

  it("cuts at the last word boundary when there is no sentence end, never in the middle of a word", () => {
    const text = "honouring it changes v12's result and needs a maintainer's D-file under the rule";
    const cut = cutText(text, 45);
    expect(cut).toBe("honouring it changes v12's result and needs…");
    expect(cut.length).toBeLessThanOrEqual(45);
    expect(cutText("needs a maintainer's Decision", 28)).toBe("needs a maintainer's…");
    expect(cutText("one two three", 8)).toBe("one two…");
    expect(cutText("one two three", 7)).toBe("one…");
  });

  it("keeps a word that ends exactly at the window", () => {
    expect(cutText("aaa bbb ccc ddd", 8)).toBe("aaa bbb…");
  });

  it("never leaves a code span open", () => {
    expect(cutText("The key `timeline.width` changes box widths and more", 30)).toBe("The key `timeline.width`…");
    expect(cutText("a `b c d` e f g", 9)).toBe("a…");
    expect(cutText("ab`c d e f g h", 8)).toBe("ab…");
    expect(cutText("The key `timeline.width` changes box widths and more", 40)).toBe("The key `timeline.width` changes box…");
  });

  it("cuts a text with no boundary at the limit, and stays within it", () => {
    expect(cutText("abcdefghijklmnop", 6)).toBe("abcde…");
    expect(cutText("abcdefghij", 1)).toBe("…");
    expect(cutText("abcdefghij", 0)).toBe("…");
  });
});
