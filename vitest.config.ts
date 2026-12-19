import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // The growth checks in test/fast.ts double their input until one run takes 10 ms, then time 13 runs. Under coverage,
    // with every core busy, textLint's backtick check took 46 seconds.
    testTimeout: 90_000,
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts"],
    },
  },
});
