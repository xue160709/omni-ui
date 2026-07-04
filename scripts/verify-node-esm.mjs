const specifiers = [
  "@omni-ui/core",
  "@omni-ui/core/advanced",
  "@omni-ui/core/protocol",
  "@omni-ui/core/server",
  "@omni-ui/core/testing",
  "@omni-ui/react",
  "@omni-ui/react/advanced",
  "@omni-ui/react/devtools",
  "@omni-ui/react/server",
  "@omni-ui/react/testing",
  "@omni-ui/react/voice-web",
]

for (const specifier of specifiers) {
  await import(specifier)
}

console.log(`Verified native Node ESM imports for ${specifiers.length} OmniUI entrypoints.`)
