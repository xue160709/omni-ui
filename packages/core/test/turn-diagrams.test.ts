import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { canTransitionTurn, type InteractionTurnStatus } from "../src/turn"

function diagram(path: string) {
  const markdown = readFileSync(new URL("../../../" + path, import.meta.url), "utf8")
  const chart = markdown.match(/```mermaid\s+stateDiagram-v2\s+([\s\S]*?)```/)
  if (!chart) throw new Error("Missing Turn diagram in " + path)
  return chart[1].split("\n").filter(line => line.includes("-->")).map(line => line.split(":")[0].trim())
}

describe("documented Turn transitions", () => {
  const full = diagram("docs/concepts/turn-lifecycle.md")
  const states = [...new Set(full.flatMap(edge => edge.split(" --> ")))].filter(s => s !== "[*]") as InteractionTurnStatus[]

  it("matches the runtime transition table, including terminal states", () => {
    expect(states).toHaveLength(18)
    const allowed = ["[*] --> created"]
    for (const from of states) {
      for (const to of states) {
        if (canTransitionTurn(from, to)) allowed.push(from + " --> " + to)
      }
    }
    expect([...full].sort()).toEqual(allowed.sort())
  })

  it("shows the same valid subset in both READMEs", () => {
    const overview = diagram("README.md")
    expect(overview).toContain("validating --> executing")
    expect(overview).toContain("awaiting_confirmation --> ready")
    expect(diagram("README_CN.md").sort()).toEqual(overview.sort())
    expect(full).toEqual(expect.arrayContaining(overview))
  })
})
