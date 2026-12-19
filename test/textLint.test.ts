import { describe, expect, it } from "vitest";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { Nodes } from "mdast";
import { cleanOutgoing, issueText, lintOutgoing } from "../src/textLint.js";
import { grows } from "./fast.js";

// The parser reads a long text in linear time, but it takes longer per character than a hand-written scan, so the timed inputs start smaller.
const SMALLER = 2_000;

describe("handles and line starts on long hostile text", () => {
  it("reads a handle with its team, and escapes a list or rule start, as before", () => {
    expect(lintOutgoing("ask @org/team-name.x2. and @a-b- now").map((f) => f.text)).toEqual(["@org/team-name.x2", "@a-b"]);
    expect(issueText("1. one")).toBe("\\1. one");
    expect(issueText("## two")).toBe("\\## two");
    expect(issueText("--- ")).toBe("\\---");
    expect(issueText("-- x")).toBe("-- x");
    expect(issueText("1.x")).toBe("1.x");
  });

  it("is quick on a long team name, a long name and a long rule", () => {
    const value = grows((n) => [
      lintOutgoing(`@a/${"a-".repeat(n)}`).map((f) => f.text.length),
      lintOutgoing(`@${"a".repeat(n)}`).map((f) => f.text.length),
      issueText(`${"-".repeat(n)}x`).startsWith("\\"),
      issueText("=".repeat(n)).startsWith("\\"),
    ], SMALLER);
    expect(value).toEqual([[3 + 2 * SMALLER], [40], false, true]);
  });
});

const texts = (s: string) => lintOutgoing(s).map((f) => f.text);

