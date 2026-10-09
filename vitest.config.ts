import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  test: {
    // Unit tests only, no database: the send flow, attestation and limits
    // take their stores as parameters and are tested against in-memory
    // fakes. `pnpm smoke` walks the real API against a running relay.
    include: ["src/**/*.test.ts", "tests/unit/**/*.test.ts"],
    environment: "node",
    // Modules that read src/env.ts parse it on import. These values let them
    // load; nothing connects, since no test runs a query.
    env: {
      NODE_ENV: "test",
      DATABASE_URL: "postgres://test:test@127.0.0.1:1/test",
      BETTER_AUTH_SECRET: "test-secret-that-is-at-least-32-characters",
    },
  },
  resolve: {
    alias: {
      "#": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
