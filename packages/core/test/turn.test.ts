import { describe, expect, it } from "vitest"
import {
  canTransitionTurn,
  createInteractionTurn,
  transitionTurn,
  type SnapshotAnchor,
  type TextInput,
} from "../src/advanced"

const anchor: SnapshotAnchor = {
  snapshotId: "snapshot_1",
  stateVersion: 1,
  contextHash: "context_a",
  focusRevision: 0,
  capturedAt: 100,
}

const input: TextInput = {
  kind: "text",
  text: "完成第一个",
  receivedAt: 101,
}

describe("interaction turn", () => {
  it("creates a stable turn shell for later resolver and dispatcher stages", () => {
    const turn = createInteractionTurn({
      id: "turn_1",
      source: "text",
      input,
      anchor,
      now: 102,
    })

    expect(turn).toMatchObject({
      id: "turn_1",
      revision: 0,
      status: "created",
      source: "text",
      hypotheses: [],
      candidates: [],
      createdAt: 102,
      updatedAt: 102,
    })
  })

  it("advances allowed state transitions with revision updates", () => {
    const turn = createInteractionTurn({
      id: "turn_1",
      source: "text",
      input,
      anchor,
      now: 102,
    })
    const resolving = transitionTurn(turn, {
      type: "resolution.started",
      status: "resolving",
      at: 103,
    })
    const ready = transitionTurn(resolving, {
      type: "resolution.completed",
      status: "ready",
      at: 104,
      decision: {
        candidateId: "candidate_1",
        hypothesisId: "hypothesis_1",
        targetId: "todo_1",
        actionId: "todo.complete",
        params: {},
        score: 0.92,
        confidenceMargin: 0.2,
        evidence: [],
        contextEpoch: 0,
        decidedAt: 104,
      },
    })

    expect(canTransitionTurn("created", "resolving")).toBe(true)
    expect(ready.status).toBe("ready")
    expect(ready.revision).toBe(2)
    expect(ready.updatedAt).toBe(104)
    expect(ready.decision?.targetId).toBe("todo_1")
  })

  it("rejects illegal state transitions", () => {
    const turn = createInteractionTurn({
      id: "turn_1",
      source: "text",
      input,
      anchor,
      now: 102,
    })

    expect(canTransitionTurn("created", "committed")).toBe(false)
    expect(() =>
      transitionTurn(turn, {
        type: "dispatch.completed",
        status: "committed",
      })
    ).toThrow(/Illegal turn transition/)
  })

  it("allows newly created turns to be superseded or expired", () => {
    const turn = createInteractionTurn({
      id: "turn_1",
      source: "text",
      input,
      anchor,
      now: 102,
    })

    expect(canTransitionTurn("created", "superseded")).toBe(true)
    expect(canTransitionTurn("created", "expired")).toBe(true)
    expect(
      transitionTurn(turn, {
        type: "turn.superseded",
        status: "superseded",
        supersededBy: "turn_2",
      })
    ).toMatchObject({
      status: "superseded",
      supersededBy: "turn_2",
    })
    expect(
      transitionTurn(turn, {
        type: "turn.expired",
        status: "expired",
      })
    ).toMatchObject({
      status: "expired",
    })
  })
})