describe("lintOutgoing", () => {
  it("accepts clean text and empty text", () => {
    expect(lintOutgoing("")).toEqual([]);
    expect(lintOutgoing("Port the quadrant fix. See copy#12 and redirect.github.com/mermaid-js/mermaid/pull/8514.")).toEqual([]);
  });

  it("finds a bare upstream number", () => {
    expect(texts("Fixes #8514 and (#12).")).toEqual(["#8514", "#12"]);
    expect(texts("Closes copy#7 but not #7")).toEqual(["#7"]);
  });

  it("does not take colours, headings or hex-like text as numbers", () => {
    expect(lintOutgoing("# Heading\ncolour #12ab and #fff")).toEqual([]);
  });

  it("finds github.com/mermaid-js links", () => {
    const text = "See https://github.com/mermaid-js/mermaid/pull/8514, www.github.com/mermaid-js/mermaid and github.com/Mermaid-JS/x.";
    expect(texts(text)).toEqual([
      "https://github.com/mermaid-js/mermaid/pull/8514,",
      "www.github.com/mermaid-js/mermaid",
      "github.com/Mermaid-JS/x.",
    ]);
  });

  it("allows the redirect host and other organisations", () => {
    expect(
      lintOutgoing(
        "https://redirect.github.com/mermaid-js/mermaid/pull/1 https://github.com/mermaid-js-fork/x https://github.com/other/mermaid-js notgithub.com/mermaid-js/x",
      ),
    ).toEqual([]);
  });

  it("finds handles and team mentions", () => {
    expect(texts("Thanks @alice and @bob-smith, cc @mermaid-js/maintainers.")).toEqual(["@alice", "@bob-smith", "@mermaid-js/maintainers"]);
  });

  it("allows an at sign in an email address or a backtick span", () => {
    const text = "Mail a@b.com or x.y+z@example.org. Code `@alice` and\n```ts\n@Decorator() class X {}\n@bob\n```\nand done";
    expect(lintOutgoing(text)).toEqual([]);
  });

  it("reads a run of N backticks as closed only by a run of exactly N, and an unclosed run as text", () => {
    expect(lintOutgoing("``a ` @x ` b``")).toEqual([]);
    expect(texts("`a``b` @x")).toEqual(["@x"]);
    expect(texts("``` @a ``")).toEqual(["@a"]);
    expect(texts("unclosed ```@carol")).toEqual(["@carol"]);
    expect(texts("lone ` @dan and `` @eve")).toEqual(["@dan", "@eve"]);
    expect(lintOutgoing("````\n``` @a\n````")).toEqual([]);
  });

  it("does not let a span reach into the next paragraph, or a fence into the middle of a line", () => {
    expect(texts("Fix ``` rendering\n\nsaid @nf\n\n```\ncode\n```\n")).toEqual(["@nf"]);
    expect(texts("a ` b\n\n@x `c`")).toEqual(["@x"]);
    expect(lintOutgoing("a `b\n@x` c")).toEqual([]);
  });

  it("reads a backslash before a backtick as a plain backtick", () => {
    expect(texts("see \\`@nf\\` here")).toEqual(["@nf"]);
    expect(lintOutgoing("see \\\\`@nf` here")).toEqual([]);
  });

  it("is quick on many runs of backticks that nothing closes", () => {
    const value = grows((n) => [
      lintOutgoing("``` ".repeat(n)).length,
      lintOutgoing("```x\n".repeat(n)).length,
      lintOutgoing(`\`${"a\n".repeat(n)}`).length,
      lintOutgoing(`${"\\".repeat(n)}\`x`).length,
      lintOutgoing("\\`".repeat(n)).length,
      lintOutgoing(`@x ${"`".repeat(n)}`).length,
    ], SMALLER);
    expect(value).toEqual([0, 0, 0, 0, 0, 1]);
  });

  it("still finds a handle next to a code span, and a handle after text in the same line", () => {
    expect(texts("`code` @dave then `more`")).toEqual(["@dave"]);
  });

  it("returns every kind in the order written, with where it starts", () => {
    const text = "@zed wrote #5 at https://github.com/mermaid-js/mermaid";
    expect(lintOutgoing(text)).toEqual([
      { kind: "handle", text: "@zed", index: 0 },
      { kind: "upstream-number", text: "#5", index: 11 },
      { kind: "upstream-link", text: "https://github.com/mermaid-js/mermaid", index: 17 },
    ]);
  });
});

describe("cleanOutgoing", () => {
  it("rewrites mentions, upstream links and bare numbers outside code", () => {
    expect(cleanOutgoing("Thanks @alice, see #12 and https://github.com/mermaid-js/mermaid/pull/5")).toBe("Thanks alice, see PR 12 and the upstream project");
    expect(cleanOutgoing("https://gist.github.com/mermaid-js/x and https://redirect.github.com/mermaid-js/m/pull/1")).toBe("the upstream project and https://redirect.github.com/mermaid-js/m/pull/1");
  });

  it("leaves code spans alone, because GitHub makes no mention or link in them", () => {
    const command = "Run `pnpm --filter @mermaid-js/conformance capture:v12 class` to see it.";
    expect(cleanOutgoing(command)).toBe(command);
    const fenced = "```sh\npnpm --filter @mermaid-js/conformance capture:v12 #7 github.com/mermaid-js/mermaid\n```\nthanks @bob";
    expect(cleanOutgoing(fenced)).toBe(fenced.replace("@bob", "bob"));
    expect(cleanOutgoing("`#7` and #8")).toBe("`#7` and PR 8");
    expect(lintOutgoing("`#7` `github.com/mermaid-js/x` `@a`")).toEqual([]);
  });

  it("cleans and lints with one reader of code spans, so a lone backtick in a title leaves nothing", () => {
    const title = "Fix ``` rendering";
    const body = `Port 7311: ${title}\n\nVerdict: As @nfield05 said in https://github.com/mermaid-js/mermaid/issues/123 (mermaid-js/mermaid#45)\n\n### Files changed\n\n\`\`\`\n a | 2 +-\n\`\`\`\n`;
    const cleaned = cleanOutgoing(body);
    expect(cleaned).toContain("As nfield05 said in the upstream project (PR 45)");
    expect(cleaned).toContain("```\n a | 2 +-\n```");
    expect(lintOutgoing(cleaned)).toEqual([]);
    // Before the clean-up the reader finds all three, whatever the lone run of backticks in the title does.
    expect(lintOutgoing(body).map((f) => f.kind)).toEqual(["handle", "upstream-link", "upstream-number"]);
    expect(cleanOutgoing("Fix ` rendering, see #4567 and ``` fences")).toBe("Fix ` rendering, see PR 4567 and ``` fences");
    expect(cleanOutgoing("see \\`@nfield05\\` here")).toBe("see \\`nfield05\\` here");
  });

  it("keeps the numbers of the copy when asked, and still rewrites a number in another repository", () => {
    expect(cleanOutgoing("7311 to #8123, see mermaid-js/mermaid#7311", { keepNumbers: true })).toBe("7311 to #8123, see PR 7311");
    expect(lintOutgoing("#8123", { keepNumbers: true })).toEqual([]);
    expect(lintOutgoing("mermaid-js/mermaid#7311", { keepNumbers: true }).map((f) => f.kind)).toEqual(["upstream-number"]);
  });
});

// Text as GitHub shows it outside code: the parser's own ranges of inline code, code blocks and HTML are blanked out.
function codeTexts(text: string): string[] {
  const found: string[] = [];
  const walk = (node: Nodes): void => {
    if (node.type === "inlineCode" || node.type === "code" || node.type === "html") {
      found.push(text.slice(node.position?.start.offset, node.position?.end.offset));
    } else if ("children" in node) node.children.forEach(walk);
  };
  walk(fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }));
  return found;
}

