import { describe, expect, it } from "vitest"
import {
  createInteractionSnapshot,
  createInteractionTurn,
  createSnapshotAnchor,
} from "@xue160709/omni-ui-core/advanced"
import { countIllegalTurnTransitions } from "../src/devtools"

describe("DevTools diagnostics", () => {
  it("counts illegal turn transitions from phase history", () => {
    const turn = createTestTurn()
    const corrupted = {
      ...turn,
      phaseHistory: [
        { name: "created", startedAt: 1, outcome: "created" },
        { name: "resolution", startedAt: 2, outcome: "resolving" },
        { name: "result", startedAt: 3, outcome: "committed" },
        { name: "resolution", startedAt: 4, outcome: "resolving" },
      ],
    } satisfies typeof turn

    expect(countIllegalTurnTransitions(corrupted)).toBe(2)
  })

  it("does not count the implicit ready step before dispatch phases", () => {
    const turn = createTestTurn()
    const committed = {
      ...turn,
      status: "committed" as const,
      phaseHistory: [
        { name: "created", startedAt: 1, outcome: "created" },
        { name: "resolution", startedAt: 2, outcome: "resolving" },
        { name: "validation", state: "started", startedAt: 3, outcome: "started" },
        { name: "execution", state: "started", startedAt: 4, outcome: "started" },
        { name: "verification", state: "started", startedAt: 5, outcome: "started" },
        { name: "result", startedAt: 6, outcome: "committed" },
      ],
    } satisfies typeof turn

    expect(countIllegalTurnTransitions(committed)).toBe(0)
  })
})

function createTestTurn() {
  const snapshot = createInteractionSnapshot({
    stateVersion: 1,
    visibleObjects: [],
  })
  return createInteractionTurn({
    id: "turn_devtools",
    source: "text",
    input: { kind: "text", text: "test", receivedAt: 1 },
    anchor: createSnapshotAnchor(snapshot, { capturedAt: 1 }),
    now: 1,
  })
}
