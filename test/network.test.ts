import { describe, expect, it } from "vitest";
import { FIRST_NETWORK_WAIT_MS, LONG_OUTAGE_MS, MAX_NETWORK_WAIT_MS, STARTUP_NETWORK_LIMIT_MS, nextNetworkWait, outageMinutes, retryTransient, waitSentence } from "../src/network.js";
import { FakeClock } from "./fakeCrew.js";

const MINUTE = 60_000;
const offline = () => new Error("fatal: unable to access 'https://github.com/me/copy/': Could not resolve host: github.com");

describe("nextNetworkWait", () => {
  it("waits 30 s first, doubles, and never waits more than 5 min", () => {
    const waits: number[] = [];
    let wait: number | null = null;
    for (let i = 0; i < 7; i += 1) waits.push((wait = nextNetworkWait(wait)));
    expect(waits).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000]);
    expect(nextNetworkWait(0)).toBe(FIRST_NETWORK_WAIT_MS);
    expect(MAX_NETWORK_WAIT_MS).toBe(5 * MINUTE);
    expect(LONG_OUTAGE_MS).toBe(45 * MINUTE);
    expect(STARTUP_NETWORK_LIMIT_MS).toBe(10 * MINUTE);
  });
});

describe("outageMinutes", () => {
  it("gives the minutes to one decimal", () => {
    expect(outageMinutes(0, 210_000)).toBe(3.5);
    expect(outageMinutes(0, 100_000)).toBe(1.7);
  });
});

describe("retryTransient", () => {
  it("tries again through a 2-minute outage and returns the answer", async () => {
    const clock = new FakeClock("2026-12-21T19:00:00+05:30");
    const clearsAt = clock.ms + 2 * MINUTE;
    const heard: number[] = [];
    let calls = 0;
    const value = await retryTransient(
      async () => {
        calls += 1;
        if (clock.ms < clearsAt) throw offline();
        return "ok";
      },
      clock,
      10 * MINUTE,
      (ms) => heard.push(ms),
    );
    expect(value).toBe("ok");
    expect(calls).toBe(4);
    expect(heard).toEqual([30_000, 60_000, 120_000]);
    expect(clock.sleeps).toEqual(heard);
  });

  it("throws a failure that is not transient at once", async () => {
    const clock = new FakeClock("2026-12-21T19:00:00+05:30");
    const denied = new Error("git@github.com: Permission denied (publickey).");
    await expect(retryTransient(async () => Promise.reject(denied), clock, 10 * MINUTE)).rejects.toBe(denied);
    expect(clock.sleeps).toEqual([]);
  });

  it("gives up after the limit with the last failure, never waiting past it", async () => {
    const clock = new FakeClock("2026-12-21T19:00:00+05:30");
    const start = clock.ms;
    await expect(retryTransient(async () => Promise.reject(offline()), clock, 10 * MINUTE)).rejects.toThrow("Could not resolve host");
    expect(clock.ms - start).toBe(10 * MINUTE);
    expect(clock.sleeps).toEqual([30_000, 60_000, 120_000, 240_000, 150_000]);
  });
});

describe("waitSentence", () => {
  it("says what waits, for how long, and why", () => {
    expect(waitSentence("The start-up check of git", 30_000, offline())).toBe(
      "The start-up check of git could not reach the network, so it is tried again in 30 seconds. fatal: unable to access 'https://github.com/me/copy/': Could not resolve host: github.com.",
    );
    expect(waitSentence("6970: open_pr", 120_000, new Error("HTTP 502: Bad Gateway."))).toBe("6970: open_pr could not reach the network, so it is tried again in 2 minutes. HTTP 502: Bad Gateway.");
  });
});