function live(text: string): string {
  let out = text;
  for (const code of codeTexts(text)) out = out.replace(code, (m) => m.replaceAll(/[^\n]/g, " "));
  return out;
}

const LIVE_HANDLE = /(?<![\w.+@-])@[A-Za-z0-9]/;
const LIVE_LINK = /(?<![\w./-])(?:https?:\/\/)?(?:[\w-]+\.)*github\.com\/mermaid-js/i;
const LIVE_REF = /\b[\w.-]+\/[\w.-]+#\d+\b/;

/** What GitHub would still render as a mention, an upstream link or a cross-reference in the text. */
function leaks(text: string): string[] {
  const shown = live(text).replaceAll(/redirect\.github\.com\/mermaid-js/gi, "");
  return [LIVE_HANDLE, LIVE_LINK, LIVE_REF].filter((pattern) => pattern.test(shown)).map(String);
}

/** Cleans without throwing, leaves nothing live, and keeps every piece of code as written. */
function expectCleaned(text: string): string {
  const cleaned = cleanOutgoing(text);
  expect(leaks(cleaned)).toEqual([]);
  expect(lintOutgoing(cleaned)).toEqual([]);
  expect(codeTexts(cleaned)).toEqual(codeTexts(text));
  return cleaned;
}

describe("code is read by a Markdown parser", () => {
  it("does not pair a lone backtick in one Reviewer note with a backtick in the next", () => {
    const notes = "- The parser drops the ` character in labels; @nfield05 reported it in mermaid-js/mermaid#45.\n- Check `escapeLabel` too.";
    expect(lintOutgoing(notes).map((f) => f.text)).toEqual(["@nfield05", "#45"]);
    expect(expectCleaned(notes)).toBe("- The parser drops the ` character in labels; nfield05 reported it in PR 45.\n- Check `escapeLabel` too.");
    const numbered = "1. a ` @nfield05\n2. b ` mermaid-js/mermaid#45";
    expect(expectCleaned(numbered)).toBe("1. a ` nfield05\n2. b ` PR 45");
  });

  it("ends a span at a heading, a blockquote or a fence", () => {
    expect(expectCleaned("The ` key @nfield05\n### Files changed\n` x")).toBe("The ` key nfield05\n### Files changed\n` x");
    expect(expectCleaned("The ` char\n> quoted @nfield05 mermaid-js/mermaid#45 `x`")).toBe("The ` char\n> quoted nfield05 PR 45 `x`");
    expect(expectCleaned("a ` b @nfield05\n```\ncode @keep\n```\nc ` d")).toBe("a ` b nfield05\n```\ncode @keep\n```\nc ` d");
    expect(expectCleaned("Fix:\n~~~js\nconst s = `\n~~~\nThanks @nfield05 for mermaid-js/mermaid#45, see `escape`.")).toBe(
      "Fix:\n~~~js\nconst s = `\n~~~\nThanks nfield05 for PR 45, see `escape`.",
    );
  });

  it("does not flip the fences of the rest of the body after a lone backtick", () => {
    const body = [
      "A label with a ` breaks the parser:",
      "```mermaid",
      "flowchart LR",
      '  A["`md` @inside"]',
      "```",
      "Thanks @nfield05, see mermaid-js/mermaid#45 and https://github.com/mermaid-js/mermaid/issues/45.",
      "```",
      "ok @inside",
      "```",
    ].join("\n");
    const cleaned = expectCleaned(body);
    expect(cleaned).toContain('  A["`md` @inside"]');
    expect(cleaned).toContain("ok @inside");
    expect(cleaned).toContain("Thanks nfield05, see PR 45 and the upstream project");
    const reason = "A label that holds a ` loses it:\n```mermaid\nflowchart LR\n  A[\"`**bold**`\"]\n```\n\nSame as @nfield05 in mermaid-js/mermaid#45.";
    expect(expectCleaned(reason)).toContain("Same as nfield05 in PR 45.");
  });

  it("keeps the backslash before an escaped backtick when it rewrites a link next to it", () => {
    const note = "Labels are built as \\`https://github.com/mermaid-js/mermaid/blob/develop/README.md\\` in the docs; keep `escapeLabel`.";
    expect(expectCleaned(note)).toBe("Labels are built as \\`the upstream project\\` in the docs; keep `escapeLabel`.");
    const reason = "The docs write the link as \\`https://github.com/mermaid-js/mermaid/tree/develop/packages/parser\\`, and the fix lives in `@mermaid-js/parser`.";
    expect(expectCleaned(reason)).toBe("The docs write the link as \\`the upstream project\\`, and the fix lives in `@mermaid-js/parser`.");
    expect(expectCleaned("see \\`https://github.com/mermaid-js/mermaid/issues/1\\` then `@nfield05` ok")).toBe("see \\`the upstream project\\` then `@nfield05` ok");
    expect(expectCleaned("see \\`@nfield05\\` here")).toBe("see \\`nfield05\\` here");
  });

  it("keeps a quoted command and the text next to it as written", () => {
    const captures = [
      "- Rewrote the capture with `pnpm --filter @mermaid-js/conformance capture:v12 flowchart`, because the Porter said: labels with a ` now render as text, as @nfield05 asked in mermaid-js/mermaid#45.",
      "- Rewrote the capture with `pnpm --filter @mermaid-js/conformance capture:v12 sequence`, because the Porter said: same fix.",
    ].join("\n");
    const cleaned = expectCleaned(captures);
    expect(cleaned.match(/`pnpm --filter @mermaid-js\/conformance capture:v12 \w+`/g)).toHaveLength(2);
    expect(cleaned).toContain("as nfield05 asked in PR 45.");
  });

  it("reads indented code, raw HTML and code in a list or a quote as code", () => {
    expect(cleanOutgoing("    @indented\n\n@outside")).toBe("    @indented\n\noutside");
    expect(cleanOutgoing("<!-- @hidden -->\n\n@outside")).toBe("<!-- @hidden -->\n\noutside");
    expect(cleanOutgoing("> ```\n> @quoted\n> ```\n> @live")).toBe("> ```\n> @quoted\n> ```\n> live");
    expect(cleanOutgoing("- item\n\n  ```\n  @listed\n  ```\n- @live")).toBe("- item\n\n  ```\n  @listed\n  ```\n- live");
  });

  it("changes only the matches and keeps every other character as written", () => {
    expect(cleanOutgoing("a\\*b  @x\t#9 \\\\ `c`\r\n")).toBe("a\\*b  x\tPR 9 \\\\ `c`\r\n");
    expect(cleanOutgoing("")).toBe("");
  });

  it("never throws, whatever it is given", () => {
    for (const text of ["`", "```", "\\", "\\`@a", "@", "#", "<", "\0", "\u2028@a", "`@a\n\n`", "[a]: https://github.com/mermaid-js/x\n[a]", "<a href=\"https://github.com/mermaid-js/x\">@a</a> @b"]) {
      expect(() => cleanOutgoing(text)).not.toThrow();
      expect(lintOutgoing(cleanOutgoing(text))).toEqual([]);
    }
  });

  it("cleans 2,000 random mixes of backticks, fences, bullets, headings, mentions and links", () => {
    // A small seeded generator, so a failure repeats.
    let seed = 20_261_219;
    const next = (): number => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed / 2 ** 32;
    };
    const pieces = [
      "`", "``", "```", "````", "~~~", "\\`", "\\", "\n", "\n", "\n\n", "\n- ", "\n1. ", "\n# ", "\n## ", "\n> ", "\n    ", "\n```mermaid\n", "\n```\n",
      " ", " ", "text", "word ", "@nfield05", "@mermaid-js/maintainers", "mermaid-js/mermaid#45", "owner/repo#7", "#8", "a@b.com",
      "https://github.com/mermaid-js/mermaid/issues/1", "github.com/mermaid-js/mermaid", "https://redirect.github.com/mermaid-js/mermaid/pull/1",
      "<b>", "</b>", "<!--", "-->", "[", "](", ")", "*", "_", "|",
    ];
    for (let n = 0; n < 2_000; n++) {
      let text = "";
      for (let k = 2 + Math.floor(next() * 24); k > 0; k--) text += pieces[Math.floor(next() * pieces.length)];
      const cleaned = cleanOutgoing(text);
      expect(leaks(cleaned), JSON.stringify(text)).toEqual([]);
      expect(lintOutgoing(cleaned), JSON.stringify(text)).toEqual([]);
    }
  });
});

