import { describe, expect, it } from "vitest"
import {
  adaptLegacyIntentResolver, buildFusionContext, createInteractionSnapshot, createInteractionTurn,
  createSnapshotAnchor, createUnifiedFocus, rankInteractionCandidates, reduceFocusEvent,
  resolveInteractionTurn, ruleResolver, setSemanticFocus,
  type InteractionEvent, type InteractionObject, type SemanticIntentHypothesis,
} from "../src/advanced"

const task = (id: string, label: string, index?: number): InteractionObject => ({
  id, label, type: "composite", role: "list_item", entity: { type: "task", id },
  state: index === undefined ? {} : { index },
})

function scene(objects: InteractionObject[] = [task("a", "周报"), task("b", "月报")]) {
  return createInteractionSnapshot({
    stateVersion: 1, contextEpoch: 2, visibleObjects: objects,
    actionSpecs: {
      "task.complete": { id: "task.complete", attachTo: { entityType: "task" }, executeScope: "object" },
    },
  })
}

const proposal = (
  targetReference: SemanticIntentHypothesis["targetReference"],
  extra: Partial<SemanticIntentHypothesis> = {}
): SemanticIntentHypothesis => ({
  id: "h", resolverId: "local", source: "rule", intent: "complete",
  actionHint: "task.complete", targetReference, confidence: 0.95, slots: {}, ...extra,
})

const pointer = (target: string, timestamp: number, contextEpoch = 2): InteractionEvent => ({
  id: target + timestamp, type: "gui.pointer.activated", modality: "gui",
  target, timestamp, contextEpoch, baseStateVersion: 1, snapshotId: "s",
})

