import { execFileSync } from "node:child_process"
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createHash } from "node:crypto"

// Never clear a shared temp path: two release checks must not overwrite each other's artifacts.
const directory = mkdtempSync(join(tmpdir(), "omni-ui-pack-"))
const npm = process.env.npm_execpath
if (!npm) throw new Error("Run npm run verify:package-consumer from the repository root.")
const options = {
  stdio: "inherit",
  env: { ...process.env, npm_config_cache: join(directory, "cache") },
}
const packages = ["core", "react"]
const paths = []
for (const name of packages) {
  const manifest = JSON.parse(readFileSync(`packages/${name}/package.json`, "utf8"))
  execFileSync(process.execPath, [
    npm, "pack", "--silent", "--offline", "--ignore-scripts", "--workspace", manifest.name,
    "--pack-destination", directory,
  ], options)
  const filename = `xue160709-omni-ui-${name}-${manifest.version}.tgz`
  const path = join(directory, filename)
  paths.push(path)
  console.log(filename, "sha512-" + createHash("sha512").update(readFileSync(path)).digest("base64"))
}
execFileSync(process.execPath, ["scripts/verify-package-consumer.mjs", directory], options)

// Use the actual packed modules, outside the workspace's aliases. Supply only the host's React peers.
writeFileSync(join(directory, "package.json"), JSON.stringify({ private: true, type: "module" }))
execFileSync(process.execPath, [
  npm, "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps",
  "--workspaces=false", ...paths,
], { ...options, cwd: directory })
for (const peer of ["react", "react-dom", "@types"]) {
  symlinkSync(resolve("node_modules", peer), join(directory, "node_modules", peer), "junction")
}
copyFileSync("scripts/verify-node-esm.mjs", join(directory, "verify-node-esm.mjs"))
execFileSync(process.execPath, ["verify-node-esm.mjs"], { ...options, cwd: directory })
copyFileSync("examples/react-ai-bridge/src/App.tsx", join(directory, "App.tsx"))
for (const [module, resolution] of [["ESNext", "Bundler"], ["NodeNext", "NodeNext"], ["Node16", "Node16"]]) {
  execFileSync(process.execPath, [
    resolve("node_modules/typescript/bin/tsc"), "--noEmit", "--strict", "--jsx", "react-jsx",
    "--target", "ES2022", "--module", module, "--moduleResolution", resolution, "--types", "react,react-dom",
    "App.tsx",
  ], { ...options, cwd: directory })
  console.log("Packed consumer typecheck passed:", resolution)
}
// The Electron fixture starts from CommonJS. Type-checking an ESM renderer
// alone won't catch a loader that rewrites the SDK import to require().
writeFileSync(join(directory, "desktop.cts"), `
async function main() {
  const { splitReorderDestination, extractOrdinal } = await import("@xue160709/omni-ui-core/advanced")
  const { useAiBridge } = await import("@xue160709/omni-ui-react/ai-bridge")
  const request = "把第20条排到第一位"
  if (splitReorderDestination(request)?.position !== 1 || extractOrdinal(request) !== 20 ||
      typeof useAiBridge !== "function") throw Error("Desktop SDK import or rank resolution failed")
}
main().catch(error => { console.error(error); process.exitCode = 1 })
`)
execFileSync(process.execPath, [
  resolve("node_modules/typescript/bin/tsc"), "--strict", "--target", "ES2022",
  "--module", "NodeNext", "--moduleResolution", "NodeNext", "--types", "node,react,react-dom", "desktop.cts",
], { ...options, cwd: directory })
execFileSync(process.execPath, ["desktop.cjs"], { ...options, cwd: directory })
console.log("Packed desktop consumer passed: CommonJS with native dynamic import")
console.log("Verified release tarballs:", directory)