describe("issueText", () => {
  it("joins the lines with spaces, so the text cannot start a line of its own", () => {
    expect(issueText("one\ntwo\r\n- [x] three\u2028four")).toBe("one two - three four");
  });

  it("removes comment marks and box patterns, also when removing one makes another", () => {
    expect(issueText("a <!-- fb:2026-12-21:own-merges --> b")).toBe("a fb:2026-12-21:own-merges b");
    expect(issueText("<!<!---- x --->-")).not.toMatch(/<!--|-->/);
    expect(issueText("[x] [ ] [X] ok")).toBe("ok");
    expect(issueText("[[x]x] y")).not.toMatch(/\[[ xX]\]/);
  });

  it("escapes what starts a list item, a heading, a link or HTML", () => {
    expect(issueText("- item")).toBe("\\- item");
    expect(issueText("1. item")).toBe("\\1. item");
    expect(issueText("# head")).toBe("\\# head");
    expect(issueText("---")).toBe("\\---");
    expect(issueText("<script>x</script>")).toBe("&lt;script&gt;x&lt;/script&gt;");
    expect(issueText("[a](http://x)")).toBe("\\[a\\](http://x)");
  });

  it("keeps inline code as code and escapes only a backtick that opens no span", () => {
    expect(issueText("`a`")).toBe("`a`");
    expect(issueText("makes `timeline.width` change widths (`MIGRATION.md:419`)")).toBe("makes `timeline.width` change widths (`MIGRATION.md:419`)");
    expect(issueText("``a ` b`` and `c`")).toBe("``a ` b`` and `c`");
    expect(issueText("one ` stray")).toBe("one \\` stray");
    expect(issueText("`open and `closed`")).toBe("`open and `closed\\`");
    expect(issueText("see \\`not code\\` here")).toBe("see \\`not code\\` here");
  });

  it("still escapes what can break the issue outside inline code, and leaves what is inside it as written", () => {
    expect(issueText("`<b>x</b>` and <b>y</b>")).toBe("`<b>x</b>` and &lt;b&gt;y&lt;/b&gt;");
    expect(issueText("- `a`")).toBe("\\- `a`");
    expect(issueText("`x` <!-- fb:2026-12-21:cap --> [x] ok")).toBe("`x` fb:2026-12-21:cap ok");
    expect(issueText("`a --> b`")).toBe("`a b`");
    expect(issueText("[link](u) `[k]`")).toBe("\\[link\\](u) `[k]`");
  });

  it("leaves ordinary text alone, numbers that open a sentence included", () => {
    expect(issueText("58.0%, 64.4% of 13 fixtures; -1 and 2nd")).toBe("58.0%, 64.4% of 13 fixtures; -1 and 2nd");
  });

  it("makes upstream mentions and links words", () => {
    expect(issueText("@nfield05 said see https://github.com/mermaid-js/mermaid/pull/9 and mermaid-js/mermaid#9")).toBe(
      "nfield05 said see the upstream project and PR 9",
    );
  });

  it("only turns backticks into apostrophes inside a code span", () => {
    expect(issueText("a/b`c\nd.ts", { inCode: true })).toBe("a/b'c d.ts");
    expect(issueText("[x]", { inCode: true })).toBe("");
  });
});
