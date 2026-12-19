import { describe, expect, it } from "vitest";
import { cleanOutgoing, issueText, lintOutgoing } from "../src/textLint.js";
import { LONG, grows } from "./fast.js";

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
    ]);
    expect(value).toEqual([[3 + 2 * LONG], [40], false, true]);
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
    ]);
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
    expect(issueText("`a`")).toBe("\\`a\\`");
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
