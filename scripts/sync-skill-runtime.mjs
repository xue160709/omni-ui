// Install dependency-free Core modules in the copyable Skill.
import { readFileSync, writeFileSync } from "node:fs"
for (const name of ["selection", "vocabulary"]) {
  for (const [source, target] of [["js", "mjs"], ["d.ts", "d.mts"]]) {
    const path = "skills/omniui/scripts/" + name + "." + target
    const data = "// Generated from packages/core/src/" + name + ".ts by npm run sync:skill.\n" +
      readFileSync("packages/core/dist/" + name + "." + source, "utf8")
    if (process.argv.includes("--check")) {
      if (readFileSync(path, "utf8") !== data) throw Error("Stale Skill runtime. Run npm run sync:skill")
    } else writeFileSync(path, data)
  }
}
