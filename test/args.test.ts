import { describe, expect, it } from "vitest";
import { UsageError, parseArgs, validDate } from "../src/args.js";
import { FAST_MS, LONG, timed } from "./fast.js";

describe("a run folder with a long run of slashes", () => {
  it("drops the slashes at its end as before, and is quick when the run does not reach the end", () => {
    expect(parseArgs(["judge-replay", "runs/x///"])).toEqual({ name: "judge-replay", dir: "runs/x" });
    const hostile = `runs${"/".repeat(LONG)}x`;
    const { value, ms } = timed(() => parseArgs(["judge-replay", hostile]));
    expect(value).toEqual({ name: "judge-replay", dir: hostile });
    expect(ms).toBeLessThan(FAST_MS);
  });
});

const bad = (argv: string[]): string => {
  try {
    parseArgs(argv);
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return (error as Error).message;
  }
  throw new Error("expected a usage error");
};

describe("parseArgs", () => {
  it("gives help for no command and for the help words", () => {
    for (const argv of [[], ["help"], ["--help"], ["-h"]]) expect(parseArgs(argv)).toEqual({ name: "help" });
  });

  it("reads run with a date and an end time", () => {
    expect(parseArgs(["run", "--date", "2026-12-21", "--end", "02:00"])).toEqual({ name: "run", date: "2026-12-21", end: "02:00" });
  });

  it("reads every optional run flag, in both spellings", () => {
    const cmd = parseArgs(["run", "--date=2026-12-21", "--end", "02:00", "--copy", "a/b", "--upstream", "c/d", "--project", "p", "--issue", "3", "--only-pr", "7", "--pin", "08e038d"]);
    expect(cmd).toEqual({ name: "run", date: "2026-12-21", end: "02:00", copy: "a/b", upstream: "c/d", project: "p", issue: 3, onlyPr: 7, pin: "08e038d" });
  });

  it("reads the worker the supervisor starts with the same flags", () => {
    expect(parseArgs(["worker", "--date", "2026-12-21", "--end", "23:30"])).toMatchObject({ name: "worker", end: "23:30" });
  });

  it("reads report, judge-replay and verify", () => {
    expect(parseArgs(["report", "--date", "2026-12-21"])).toEqual({ name: "report", date: "2026-12-21" });
    expect(parseArgs(["judge-replay", "runs/2026-12-21/"])).toEqual({ name: "judge-replay", dir: "runs/2026-12-21" });
    expect(parseArgs(["judge-replay", "runs/x", "--copy", "a/b", "--project", "k"])).toEqual({ name: "judge-replay", dir: "runs/x", copy: "a/b", project: "k" });
    expect(parseArgs(["verify", "7311"])).toEqual({ name: "verify", pr: 7311 });
    expect(parseArgs(["verify", "#7311"])).toEqual({ name: "verify", pr: 7311 });
  });

  it("reads pull-the-plug with its default minutes, and with a pull request", () => {
    expect(parseArgs(["pull-the-plug", "--kill-at", "push", "--target", "me/empty"])).toEqual({ name: "pull-the-plug", killAt: "push", target: "me/empty", minutes: 30 });
    expect(parseArgs(["pull-the-plug", "--kill-at", "open-pr", "--target", "me/empty", "--pr", "7311", "--minutes", "10"])).toMatchObject({ pr: 7311, minutes: 10 });
  });

  it("says what is wrong with a command that does not exist", () => {
    expect(bad(["dance"])).toContain("not one this program has");
  });

  it("refuses a missing, repeated or unknown option", () => {
    expect(bad(["run", "--end", "02:00"])).toContain("--date is required");
    expect(bad(["run", "--date"])).toContain("needs a value");
    expect(bad(["run", "--date", "--end", "02:00"])).toContain("needs a value");
    expect(bad(["run", "--date", "2026-12-21", "--date", "2026-12-22", "--end", "02:00"])).toContain("given twice");
    expect(bad(["run", "--date", "2026-12-21", "--end", "02:00", "--nope", "1"])).toContain("not one this command takes");
    expect(bad(["run", "stray", "--date", "2026-12-21", "--end", "02:00"])).toContain("takes no argument without a name");
  });

  it("refuses a date or time that is not real", () => {
    expect(bad(["run", "--date", "21-12-2026", "--end", "02:00"])).toContain("yyyy-mm-dd");
    expect(bad(["run", "--date", "2026-02-30", "--end", "02:00"])).toContain("yyyy-mm-dd");
    expect(bad(["run", "--date", "2026-12-21", "--end", "25:00"])).toContain("HH:MM");
    expect(bad(["run", "--date", "2026-12-21", "--end", "2am"])).toContain("HH:MM");
    expect(bad(["report", "--date", "tomorrow"])).toContain("yyyy-mm-dd");
  });

  it("refuses repos, numbers and pins that are written wrong", () => {
    const base = ["run", "--date", "2026-12-21", "--end", "02:00"];
    expect(bad([...base, "--copy", "nowhere"])).toContain("owner/repo");
    expect(bad([...base, "--upstream", "a b/c"])).toContain("owner/repo");
    expect(bad([...base, "--issue", "0"])).toContain("whole number above zero");
    expect(bad([...base, "--issue", "x"])).toContain("whole number above zero");
    expect(bad([...base, "--pin", "xyz"])).toContain("seven hexadecimal");
  });

  it("needs a folder for judge-replay and a number for verify", () => {
    expect(bad(["judge-replay"])).toContain("needs a run folder");
    expect(bad(["judge-replay", "a", "b"])).toContain("one run folder");
    expect(bad(["verify"])).toContain("needs a pull request number");
    expect(bad(["verify", "abc"])).toContain("not a pull request number");
    expect(bad(["verify", "1", "2"])).toContain("one pull request number");
  });

  it("needs a known step and a target for pull-the-plug", () => {
    expect(bad(["pull-the-plug", "--target", "a/b"])).toContain("--kill-at is required");
    expect(bad(["pull-the-plug", "--kill-at", "lunch", "--target", "a/b"])).toContain("is not one of");
    expect(bad(["pull-the-plug", "--kill-at", "push"])).toContain("--target is required");
    expect(bad(["pull-the-plug", "--kill-at", "push", "--target", "ab"])).toContain("owner/repo");
    expect(bad(["pull-the-plug", "extra", "--kill-at", "push", "--target", "a/b"])).toContain("takes no argument");
  });
});

