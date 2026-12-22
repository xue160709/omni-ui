// Regression expectations for the desktop scenarios originally observed on 0.2.1.
import { defineConfig } from "vitest/config"
import path from "node:path"

export default defineConfig({
  root: __dirname,
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      "@xue160709/omni-ui-core/advanced": path.resolve(__dirname, "../../../packages/core/src/advanced.ts"),
      "@xue160709/omni-ui-core": path.resolve(__dirname, "../../../packages/core/src/index.ts"),
    },
  },
  test: { environment: "jsdom", include: ["*.probe.tsx"] },
})
