import { describe, expect, it } from "vitest";
import { CHROME_PATH, pngCommand } from "../src/stripPng.js";

describe("pngCommand", () => {
  it("builds the headless Chrome argv without running it", () => {
    expect(pngCommand("/tmp/run/strip-1280.svg", "/tmp/run/strip-1280.png", 1280, 640)).toEqual([
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "--headless=new",
      "--hide-scrollbars",
      "--screenshot=/tmp/run/strip-1280.png",
      "--window-size=1280,640",
      "file:///tmp/run/strip-1280.svg",
    ]);
    expect(CHROME_PATH).toContain("Google Chrome");
  });

  it("keeps spaces in the SVG path as a safe file URL", () => {
    const argv = pngCommand("/tmp/my run/strip.svg", "/tmp/my run/strip.png", 1920, 1080);
    expect(argv.at(-1)).toBe("file:///tmp/my%20run/strip.svg");
    expect(argv).toContain("--screenshot=/tmp/my run/strip.png");
    expect(argv).toContain("--window-size=1920,1080");
  });

  it("refuses a size that is not a whole number above zero", () => {
    expect(() => pngCommand("/a.svg", "/a.png", 0, 100)).toThrow("The width must be a whole number");
    expect(() => pngCommand("/a.svg", "/a.png", 100, 1.5)).toThrow("The height must be a whole number");
    expect(() => pngCommand("/a.svg", "/a.png", Number.NaN, 100)).toThrow("width");
  });
});
