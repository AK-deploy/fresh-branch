// The ledger store that the program uses: one text file, appended to.
import { appendFileSync, readFileSync } from "node:fs";
import type { LedgerStore } from "./ledger.js";

export function createFileStore(path: string): LedgerStore {
  return {
    append(text) {
      appendFileSync(path, text, "utf8");
    },
    read() {
      try {
        return readFileSync(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
      }
    },
  };
}
