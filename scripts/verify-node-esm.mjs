const specifiers = [
  "@xue160709/omni-ui-core",
  "@xue160709/omni-ui-core/advanced",
  "@xue160709/omni-ui-core/protocol",
  "@xue160709/omni-ui-core/server",
  "@xue160709/omni-ui-core/testing",
  "@xue160709/omni-ui-react",
  "@xue160709/omni-ui-react/advanced",
  "@xue160709/omni-ui-react/devtools",
  "@xue160709/omni-ui-react/server",
  "@xue160709/omni-ui-react/testing",
  "@xue160709/omni-ui-react/voice-web",
]

for (const specifier of specifiers) {
  await import(specifier)
}

console.log(`Verified native Node ESM imports for ${specifiers.length} OmniUI entrypoints.`)
