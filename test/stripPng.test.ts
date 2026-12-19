import { describe, expect, it } from "vitest";
import { CHROME_PATH, PNG_TIMEOUT_MS, pngCommand, svgSize } from "../src/stripPng.js";

describe("svgSize", () => {
  it("reads the width and height of the root element, with or without px", () => {
    expect(svgSize('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="903" viewBox="0 0 10 10">')).toEqual({ width: 1280, height: 903 });
    expect(svgSize("<?xml version='1.0'?>\n<svg height='640.2px' width='1280px'><svg width='5' height='5'>")).toEqual({ width: 1280, height: 641 });
  });

  it("does not take a stroke-width or a nested element for the picture's size", () => {
    expect(svgSize('<svg stroke-width="9" viewBox="0 0 800 600"><rect width="1" height="1"/></svg>')).toEqual({ width: 800, height: 600 });
  });

  it("falls back to the viewBox when the root has no usable width and height", () => {
    expect(svgSize('<svg viewBox="0 0 1000 250">')).toEqual({ width: 1000, height: 250 });
    expect(svgSize('<svg width="100%" height="100%" viewBox="0,0,960,480">')).toEqual({ width: 960, height: 480 });
    expect(svgSize('<svg width="1280" viewBox="0 0 400 300">')).toEqual({ width: 400, height: 300 });
  });

  it("is null when the root names no size", () => {
    expect(svgSize("<svg>")).toBeNull();
    expect(svgSize('<svg viewBox="0 0 0 10">')).toBeNull();
    expect(svgSize('<svg viewBox="0 0 10">')).toBeNull();
    expect(svgSize("not an svg")).toBeNull();
  });

  it("reads a long run of spaces between the number and the unit quickly and correctly", () => {
    const spaces = " ".repeat(100_000);
    const started = Date.now();
    expect(svgSize(`<svg width="  1280${spaces}px  " height="\t903 px">`)).toEqual({ width: 1280, height: 903 });
    expect(svgSize(`<svg width="1280${spaces}%" height="903">`)).toBeNull();
    expect(svgSize(`<svg width="${spaces}px" height="903">`)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("reads plain, padded and fractional lengths and rejects percentages, bare units and empty values", () => {
    expect(svgSize('<svg width="1280" height=" 903px ">')).toEqual({ width: 1280, height: 903 });
    expect(svgSize('<svg width="1280.5" height="10">')).toEqual({ width: 1281, height: 10 });
    expect(svgSize('<svg width="100%" height="10">')).toBeNull();
    expect(svgSize('<svg width="px" height="10">')).toBeNull();
    expect(svgSize('<svg width="" height="10">')).toBeNull();
  });

  it("gives a size pngCommand accepts, and the render gets a minute", () => {
    const size = svgSize('<svg width="1280" height="903.5">')!;
    expect(pngCommand("/a.svg", "/a.png", size.width, size.height)).toContain("--window-size=1280,904");
    expect(PNG_TIMEOUT_MS).toBe(60_000);
  });
});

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
