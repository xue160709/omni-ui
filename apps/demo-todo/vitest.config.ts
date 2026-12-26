import react from "@vitejs/plugin-react"
import path from "node:path"
import { defineConfig } from "vitest/config"

const usePackageConsumerMode = process.env.OMNIUI_PACKAGE_CONSUMER === "1"

export default defineConfig({
  plugins: [react()],
  resolve: usePackageConsumerMode
    ? undefined
    : {
        alias: [
          {
            find: "@xue160709/omni-ui-react/styles.css",
            replacement: path.resolve(__dirname, "../../packages/react/src/styles.css"),
          },
          {
            find: "@xue160709/omni-ui-react/voice-web",
            replacement: path.resolve(__dirname, "../../packages/react/src/voice-web.ts"),
          },
          {
            find: "@xue160709/omni-ui-core/advanced",
            replacement: path.resolve(__dirname, "../../packages/core/src/advanced.ts"),
          },
          {
            find: "@xue160709/omni-ui-core",
            replacement: path.resolve(__dirname, "../../packages/core/src/index.ts"),
          },
          {
            find: "@xue160709/omni-ui-react",
            replacement: path.resolve(__dirname, "../../packages/react/src/index.ts"),
          },
        ],
      },
  test: {
    environment: "jsdom",
    // The two full-app suites each mount a renderer and advance asynchronous storage flows.
    fileParallelism: false,
    // Newer Node versions can shadow jsdom's per-origin localStorage with an unconfigured global.
    poolOptions: {
      forks: {
        execArgv: process.allowedNodeEnvironmentFlags.has("--no-experimental-webstorage")
          ? ["--no-experimental-webstorage"] : [],
      },
    },
    include: ["src/**/*.test.tsx"],
  },
})
