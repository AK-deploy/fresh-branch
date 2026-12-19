import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { USAGE } from "../src/args.js";
import { isEntry, main, start } from "../src/cli.js";
import { fakeIo } from "./fakeIo.js";

const self = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

describe("main", () => {
  it("prints the usage for help and gives exit code 0", async () => {
    const io = fakeIo("/nowhere");
    expect(await main(["help"], io)).toBe(0);
    expect(io.outs).toEqual([USAGE]);
  });

  it("gives exit code 2 for a command that does not exist", async () => {
    expect(await main(["nope"], fakeIo("/nowhere"))).toBe(2);
  });
});

describe("start", () => {
  it("hands the exit code on", async () => {
    const codes: number[] = [];
    await start(["help"], fakeIo("/nowhere"), (c) => codes.push(c));
    expect(codes).toEqual([0]);
  });

  it("writes out a failure nobody caught and gives exit code 1", async () => {
    const io = fakeIo("/nowhere");
    const codes: number[] = [];
    await start(["help"], io, (c) => {
      if (codes.length === 0) {
        codes.push(c);
        throw new Error("the exit hook broke");
      }
      codes.push(c);
    });
    expect(io.errs).toEqual(["the exit hook broke"]);
    expect(codes).toEqual([0, 1]);
    const io2 = fakeIo("/nowhere");
    await start(["help"], io2, () => {
      throw "plain text";
    }).catch(() => undefined);
    expect(io2.errs[0]).toBe("plain text");
  });
});

describe("isEntry", () => {
  it("is true only for the file node was started with", () => {
    expect(isEntry(self, self)).toBe(true);
    expect(isEntry(undefined, self)).toBe(false);
    expect(isEntry("/no/such/file.js", self)).toBe(false);
    expect(isEntry(fileURLToPath(new URL("../src/args.ts", import.meta.url)), self)).toBe(false);
  });
});
