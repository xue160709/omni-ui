import { describe, expect, it, vi } from "vitest"
import {
  buildBatchCommandEnvelope, dispatchBatchCommands, buildCommandEnvelope, createInteractionSnapshot, createSnapshotAnchor, dispatchCommand,
  TaskSession, taskControl, OperationLedger, type TaskPlan, type TaskIntent,
  type FieldSnapshot, type ActionExecutor,
} from "../src/advanced"

function memory() {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) },
    removeItem: (k: string) => { data.delete(k) } }
}
const field = { entityId: "a", field: "date" }
function setup() {
  const storage = memory()
  let actual: FieldSnapshot | undefined = { value: "today", version: 0 }
  const options = { storage, scope: "tenant/user", read: () => actual, validate: () => true }
  const tasks = new TaskSession(options)
  function plan(intent: TaskIntent) {
    const step = tasks.step(intent)
    if (step.kind !== "dispatch") throw new Error(JSON.stringify(step))
    return step.plan
  }
  const apply = (p: TaskPlan) => {
    actual = { value: p.change.value, version: Number(actual?.version) + 1 }
    expect(tasks.commit(p, actual)).toBe(true)
  }
  return { tasks, options, plan, apply, change: (next?: FieldSnapshot) => { actual = next } }
}
const update = { kind: "new" as const, draft: { ...field, value: "tomorrow" } }

describe("task session", () => {
  it("accepts the original effect id for reversal without duplicating a completed edit", () => {
    const { tasks, plan, change } = setup()
    for (const [index, intent] of [update, { kind: "undo" } as const, { kind: "redo" } as const].entries()) {
      const current = plan(intent)
      const after = { value: current.change.value, version: index + 1 }
      change(after)
      expect(tasks.commit(current, after, "edit-1")).toBe(true)
      expect(tasks.commit(current, after, "edit-1")).toBe(false)
      expect(tasks.canRedo).toBe(intent.kind === "undo")
    }
    tasks.step({ kind: "detour" })
    tasks.step({ kind: "suspend" })
    expect(tasks.suspended).toEqual([])
    expect(tasks.canUndo).toBe(true)
  })
  it("discards a slot value when its field changes", () => {
    const { tasks } = setup()
    tasks.step(update)
    expect(tasks.step({ kind: "revise", draft: { field: "priority" } })).toMatchObject({ kind: "question" })
    expect(tasks.active?.draft.value).toBeUndefined()
  })
  it("does not repeat into an implicit old object", () => {
    const { tasks } = setup()
    tasks.step(update)
    expect(tasks.step({ kind: "repeat", draft: {} })).toMatchObject({ kind: "question", draft: { entityId: "" } })
  })
  it("revises only the requested field, and a late result cannot replace the new decision", () => {
    const { tasks, plan, apply } = setup()
    const old = plan(update)
    const next = plan({ kind: "revise", draft: { value: "friday" } })
    expect(next.revision).toBe(old.revision + 1)
    expect(next.taskId).toBe(old.taskId)
    apply(old)
    expect(tasks.isCurrent(next)).toBe(true)
    expect(tasks.active?.draft.value).toBe("friday")
    expect(tasks.canUndo).toBe(true)
  })
  it("requires disambiguation of suspended tasks, including after remount", () => {
    const { tasks, options } = setup()
    tasks.step(update)
    tasks.step({ kind: "detour" })
    tasks.step({ kind: "new", draft: { ...field, entityId: "b" } })
    tasks.step({ kind: "suspend" })
    const restored = new TaskSession(options)
    expect(restored.step({ kind: "resume" })).toMatchObject({ kind: "message" })
    expect(restored.step(taskControl("继续第二个")!)).toMatchObject({ kind: "dispatch", confirm: true,
      plan: { change: { entityId: "a" } } })
    expect(new TaskSession({ ...options, scope: "another" }).suspended).toHaveLength(0)
  })
  it("does not infer an old task after its timeout", () => {
    const { options } = setup()
    let now = 0
    const tasks = new TaskSession({ ...options, now: () => now, contextMs: 100 })
    tasks.step(update)
    now = 101
    expect(tasks.step({ kind: "continue", draft: { value: "friday" } }).kind).toBe("message")
  })
  it("does not overwrite a changed or missing resource on undo, including same value with a newer version", () => {
    const { tasks, plan, apply, change } = setup()
    apply(plan(update))
    change({ value: "tomorrow", version: 9 })
    expect(tasks.step({ kind: "undo" }).kind).toBe("message")
    change()
    expect(tasks.step({ kind: "undo" }).kind).toBe("message")
  })
  it("undo and redo chain through fresh versions and invalidate the redo branch on a new change", () => {
    const { tasks, plan, apply } = setup()
    apply(plan(update))
    apply(plan({ kind: "revise", draft: { value: "friday" } }))
    for (const kind of ["undo", "undo", "redo", "redo", "undo"] as const) apply(plan({ kind }))
    expect(tasks.canRedo).toBe(true)
    apply(plan({ kind: "new", draft: { ...field, value: "saturday" } }))
    expect(tasks.canRedo).toBe(false)
  })
  it("does not restore a pending request as a new submission after refresh", () => {
    const { tasks, plan, options } = setup()
    const old = plan(update)
    tasks.track("r", old)
    const restored = new TaskSession(options)
    expect(restored.suspended).toEqual([])
    expect(restored.pendingPlans.length).toBe(1)
    expect(restored.settle("r", { value: "tomorrow", version: 1 })).toBe(true)
    expect(restored.settle("r", { value: "tomorrow", version: 1 })).toBe(false)
    expect(restored.canUndo).toBe(true)
  })
  it("keeps a replacement target suspended until the original operation settles", () => {
    const { tasks, plan, options } = setup()
    tasks.track("old", plan(update))
    expect(tasks.step({ kind: "revise", draft: { entityId: "b" } }).kind).toBe("message")
    const restored = new TaskSession(options)
    expect(restored.step({ kind: "resume" }).kind).toBe("message")
    restored.settle("old", undefined)
    expect(restored.step({ kind: "resume" })).toMatchObject({ kind: "dispatch", confirm: true,
      plan: { change: { entityId: "b" } } })
  })
  it("never classifies labels containing control words as cancellation", () => {
    expect(taskControl("把标题改成取消会议")).toBeUndefined()
    expect(taskControl("停止")).toEqual({ kind: "cancel" })
  })
})

