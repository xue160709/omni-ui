import { execFileSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { join } from "node:path"

const packDir = process.argv[2]
if (!packDir) throw new Error("Usage: node scripts/verify-package-consumer.mjs <pack-dir>")

const files = readdirSync(packDir)
const corePack = files.find((file) => /^xue160709-omni-ui-core-.*\.tgz$/.test(file))
const reactPack = files.find((file) => /^xue160709-omni-ui-react-.*\.tgz$/.test(file))
const shadcnPack = files.find((file) => /^xue160709-omni-ui-shadcn-.*\.tgz$/.test(file))

if (!corePack) throw new Error("Missing @xue160709/omni-ui-core tarball.")
if (!reactPack) throw new Error("Missing @xue160709/omni-ui-react tarball.")

const core = assertTarball(join(packDir, corePack), [
  "package/dist/index.d.ts",
  "package/dist/index.js",
  "package/dist/advanced.d.ts",
  "package/dist/protocol.d.ts",
  "package/dist/server.d.ts",
  "package/dist/testing.d.ts",
  "package/package.json",
])
const react = assertTarball(join(packDir, reactPack), [
  "package/dist/index.d.ts",
  "package/dist/index.js",
  "package/dist/advanced.d.ts",
  "package/dist/ai-bridge/index.d.ts",
  "package/dist/ai-bridge/index.js",
  "package/dist/ai-bridge/internal.d.ts",
  "package/dist/ai-bridge/internal.js",
  "package/dist/devtools.d.ts",
  "package/dist/server.d.ts",
  "package/dist/testing.d.ts",
  "package/dist/styles.css",
  "package/package.json",
])

if (react.dependencies?.[core.name] !== core.version || core.version !== react.version) {
  throw new Error("React must depend on the exact Core version being released")
}
if (shadcnPack) {
  const registry = assertTarball(join(packDir, shadcnPack), [
    "package/registry/registry.json",
    "package/registry/new-york/provider.tsx",
  ])
  if (registry.version !== react.version || registry.peerDependencies?.[react.name] !== "^" + react.version) {
    throw new Error("Registry peer range must start at the current React SDK release")
  }
}

function assertTarball(tarball, expectedEntries) {
  const entries = execFileSync("tar", ["-tf", tarball], { encoding: "utf8" }).trim().split(/\r?\n/)
  for (const expected of expectedEntries) {
    if (!entries.includes(expected)) {
      throw new Error(`${tarball} is missing ${expected}`)
    }
  }
  const packageJson = execFileSync("tar", ["-xOf", tarball, "package/package.json"], {
    encoding: "utf8",
  })
  const parsed = JSON.parse(packageJson)
  if (parsed.name === "@xue160709/omni-ui-shadcn") return parsed
  if (!parsed.exports?.["."]) throw new Error(`${parsed.name} is missing root export`)
  for (const target of Object.values(parsed.exports).flatMap(value =>
    typeof value === "string" ? [value] : Object.values(value)
  )) {
    if (!entries.includes("package/" + target.replace(/^\.\//, ""))) {
      throw new Error(`${parsed.name} exports missing file ${target}`)
    }
  }
  if (parsed.name === "@xue160709/omni-ui-react") {
    if (!parsed.exports["./styles"]) throw new Error("@xue160709/omni-ui-react is missing ./styles export")
    if (!parsed.exports["./devtools"]) throw new Error("@xue160709/omni-ui-react is missing ./devtools export")
    if (!parsed.exports["./ai-bridge"]) throw new Error("@xue160709/omni-ui-react is missing ./ai-bridge export")
    if (!parsed.peerDependencies?.react || !parsed.peerDependencies?.["react-dom"]) {
      throw new Error("@xue160709/omni-ui-react peerDependencies are incomplete")
    }
  }
  return parsed
}
