import { describe, expect, it, vi } from "vitest"
import {
  actionMatchesObject, buildActionPayload, buildBatchCommandEnvelope, buildCommandEnvelope,
  createConfirmationGrant, createInteractionSnapshot, createSnapshotAnchor, dispatchBatchCommands,
  dispatchCommand, parseInteractionAssistantModelReply, validateResolvedInteractionPolicy,
  waitForCommandPostcondition, isObjectInContext, type InteractionSnapshot, type RegisteredActionSpec,
} from "../src/advanced"

function prepare(overrides: Partial<RegisteredActionSpec> = {}, params = {}) {
  const execute = vi.fn(() => ({ status: "changed" as const }))
  const snapshot = createInteractionSnapshot({
    stateVersion: 1,
    actionSpecs: {
      update: { id: "update", executeScope: "object", attachTo: { entityType: "task" }, execute, ...overrides },
    },
    visibleObjects: [
      { id: "row", role: "list_item", type: "composite", entity: { type: "task", id: "a" } },
      { id: "row2", role: "list_item", type: "composite", entity: { type: "task", id: "b" } },
    ],
  })
  const command = buildCommandEnvelope({
    kind: "domain", actionId: "update", targetId: "row", commandId: "c", turnId: "t", params,
    anchor: createSnapshotAnchor(snapshot), source: { modality: "voice", modelGenerated: false, resolverIds: ["rule"] },
  })
  return { snapshot, command, execute }
}