const identity = { commandId: "c", turnId: "t", actionId: "a", resource: "row" }
function commandFor(execute: ActionExecutor, authorize?: () => Promise<boolean>) {
  const snapshot = createInteractionSnapshot({
    stateVersion: 1,
    actionSpecs: { update: { id: "update", executeScope: "object", attachTo: { entityType: "task" }, execute, authorize } },
    visibleObjects: [{ id: "row", role: "list_item", type: "composite", entity: { type: "task", id: "a" } }],
  })
  const command = buildCommandEnvelope({ kind: "domain", actionId: "update", targetId: "row",
    commandId: "c", turnId: "t", anchor: createSnapshotAnchor(snapshot),
    source: { modality: "text", modelGenerated: false, resolverIds: ["rule"] } })
  return { command, snapshot }
}

describe("tracked operation boundaries", () => {
  it("stops authorization before any effect", async () => {
    const controller = new AbortController()
    const execute = vi.fn()
    const { snapshot, command } = commandFor(execute, async () => { controller.abort(); return true })
    const operations = new OperationLedger({ scope: "x" })
    expect((await dispatchCommand(snapshot, command, { operations, signal: controller.signal })).status).toBe("cancelled")
    expect(operations.list()).toEqual([])
    expect(execute).not.toHaveBeenCalled()
  })
  it("stops even when interrupted synchronously by an execution phase observer", async () => {
    const controller = new AbortController()
    const execute = vi.fn()
    const { snapshot, command } = commandFor(execute)
    await dispatchCommand(snapshot, command, { signal: controller.signal,
      onPhase: phase => { if (phase.phase === "execution") controller.abort() } })
    expect(execute).not.toHaveBeenCalled()
  })
  it.each([true, false])("does not relock a settled resource forever on a conflicting push (query=%s)", async enabled => {
    const query = vi.fn(async () => ({ version: 2, status: "succeeded" as const }))
    const ledger = new OperationLedger({ scope: "x", query: enabled ? query : undefined })
    const op = ledger.begin({ commandId: "c", turnId: "t", actionId: "a", resource: "r" })!
    expect(ledger.receive(op.requestId, { status: "succeeded", version: 2 })).toBe(true)
    expect(ledger.receive(op.requestId, { status: "failed", version: 3 })).toBe(false)
    expect(ledger.receive(op.requestId, { status: "failed", version: 2 })).toBe(false)
    await Promise.resolve()
    expect(query).toHaveBeenCalledTimes(enabled ? 1 : 0)
    expect(ledger.get(op.requestId)).toMatchObject({ version: 2, status: "succeeded" })
    expect(ledger.locked("r")).toBe(false)
  })
  it("retains the resource across delayed receipts and a reload without replaying the write", async () => {
    const storage = memory()
    const options = { scope: "x", storage }
    const operations = new OperationLedger(options)
    const execute = vi.fn(() => ({ status: "pending" as const, operationId: "server-1" }))
    const { snapshot, command } = commandFor(execute)
    const first = await dispatchCommand(snapshot, command, { operations })
    expect(first.status).toBe("pending")
    expect(execute).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ requestId: first.requestId }))
    const restored = new OperationLedger({ ...options, query: async () => ({ status: "succeeded", version: 2 }) })
    expect(restored.get(first.requestId!)?.operationId).toBe("server-1")
    expect((await dispatchCommand(snapshot, command, { operations: restored })).validation).toMatchObject({ code: "conflict_locked" })
    await restored.recover()
    expect(restored.pending()).toEqual([])
    expect(restored.receive(first.requestId!, { status: "running", version: 1 })).toBe(false)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(new OperationLedger(options).list()).toEqual([])
  })
  it("keeps an unresolved effect locked even after a thrown transport error", async () => {
    const operations = new OperationLedger({ scope: "x" })
    const { snapshot, command } = commandFor(() => { throw new Error("connection lost") })
    const result = await dispatchCommand(snapshot, command, { operations })
    expect(operations.get(result.requestId!)?.status).toBe("reconciling")
    expect(operations.pending()).toHaveLength(1)
  })
  it("keeps a late success after a cancellation request and ignores duplicate or older receipts", async () => {
    const operations = new OperationLedger({ scope: "x" })
    const { requestId } = operations.begin(identity)!
    await operations.cancel(requestId)
    expect(operations.locked("row")).toBe(true)
    expect(operations.get(requestId)?.cancelRequestedAt).toBeDefined()
    expect(operations.receive(requestId, { status: "running", version: 3 })).toBe(true)
    expect(operations.receive(requestId, { status: "cancelled", version: 2 })).toBe(false)
    expect(operations.receive(requestId, { status: "succeeded", version: 4 })).toBe(true)
    expect(operations.receive(requestId, { status: "succeeded", version: 4 })).toBe(false)
    expect(operations.locked("row")).toBe(false)
  })
  it("cancels an already dispatched operation by its server handle", async () => {
    const cancel = vi.fn(async () => ({ status: "cancelled" as const, version: 1 }))
    const operations = new OperationLedger({ scope: "x", cancel })
    const { requestId } = operations.begin(identity)!
    operations.finish(requestId, { status: "pending", operationId: "server" })
    expect((await operations.cancel(requestId))?.status).toBe("cancelled")
    expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ operationId: "server" }))
  })
  it("keeps committed items when the user stops a best-effort batch before its final step", async () => {
    const controller = new AbortController()
    const execute = vi.fn(() => {
      if (execute.mock.calls.length === 2) controller.abort()
      return { status: "changed" as const }
    })
    const { snapshot, command } = commandFor(execute)
    const batch = buildBatchCommandEnvelope({
      batchId: "b", turnId: "t", mode: "best_effort",
      commands: [1, 2, 3].map(i => buildCommandEnvelope({ ...command, commandId: "c" + i })),
    })
    const result = await dispatchBatchCommands(snapshot, batch, { signal: controller.signal })
    expect(result.items.map(i => i.status)).toEqual(["committed", "committed", "cancelled"])
    expect(execute).toHaveBeenCalledTimes(2)
    expect(result.status).toBe("partial")
  })
  it("queries running requests until settled, then stops its watcher", async () => {
    vi.useFakeTimers()
    try {
      const query = vi.fn(async () => ({ version: 1, status: "succeeded" as const }))
      const ledger = new OperationLedger({ scope: "x", query, pollMs: 100 })
      const stop = ledger.watch()
      const op = ledger.begin(identity)!
      ledger.finish(op.requestId, { status: "pending", operationId: "o" })
      await vi.advanceTimersByTimeAsync(400)
      expect(query).toHaveBeenCalledTimes(1)
      expect(ledger.pending()).toEqual([])
      stop()
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
  it("retains unresolved requests while trimming completed history", () => {
    const operations = new OperationLedger({ scope: "x" })
    operations.begin(identity)
    for (let i = 0; i < 150; i++) {
      const op = operations.begin({ ...identity, resource: "unrelated" })!
      operations.finish(op.requestId, { status: "changed" })
    }
    expect(operations.pending()).toHaveLength(1)
    expect(operations.list()).toHaveLength(101)
  })
})

it("recovers valid drafts and effects independently of corrupted rows", () => {
  const { tasks, options, plan, apply } = setup()
  apply(plan(update))
  tasks.step({ kind: "new", draft: { ...field, entityId: "b" } })
  tasks.step({ kind: "suspend" })
  const key = "omni.tasks.v1." + options.scope
  const saved = JSON.parse(options.storage.getItem(key)!)
  saved.waiting = [null, {}, [1], ["bad", { change: {} }]]
  saved.paused.unshift(null, { draft: {} })
  saved.future = {}
  saved.past.unshift({ change: {}, before: {}, after: {} })
  options.storage.setItem(key, JSON.stringify(saved))
  const restored = new TaskSession(options)
  expect(restored.pendingPlans).toHaveLength(0)
  expect(restored.suspended).toHaveLength(1)
  expect(restored.canUndo).toBe(true)
  expect(restored.canRedo).toBe(false)
})
