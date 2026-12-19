// The system tools this program runs, by their absolute paths, so no folder on PATH can put another program in their
// place. Tools that live outside the system folders (git, gh, pnpm, node, tirion, claude, omega) are still found on PATH.

/** `ps`, which reads the process table. */
export const PS = "/bin/ps";
/** `test`, which says whether a file exists. */
export const TEST = "/bin/test";
/** `caffeinate`, which keeps a Mac awake. */
export const CAFFEINATE = "/usr/bin/caffeinate";
/** `sandbox-exec`, which runs a command under a macOS sandbox profile. */
export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
