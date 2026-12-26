const specifiers = [
  "@xue160709/omni-ui-core",
  "@xue160709/omni-ui-core/advanced",
  "@xue160709/omni-ui-core/protocol",
  "@xue160709/omni-ui-core/server",
  "@xue160709/omni-ui-core/testing",
  "@xue160709/omni-ui-react",
  "@xue160709/omni-ui-react/advanced",
  "@xue160709/omni-ui-react/ai-bridge",
  "@xue160709/omni-ui-react/devtools",
  "@xue160709/omni-ui-react/server",
  "@xue160709/omni-ui-react/testing",
  "@xue160709/omni-ui-react/voice-web",
]

for (const specifier of specifiers) {
  const entry = await import(specifier)
  if (specifier === "@xue160709/omni-ui-core" || specifier.endsWith("omni-ui-core/advanced")) {
    for (const key of ["measureContext","fitContext","resolveSelector","selectionMatches","selectionSession"]) {
      if (typeof entry[key] !== "function") throw new Error("Missing " + key + " on " + specifier)
    }
  }
  if (specifier.endsWith("/ai-bridge") && typeof entry.useAiBridge !== "function") {
    throw new Error("Missing useAiBridge on the optional React entry.")
  }
  if (specifier === "@xue160709/omni-ui-react" && "useAiBridge" in entry) {
    throw new Error("Keep the AI bridge on its own entry.")
  }
}

console.log(`Verified native Node ESM imports for ${specifiers.length} OmniUI entrypoints.`)
