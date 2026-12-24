import { readFileSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { scan } from "./scan.mjs"
import { build } from "./build.mjs"
import { source, capture } from "./collect.mjs"
import { parse, discover } from "./interface.mjs"
const [mode, a, b] = process.argv.slice(2)
async function main() {
  switch (mode) {
    case "scan":
      return scan(a, b)
    case "update": {
      const { scanRoot } = JSON.parse(readFileSync(a, "utf8"))
      if (scanRoot) scan(resolve(dirname(a), scanRoot), a)
      return build(a, b)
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
    case "read": {
      const index = await discover((path) => readFileSync(resolve(a, "." + path), "utf8"))
      return b ? index.find(b) : index.rows
    }
    default:
      throw Error("expected source, capture, generate, update, check, parse or read")
  }
}
console.log(JSON.stringify(await main(), null, 2))