describe("dispatch phase boundary", () => {
  const turn = createInteractionTurn({ id: "phases", source: "text", input, anchor, now: 1 })
  const phase = { phase: "execution", state: "started", at: 3 } as const
  it.each(["committed","unverified","pending","noop","rejected","failed","cancelled","superseded","expired"] as const)(
    "cannot append phases or edit %s", status => {
      expect(() => transitionTurn({ ...turn, status }, {
        type: "turn.cancelled", status, inputRevision: 100, dispatchPhase: phase,
      } as Parameters<typeof transitionTurn>[1])).toThrow(/Illegal turn transition/)
    }
  )
  it("only appends matching phases, ignores duplicates and cannot rewrite the decision", () => {
    const validating = { ...turn, status: "validating" as const }
    const event = { type: "dispatch.phase", status: "executing", dispatchPhase: phase, at: 3 } as const
    expect(() => transitionTurn(validating, { ...event, status: "validating" })).toThrow()
    const executing = transitionTurn(validating, event)
    expect(transitionTurn(executing, event)).toBe(executing)
    const settled = transitionTurn(executing, {
      ...event, inputRevision: 123, dispatchPhase: { ...phase, at: 4, state: "completed" },
    })
    expect(settled.inputRevision).toBe(0)
    expect(settled.revision).toBe(2)
    expect(() => transitionTurn(settled, event)).toThrow()
  })
  it("clarification requires re-resolution before readiness", () => {
    const asking = { ...turn, status: "needs_clarification" as const }
    const ready = { type: "clarification.answered", status: "ready" } as const
    expect(() => transitionTurn(asking, ready)).toThrow()
    const resolving = transitionTurn(asking, { ...ready, status: "resolving" })
    expect(transitionTurn(resolving, ready).status).toBe("ready")
  })
  it("synthetic phase boundaries cannot replace any business fields or rewind time", () => {
    const ready = {...turn, status:"ready" as const}
    const phase = {type:"dispatch.phase", status:"validating", at:2, inputRevision:912,
      decision:{targetId:"other"} as never, confirmation:{} as never} as const
    const next = transitionTurn(ready,phase)
    expect(next.inputRevision).toBe(ready.inputRevision)
    expect(next.decision).toBe(ready.decision)
    expect(next.confirmation).toBe(ready.confirmation)
    expect(next.updatedAt).toBe(2)
    for (const at of [0,NaN,Infinity]) expect(()=>transitionTurn(ready,{...phase,at})).toThrow()
    expect(()=>transitionTurn(ready,{...phase,status:"cancelled" as never})).toThrow()
  })
  it("uses the phase clock and refuses out-of-order or malformed notifications", () => {
    const current = { ...turn, status: "validating" as const }
    const event = { type:"dispatch.phase", status:"executing", dispatchPhase:phase, inputRevision:77 } as const
    const next = transitionTurn(current, event)
    expect(next.updatedAt).toBe(3)
    expect(next.inputRevision).toBe(0)
    expect(() => transitionTurn(current, {...event,dispatchPhase:{...phase,at:0}})).toThrow()
    expect(() => transitionTurn(current, {...event,dispatchPhase:{...phase,state:"completed"}})).toThrow()
    expect(() => transitionTurn(next, {...event,dispatchPhase:{...phase,state:"invalid" as never}})).toThrow()
    expect(transitionTurn(next, {...event,dispatchPhase:{...phase,at:4,state:"completed"}}).updatedAt).toBe(4)
  })
  it("rejects invalid phase clocks and drops same-phase business payloads", () => {
    const validating = {...turn, status:"validating" as const}
    const event = {type:"dispatch.phase",status:"executing",dispatchPhase:phase} as const
    const executing = transitionTurn(validating, event)
    for (const at of [NaN, Infinity, -Infinity, undefined, "0", 0]) {
      expect(()=>transitionTurn(validating,{...event,dispatchPhase:{...phase,at:at as number}})).toThrow()
      expect(()=>transitionTurn(executing,{...event,dispatchPhase:{...phase,state:"completed",at:at as number}})).toThrow()
    }
    const completed = transitionTurn(executing,{
      ...event, input:{text:"replaced"} as never, inputRevision:100, decision:{} as never, confirmation:{} as never,
      dispatchPhase:{...phase,state:"completed",at:5},
    })
    expect(completed).toEqual({...executing,revision:executing.revision+1,updatedAt:5,phaseHistory:completed.phaseHistory})
    expect(completed.phaseHistory).toHaveLength(executing.phaseHistory.length + 1)
  })
})
