import { resolve } from "node:path"
import { defineConfig } from "vitest/config"

// Run against source on a fresh checkout. Vite's production build uses the package exports.
const source = (name: string) => resolve(__dirname, "../../packages", name)
export default defineConfig({
  resolve:
    process.env.OMNIUI_PACKAGE_CONSUMER === "1"
      ? undefined
      : {
          alias: {
            "@xue160709/omni-ui-react/ai-bridge": source("react/src/ai-bridge/index.ts"),
            "@xue160709/omni-ui-react": source("react/src/index.ts"),
            "@xue160709/omni-ui-core/advanced": source("core/src/advanced.ts"),
            "@xue160709/omni-ui-core": source("core/src/index.ts"),
          },
        },
  test: { environment: "jsdom" },
})