describe("temporal and contextual evidence", () => {
  it("counts a single pointer activation once even when projected into both focus views", () => {
    const snapshot = scene()
    const click = pointer("a", 1000)
    snapshot.unifiedFocus = reduceFocusEvent(createUnifiedFocus(), click, snapshot)
    snapshot.recentEvents = [click]
    const result = rankInteractionCandidates(snapshot, [
      proposal({ kind: "explicit_id", objectId: "a" }, { confidence: 0.01 }),
    ], { referenceAt: 1000 })
    expect(result.status).not.toBe("ready")
    const evidence = result.candidates[0].evidence.filter(item =>
      item.type === "semantic_focus" || item.type === "recent_gui_target")
    expect(evidence).toHaveLength(1)
    expect(evidence[0]).toMatchObject({ eventId: click.id, score: 0.24 })
  })

  it("clarifies one click on a different object from the selection even when both cues are strong", () => {
    const snapshot = scene()
    const click = pointer("a", 1000)
    snapshot.unifiedFocus = reduceFocusEvent(createUnifiedFocus({ selectedObjectIds: ["b"] }), click, snapshot)
    snapshot.recentEvents = [click]
    expect(rankInteractionCandidates(snapshot, [proposal({ kind: "deictic", expression: "这个任务" })],
      { referenceAt: 1000 }).status).toBe("needs_clarification")
  })

  it("preserves pointing quality and source instead of treating uncertain gaze as a certain mouse click", async () => {
    const snapshot = scene()
    const gaze = { ...pointer("a", 1000), modality: "gaze" as const, confidence: 0.05 }
    snapshot.unifiedFocus = reduceFocusEvent(createUnifiedFocus(), gaze, snapshot)
    snapshot.recentEvents = [gaze]
    expect(snapshot.unifiedFocus.semanticFocus).toMatchObject({ source: "gaze", confidence: 0.05 })
    const result = rankInteractionCandidates(snapshot, [proposal({ kind: "deictic", expression: "这个任务" })])
    expect(result.status).not.toBe("ready")
    const turn = createInteractionTurn({
      id: "g", source: "text", anchor: createSnapshotAnchor(snapshot),
      input: { kind: "text", text: "完成这个任务", receivedAt: 1000 },
    })
    const bundle = await resolveInteractionTurn({
      turn, snapshot, contextEpoch: snapshot.contextEpoch, resolvers: [adaptLegacyIntentResolver(ruleResolver)],
    })
    expect(bundle.fusion.status).not.toBe("ready")
  })

  it("discards impossible pointing confidences before target lookup", () => {
    const snapshot = scene()
    for (const confidence of [0, -1, 2, Infinity, NaN]) {
      const event = { ...pointer("a", 1000), confidence }
      snapshot.unifiedFocus = reduceFocusEvent(createUnifiedFocus(), event, snapshot)
      snapshot.recentEvents = [event]
      const result = rankInteractionCandidates(snapshot, [proposal({ kind: "deictic", expression: "这个" })])
      expect(result.status, String(confidence)).toBe("not_found")
    }
  })

  it("keeps newer pointing when older events arrive late", () => {
    const snapshot = scene()
    const first = reduceFocusEvent(createUnifiedFocus(), pointer("a", 2000), snapshot)
    const late = reduceFocusEvent(first, pointer("b", 1000), snapshot)
    expect(late.semanticFocus?.objectId).toBe("a")
    expect(late.recentTargets[0]?.objectId).toBe("a")
  })

  it("refreshes the TTL on a second click without a spurious change of target", () => {
    const snapshot = scene()
    const first = reduceFocusEvent(createUnifiedFocus(), pointer("a", 10), snapshot)
    const again = reduceFocusEvent(first, pointer("a", 14000), snapshot)
    expect(again.semanticFocus?.expiresAt).toBe(29000)
    expect(again.recentTargets.map(item => item.timestamp)).toEqual([14000])
    expect(again.revision).toBe(first.revision)
  })

  it("clears input focus when moving to a non-input", () => {
    const snapshot = scene()
    const focus = createUnifiedFocus({ inputFocus: { objectId: "a", source: "gui", confidence: 1, timestamp: 20 } })
    expect(reduceFocusEvent(focus, { ...pointer("b", 30), type: "gui.focus.changed" }, snapshot).inputFocus).toBeUndefined()
  })

  it("uses the newest eligible pointer in either event order and excludes other contexts", () => {
    const snapshot = scene()
    const events = [pointer("a", 1000), pointer("a", 1900), pointer("a", 1999, 1)]
    for (const recentEvents of [events, [...events].reverse()]) {
      const result = rankInteractionCandidates({ ...snapshot, recentEvents }, [
        proposal({ kind: "unspecified" }),
      ], { referenceAt: 2000 })
      expect(result.candidates[0].evidence.find(item => item.eventId)?.eventId).toBe("a1900")
    }
  })

  it("bounds delayed speech by speech end, not callback delivery time", () => {
    const snapshot = scene()
    snapshot.recentEvents = [pointer("a", 900), pointer("b", 2400)]
    snapshot.unifiedFocus = setSemanticFocus(createUnifiedFocus(), "b", { timestamp: 2400 })
    const context = buildFusionContext({
      turnId: "t", resolutionRevision: 0, snapshot, anchor: createSnapshotAnchor(snapshot),
      input: { kind: "final", text: "完成这个", startedAt: 800, endedAt: 1000, receivedAt: 4000 },
    })
    expect(context.events.map(event => event.target)).toEqual(["a"])
    expect(rankInteractionCandidates(context, [proposal({ kind: "deictic", expression: "这个" })]))
      .toMatchObject({ status: "ready", decision: { targetId: "a" } })
  })

  it("resolves delayed speech in either event arrival order without changing live focus", async () => {
    for (const reversed of [false, true]) {
      for (const offset of [-1750, -500, -10, 0]) {
        for (const delay of [301, 500, 1700, 5600]) {
          const snapshot = scene()
          const events = [pointer("a", 30000 + offset), pointer("b", 30000 + delay)]
          snapshot.recentEvents = reversed ? events.reverse() : events
          for (const event of events) {
            snapshot.unifiedFocus = reduceFocusEvent(snapshot.unifiedFocus, event, snapshot)
          }
          for (const text of ["完成这个", "完成这个任务"]) {
            const turn = createInteractionTurn({
              id: "late", source: "voice", anchor: createSnapshotAnchor(snapshot),
              input: { kind: "final", text, confidence: 0.95, startedAt: 29500, endedAt: 30000, receivedAt: 36000 },
            })
            const result = await resolveInteractionTurn({
              turn, snapshot, contextEpoch: 2, resolvers: [adaptLegacyIntentResolver(ruleResolver)], now: 36000,
            })
            expect(result.fusion, JSON.stringify({ reversed, offset, delay, text }))
              .toMatchObject({ status: "ready", decision: { targetId: "a", actionId: "task.complete" } })
            expect(snapshot.unifiedFocus.semanticFocus?.objectId).toBe("b")
          }
        }
      }
    }
  })

  it("does not let an expired cached focus become an explicit ID through the legacy resolver", async () => {
    const snapshot = scene()
    snapshot.unifiedFocus = setSemanticFocus(createUnifiedFocus(), "a", { timestamp: 100, ttlMs: 100 })
    const turn = createInteractionTurn({
      id: "t", source: "text", anchor: createSnapshotAnchor(snapshot),
      input: { kind: "text", text: "完成这个", receivedAt: 2000 },
    })
    const result = await resolveInteractionTurn({
      turn, snapshot, contextEpoch: 2, resolvers: [adaptLegacyIntentResolver(ruleResolver)],
    })
    expect(result.fusion.status).toBe("not_found")
  })

  it("resolves a selected object and distinguishes an option from a row", () => {
    const snapshot = scene()
    snapshot.unifiedFocus.selectedObjectIds = ["b"]
    expect(rankInteractionCandidates(snapshot, [proposal({ kind: "deictic", expression: "这个任务" })]))
      .toMatchObject({ status: "ready", decision: { targetId: "b" } })
    snapshot.unifiedFocus = setSemanticFocus(createUnifiedFocus(), "a", { timestamp: 1000 })
    expect(rankInteractionCandidates(snapshot, [proposal({ kind: "deictic", expression: "这个选项" })]).status)
      .toBe("not_found")
  })
})