describe("execution boundaries", () => {
  it("refuses a stale policy switch during asynchronous authorization", async () => {
    let live: InteractionSnapshot
    const { snapshot, command, execute } = prepare({
      stalePolicy: { mode: "revalidate", stateKeys: ["checked"] },
      authorize: async () => {
        await Promise.resolve()
        live = { ...snapshot, actionSpecs: { update: { ...snapshot.actionSpecs.update, stalePolicy: { mode: "strict" } } } }
        return true
      },
    })
    live = snapshot
    expect((await dispatchCommand(snapshot, command, { getSnapshot: () => live })).validation)
      .toMatchObject({ ok: false, code: "policy_denied" })
    expect(execute).not.toHaveBeenCalled()
  })

  it("delivers the same serialized schema output with and without an approval", async () => {
    const date = new Date("2026-01-02T00:00:00Z")
    const { snapshot, command, execute } = prepare({
      paramsSchema: { safeParse: () => ({ success: true, data: { when: date } }) },
    })
    const params = { when: date.toISOString() }
    expect((await dispatchCommand(snapshot, command)).status).toBe("committed")
    expect((await dispatchCommand(snapshot, command, { confirmedParams: params })).status).toBe("committed")
    expect(execute).toHaveBeenCalledTimes(2)
    for (const nth of [1, 2]) expect(execute).toHaveBeenNthCalledWith(nth, { ...params, type: "update" }, expect.anything())
  })
  it("rechecks live availability after authorization even when the registered callback is stable", async () => {
    let editable = true
    const { snapshot, command, execute } = prepare({
      availableWhen: () => editable,
      authorize: async () => {
        editable = false
        return true
      },
    })
    const result = await dispatchCommand(snapshot, command, { getSnapshot: () => snapshot })
    expect(result.validation).toMatchObject({ ok: false, code: "unavailable" })
    expect(execute).not.toHaveBeenCalled()
  })

  it.each([
    { modelCallable: false },
    { voiceCallable: false },
    { confirmation: { required: true } },
  ])("rejects a permission change before execution: %j", async change => {
    const { snapshot, command, execute } = prepare({ modelCallable: true, voiceCallable: true })
    const modelCommand = buildCommandEnvelope({
      ...command,
      source: { ...command.source, modelGenerated: true },
    })
    const result = await dispatchCommand(snapshot, modelCommand, {
      getSnapshot: () => ({
        ...snapshot,
        actionSpecs: { update: { ...snapshot.actionSpecs.update, ...change } },
      }),
    })
    expect(result.status).toBe("rejected")
    expect(execute).not.toHaveBeenCalled()
  })

  it("honors cancellation from a primitive execution phase observer", async () => {
    const controller = new AbortController()
    const executePrimitive = vi.fn(() => ({ status: "changed" as const }))
    const snapshot = createInteractionSnapshot({
      stateVersion: 1,
      visibleObjects: [{ id: "button", type: "raw", role: "button", primitiveActions: ["press"] }],
    })
    const command = buildCommandEnvelope({
      kind: "primitive", primitiveAction: "press", targetId: "button", commandId: "c", turnId: "t",
      source: { modality: "text", modelGenerated: false, resolverIds: ["rule"] },
      anchor: createSnapshotAnchor(snapshot),
    })
    const result = await dispatchCommand(snapshot, command, {
      signal: controller.signal,
      onPhase(event) {
        if (event.phase === "execution" && event.state === "started") controller.abort()
      },
      executePrimitive,
    })
    expect(result.status).toBe("cancelled")
    expect(executePrimitive).not.toHaveBeenCalled()
  })

  it("cannot substitute a different action type through slots or payload mapping", async () => {
    const { snapshot, command, execute } = prepare({ paramsFrom: { type: "target.id" } }, { type: "delete" })
    expect(buildActionPayload(snapshot, {
      actionId: "update", targetId: "row", baseStateVersion: 1,
      candidate: { status: "resolved", utterance: "更新", params: { type: "delete" }, confidence: 1 },
    }).type).toBe("update")
    await dispatchCommand(snapshot, command)
    expect(execute).toHaveBeenCalledWith({ type: "update" }, expect.anything())
  })

  it("restricts an explicitly attached page action to its designated object", () => {
    const { snapshot } = prepare({ attachTo: { id: "row", role: "list_item" }, executeScope: "page" })
    expect(snapshot.visibleObjects[1].actions).toBeUndefined()
    expect(actionMatchesObject(snapshot.actionSpecs.update, { id: "other", type: "page", role: "page" })).toBe(false)
  })

  it("detects changed serialized command contents even if the old binding is copied", async () => {
    const { snapshot, command, execute } = prepare({ confirmation: { required: true } })
    const restored = JSON.parse(JSON.stringify(command))
    restored.targetId = "row2"
    const result = await dispatchCommand(snapshot, restored, { confirmation: createConfirmationGrant(command) })
    expect(result.validation).toMatchObject({ ok: false, code: "invalid_binding" })
    expect(execute).not.toHaveBeenCalled()
  })

  it("does not refresh the lifetime of an old pending command by creating a fresh grant", async () => {
    const { snapshot, command, execute } = prepare({ confirmation: { required: true, expiresInMs: 100 } })
    const old = buildCommandEnvelope({ ...command, createdAt: Date.now() - 1000 })
    const result = await dispatchCommand(snapshot, old, { confirmation: createConfirmationGrant(old) })
    expect(result.validation).toMatchObject({ ok: false, code: "confirmation_expired" })
    expect(execute).not.toHaveBeenCalled()
  })

  it("checks live context again after asynchronous authorization", async () => {
    let current: InteractionSnapshot
    const { snapshot, command, execute } = prepare({
      authorize: async () => {
        await Promise.resolve()
        current = { ...snapshot, contextEpoch: snapshot.contextEpoch + 1 }
        return true
      },
    })
    current = snapshot
    const result = await dispatchCommand(snapshot, command, { getSnapshot: () => current })
    expect(result.validation).toMatchObject({ ok: false, code: "context_changed" })
    expect(execute).not.toHaveBeenCalled()
  })

  it("prevents an atomic batch from entering a transaction after cancellation during preflight", async () => {
    const controller = new AbortController()
    const { snapshot, command } = prepare({ authorize: () => { controller.abort(); return true } })
    const executeAtomic = vi.fn()
    const batch = buildBatchCommandEnvelope({ batchId: "b", mode: "atomic", turnId: "t", commands: [command] })
    const result = await dispatchBatchCommands(snapshot, batch, {
      signal: controller.signal, transaction: { canHandle: () => true, executeAtomic },
    })
    expect(executeAtomic).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
  })

  it("requires the actual action to be allowlisted even if the proposed intent is allowed", () => {
    const { snapshot } = prepare({ modelCallable: true })
    expect(validateResolvedInteractionPolicy({
      status: "resolved", targetId: "row", actionId: "update", intent: "view", utterance: "查看", confidence: 1,
    }, { mode: "allowlist", intents: ["view"], actionIds: ["read"] }, { source: "model", snapshot }).ok).toBe(false)
  })

  it("refuses non-finite confidence and conflicting action kinds", () => {
    const base = { status: "resolved" as const, utterance: "修改", targetId: "row", actionId: "update", confidence: 1 }
    expect(validateResolvedInteractionPolicy({ ...base, confidence: NaN }).ok).toBe(false)
    expect(validateResolvedInteractionPolicy({ ...base, primitiveAction: "press" }).ok).toBe(false)
  })

  it("does not upgrade an explicit model clarification to an executable action or a partial batch", () => {
    const unresolved = { status: "needs_clarification", actionId: "update", targetId: "row", confidence: 0.91 }
    const single = parseInteractionAssistantModelReply(JSON.stringify({ resolution: unresolved }), "更新")
    expect(single.type === "interaction_action" && single.resolution.status === "resolved").toBe(false)
    const batch = parseInteractionAssistantModelReply(JSON.stringify({
      resolutions: [{ ...unresolved, status: "resolved" }, { status: "unsupported" }],
    }), "更新")
    expect(batch.type).not.toBe("interaction_actions")
  })
  it("observes the state at the end of a short verification window", async () => {
    vi.useFakeTimers()
    try {
      const { snapshot, command } = prepare()
      let changed = false
      setTimeout(() => { changed = true }, 8)
      const result = waitForCommandPostcondition({
        command, before: snapshot, targetBefore: snapshot.visibleObjects[0], getSnapshot: () => snapshot,
        timeoutMs: 10, intervalMs: 16, postcondition: () => changed,
      })
      await vi.advanceTimersByTimeAsync(20)
      expect(await result).toEqual({ ok: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it("terminates cyclic scope traversal without granting cross-modal access", () => {
    const { snapshot } = prepare()
    snapshot.visibleObjects[0].parent = "row2"
    snapshot.visibleObjects[1].parent = "row"
    snapshot.visibleObjects.push({ id: "modal", type: "container", role: "dialog", children: ["modal"] })
    expect(isObjectInContext(snapshot, "row", "modal")).toBe(false)
  })
  it("never revalidates a recycled row id belonging to a different entity", async () => {
    const { snapshot, command, execute } = prepare({ stalePolicy: { mode: "revalidate", stateKeys: ["checked"] } })
    const recycled = {
      ...snapshot, stateVersion: snapshot.stateVersion + 1,
      visibleObjects: [{ ...snapshot.visibleObjects[0], entity: { type: "task", id: "new" } }],
    }
    const result = await dispatchCommand(recycled, command)
    expect(result.validation).toMatchObject({ ok: false, code: "state_changed" })
    expect(execute).not.toHaveBeenCalled()
  })
  it.each(["atomic", "best_effort"] as const)("checks policy across the entire %s batch before any side effect", async mode => {
    const { snapshot, command, execute } = prepare()
    const second = buildCommandEnvelope({ ...command, targetId: "row2", commandId: "c2" })
    const batch = buildBatchCommandEnvelope({ batchId: "b", mode, turnId: "t", commands: [command, second] })
    const executeAtomic = vi.fn()
    const result = await dispatchBatchCommands(snapshot, batch, {
      transaction: { canHandle: () => true, executeAtomic },
      policyAdapter: ({ command }) => command.targetId === "row"
        ? { ok: true } : { ok: false, reason: "No permission" },
    })
    expect(execute).not.toHaveBeenCalled()
    expect(executeAtomic).not.toHaveBeenCalled()
    expect(result.status).toBe("rejected")
  })

  it("does not silently switch batch modes under an earlier decision binding", async () => {
    const { snapshot, command, execute } = prepare()
    const batch = buildBatchCommandEnvelope({ batchId: "b", mode: "atomic", turnId: "t", commands: [command] })
    const result = await dispatchBatchCommands(snapshot, { ...batch, mode: "best_effort" })
    expect(result.status).toBe("rejected")
    expect(execute).not.toHaveBeenCalled()
  })

  it("refuses a changed modality or creation time with a copied decision binding", async () => {
    const { snapshot, command, execute } = prepare()
    const restored = { ...command, source: { ...command.source, modality: "text" as const } }
    const changedClock = { ...command, createdAt: command.createdAt + 1000 }
    expect((await dispatchCommand(snapshot, restored)).validation).toMatchObject({ code: "invalid_binding" })
    expect((await dispatchCommand(snapshot, changedClock)).validation).toMatchObject({ code: "invalid_binding" })
    expect(execute).not.toHaveBeenCalled()
  })
})
