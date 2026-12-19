import { describe, expect, it } from "vitest";
import { CAFFEINATE, PS, SANDBOX_EXEC, TEST } from "../src/systemTools.js";

describe("system tools", () => {
  it("are run by their absolute paths in the system folders, never found on PATH", () => {
    expect([PS, TEST, CAFFEINATE, SANDBOX_EXEC]).toEqual(["/bin/ps", "/bin/test", "/usr/bin/caffeinate", "/usr/bin/sandbox-exec"]);
  });
});