describe("the kill timer's options", () => {
  const base = ["--date", "2026-12-21", "--end", "02:00"];

  it("reads --kill-on and --kill-before on run, and gives no timer without them", () => {
    expect(parseArgs(["run", ...base, "--kill-on", "push", "--kill-before", "23:30"])).toEqual({ name: "run", date: "2026-12-21", end: "02:00", killOn: "push", killBefore: "23:30" });
    for (const kind of ["push", "open-pr", "tirion"]) expect(parseArgs(["run", ...base, "--kill-on", kind, "--kill-before", "23:30"])).toMatchObject({ killOn: kind });
    expect(parseArgs(["run", ...base])).not.toHaveProperty("killOn");
  });

  it("refuses one of the two alone, an unknown kind, a bad time, and the options on the worker", () => {
    expect(bad(["run", ...base, "--kill-on", "push"])).toContain("go together");
    expect(bad(["run", ...base, "--kill-before", "23:30"])).toContain("go together");
    expect(bad(["run", ...base, "--kill-on", "merge", "--kill-before", "23:30"])).toContain("is not one of push, open-pr, tirion");
    expect(bad(["run", ...base, "--kill-on", "push", "--kill-before", "25:00"])).toContain("HH:MM");
    expect(bad(["worker", ...base, "--kill-on", "push", "--kill-before", "23:30"])).toContain("not one this command takes");
  });

  it("reads the timer command the run starts", () => {
    const timer = ["timer", "--date", "2026-12-21", "--kill-on", "open-pr", "--kill-before", "23:30"];
    expect(parseArgs(timer)).toEqual({ name: "timer", date: "2026-12-21", killOn: "open-pr", killBefore: "23:30" });
    expect(parseArgs([...timer, "--since", "2026-12-21T19:00:00.000+05:30"])).toMatchObject({ since: "2026-12-21T19:00:00.000+05:30" });
    // The worker's id is read from the run folder when the timer kills, so the timer is given none.
    expect(bad([...timer, "--pid", "4242"])).toContain("--pid");
    expect(bad([...timer, "--since", "yesterday"])).toContain("is not a date and time");
    expect(bad(["timer", "stray", ...timer.slice(1)])).toContain("takes no argument");
  });
});

describe("validDate", () => {
  it("accepts real days and refuses the rest", () => {
    expect(validDate("2026-12-21")).toBe(true);
    expect(validDate("2028-02-29")).toBe(true);
    expect(validDate("2026-02-29")).toBe(false);
    expect(validDate("2026-13-01")).toBe(false);
    expect(validDate("")).toBe(false);
  });
});
