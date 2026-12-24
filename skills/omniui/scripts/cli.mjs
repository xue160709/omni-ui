import { readFileSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { scan, configuredRoots } from "./scan.mjs"
import { build } from "./build.mjs"
import { source, capture } from "./collect.mjs"
import { audit } from "./audit.mjs"
import { layers } from "./layers.mjs"
import { parse, discover } from "./interface.mjs"
const [mode, a, b, ...roots] = process.argv.slice(2)
async function main() {
  switch (mode) {
    case "audit":
    case "layers": {
      const [output, flag] = roots
      if (!a || !b || !output || output.startsWith("--") || roots.length > 2 || (flag && flag !== "--check"))
        throw Error(mode + " INVENTORY ADAPTER OUTPUT [--check]")
      return (mode === "audit" ? audit : layers)(a, b, output, flag === "--check")
    }
    case "scan":
      if (a === "--config" && b && roots.length)
        return scan(
          roots.map((root) => resolve(dirname(b), root)),
          b,
        )
      if (!a || !b || a === "--config" || roots.length)
        throw Error("scan ROOT CONFIG or scan --config CONFIG ROOT [ROOT...]")
      return scan(a, b)
    case "update": {
      const configured = configuredRoots(a, JSON.parse(readFileSync(a, "utf8")))
      const removedDraftIds = configured ? scan(configured, a).removed : []
      const { removed: removedFiles, ...result } = build(a, b)
      return { ...result, removedDraftIds, removedFiles }
    }
    case "generate":
    case "check":
      return build(a, b, { check: mode === "check" })
    case "source":
      return source(a)
    case "capture":
      return capture(a, b)
    case "parse":
      return parse(readFileSync(a, "utf8"), b === "live")
    case "summary":
    case "read": {
      const index = await discover((path) => readFileSync(resolve(a, "." + path), "utf8"))
      if (mode === "summary") return index.summary()
      return b ? index.find(b) : index.rows
    }
    default:
      throw Error("expected scan, source, capture, generate, update, check, parse, read, summary, audit or layers")
  }
}
console.log(JSON.stringify(await main(), null, 2))
