import { defineConfig } from "vitest/config"
import path from "node:path"

export default defineConfig({
  resolve: {
    alias: {
      "@xue160709/omni-ui-core/advanced": path.resolve(__dirname, "../core/src/advanced.ts"),
      "@xue160709/omni-ui-core": path.resolve(__dirname, "../core/src/index.ts"),
    },
  },
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.tsx"],
  },
})
