import { describe, expect, it } from "vitest";
import { lintOutgoing } from "../src/textLint.js";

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
    const text = "Mail a@b.com or x.y+z@example.org. Code `@alice` and\n```ts\n@Decorator() class X {}\n@bob\n```\nand unclosed ```@carol";
    expect(lintOutgoing(text)).toEqual([]);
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