describe("evidence cannot override ambiguity or invalid input", () => {
  it("applies ordinal scope before looking up an explicit index and rejects fractional positions", () => {
    const snapshot = scene([task("a", "周报", 1), task("b", "月报")])
    expect(rankInteractionCandidates(snapshot, [proposal({ kind: "ordinal", scopeHint: "月报", index: 1 })]))
      .toMatchObject({ status: "ready", decision: { targetId: "b" } })
    expect(rankInteractionCandidates(snapshot, [proposal({ kind: "ordinal", index: 1.5 })]).status).toBe("not_found")
  })

  it("does not count multiple aliases or punctuation as independent matches", () => {
    const snapshot = scene([{ ...task("a", "月报"), aliases: ["月报一", "月报二", "月报三"] }])
    expect(rankInteractionCandidates(snapshot, [proposal({ kind: "label", text: "？" })]).status).toBe("not_found")
    const fuzzy = rankInteractionCandidates(snapshot, [proposal({ kind: "label", text: "报" }, { confidence: 0.6 })])
    expect(fuzzy.status).toBe("needs_clarification")
    expect(fuzzy.candidates[0].evidence.filter(e => e.type === "text_contains")).toHaveLength(1)
  })

  it("does not boost a partial label past a uniquely exact one through GUI focus", () => {
    const snapshot = scene([task("a", "周报"), task("b", "周报归档")])
    snapshot.unifiedFocus = setSemanticFocus(createUnifiedFocus(), "b", { timestamp: 100 })
    expect(rankInteractionCandidates(snapshot, [proposal({ kind: "label", text: "周报" })]))
      .toMatchObject({ status: "ready", decision: { targetId: "a" } })
  })

  it("compares all close domain candidates even when one score saturates", () => {
    expect(rankInteractionCandidates(scene(), [
      proposal({ kind: "explicit_id", objectId: "a" }),
      proposal({ kind: "explicit_id", objectId: "b" }, { id: "h2", confidence: 0.88 }),
    ]).status).toBe("needs_clarification")
  })

  it.each([NaN, Infinity, -1, 0])("does not execute invalid or zero confidence %s with strong GUI evidence", confidence => {
    const snapshot = scene()
    snapshot.unifiedFocus = setSemanticFocus(createUnifiedFocus(), "a", { timestamp: 100 })
    expect(rankInteractionCandidates(snapshot, [
      proposal({ kind: "explicit_id", objectId: "a" }, { confidence }),
    ]).status).not.toBe("ready")
  })

  it("requires missing slots even when a target is unambiguous", () => {
    expect(rankInteractionCandidates(scene(), [
      proposal({ kind: "explicit_id", objectId: "a" }, { missingSlots: ["date"] }),
    ])).toMatchObject({ status: "needs_clarification", reason: "missing_slots", missingSlots: ["date"] })
  })
  it("excludes selection changes made while a final transcript was in transit", () => {
    const snapshot = scene()
    snapshot.unifiedFocus = reduceFocusEvent(snapshot.unifiedFocus, {
      ...pointer("b", 2200), type: "gui.selection.changed",
    }, snapshot)
    const context = buildFusionContext({
      turnId: "t", resolutionRevision: 0, snapshot, anchor: createSnapshotAnchor(snapshot),
      input: { kind: "final", text: "完成这个", startedAt: 700, endedAt: 1000, receivedAt: 3000 },
    })
    expect(context.focus.selectedObjectIds).toEqual([])
  })

  it("checks implicit action modalities against the actual turn", () => {
    const snapshot = scene()
    const spec = snapshot.actionSpecs["task.complete"]
    spec.risk = "low"
    spec.implicitSelection = { enabled: true, modalities: ["voice"] }
    const text = buildFusionContext({
      turnId: "t", resolutionRevision: 0, snapshot, anchor: createSnapshotAnchor(snapshot),
      input: { kind: "text", text: "周报", receivedAt: 1000 },
    })
    const implicit = proposal({ kind: "explicit_id", objectId: "a" }, { actionHint: undefined })
    expect(rankInteractionCandidates(text, [implicit]).status).not.toBe("ready")
    spec.implicitSelection.modalities = ["text"]
    expect(rankInteractionCandidates(text, [implicit]).status).toBe("ready")
  })

  it("drops an asynchronous answer if the final resolver was aborted while completing", async () => {
    const controller = new AbortController()
    const snapshot = scene()
    const turn = createInteractionTurn({
      id: "t", source: "text", input: { kind: "text", text: "完成周报", receivedAt: 100 },
      anchor: createSnapshotAnchor(snapshot),
    })
    await expect(resolveInteractionTurn({
      turn, snapshot, contextEpoch: 2, signal: controller.signal,
      resolvers: [{ id: "custom", kind: "rule", resolve: async () => {
        controller.abort()
        return { kind: "hypotheses", resolverId: "custom", hypotheses: [proposal({ kind: "explicit_id", objectId: "a" })] }
      } }],
    })).rejects.toThrow(/aborted/i)
  })
})
