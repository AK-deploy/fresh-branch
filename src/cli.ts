#!/usr/bin/env node
// The program's front door: `fresh-branch <command>`. Product design: section 9 "Judge experience".
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCli } from "./commands.js";
import { realIo, stopCommandsOnSignals } from "./realDeps.js";
import type { Io } from "./realDeps.js";

/** Runs the program with the given arguments and outside world. Returns the exit code. */
export async function main(argv: readonly string[], io: Io): Promise<number> {
  return runCli(argv, io);
}

/** True when this file is the one node was started with, not one a test imported. */
export function isEntry(entry: string | undefined, self: string): boolean {
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(self);
  } catch {
    return false;
  }
}

/** Runs the program and hands the exit code to `exitWith`. A failure nobody caught is written out and gives code 1. */
export async function start(argv: readonly string[], io: Io, exitWith: (code: number) => void): Promise<void> {
  try {
    exitWith(await main(argv, io));
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    exitWith(1);
  }
}

const self = fileURLToPath(import.meta.url);
if (isEntry(process.argv[1], self)) {
  // The worker and the supervisor both stop the commands they started when they are stopped on purpose.
  stopCommandsOnSignals(process);
  void start(process.argv.slice(2), realIo(process.cwd(), process.env, self), (code) => {
    process.exitCode = code;
  });
}
