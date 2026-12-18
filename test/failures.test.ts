import { describe, expect, it } from "vitest";
import { NightStopped, TirionStopped, TransientError, firstSentence, isTransient } from "../src/failures.js";

describe("isTransient", () => {
  it("is true for the network, a time-out and a 5xx answer", () => {
    expect(isTransient(new TransientError("x"))).toBe(true);
    expect(isTransient(new Error("gh: HTTP 502 Bad Gateway"))).toBe(true);
    expect(isTransient(new Error("sonarcloud.io answered 503 for /api/qualitygates."))).toBe(true);
    expect(isTransient(new Error("fetch failed"))).toBe(true);
    expect(isTransient(Object.assign(new Error("oops"), { code: "ECONNRESET" }))).toBe(true);
    expect(isTransient("The request timed out")).toBe(true);
  });

  it("is false for the item's own trouble and for whole-night causes", () => {
    expect(isTransient(new Error("sonarcloud.io answered 404 for /api/x."))).toBe(false);
    expect(isTransient(new Error("The answer was not JSON."))).toBe(false);
    expect(isTransient(new NightStopped("network down"))).toBe(false);
    expect(isTransient(new TirionStopped("timed_out", "timed out"))).toBe(false);
  });
});

describe("firstSentence", () => {
  it("keeps the first sentence of a message", () => {
    expect(firstSentence(new Error("The worktree is broken. Nothing else."))).toBe("The worktree is broken.");
    expect(firstSentence(new Error("no full stop here"))).toBe("no full stop here.");
    expect(firstSentence("Line one\n  goes on. Two.")).toBe("Line one goes on.");
    expect(firstSentence(new Error(""))).toBe("It failed without saying why.");
  });
});

describe("TirionStopped", () => {
  it("carries the classification and the reset time", () => {
    const stop = new TirionStopped("window_limit", "Limit.", 123);
    expect([stop.name, stop.classification, stop.resetAt]).toEqual(["TirionStopped", "window_limit", 123]);
    expect(new TirionStopped("failed", "x").resetAt).toBeNull();
  });
});
