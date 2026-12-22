import * as React from "react"
import { act, cleanup, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  MultimodalGroup, MultimodalProvider, OperationLedger, useContinuousInteraction,
  useInteractionActions, useInteractionApi, type ActionExecutionResult, type VoiceInput,
} from "../src"

afterEach(() => { cleanup(); vi.useRealTimers() })

function canvas(options: {
  authorize?: () => Promise<boolean>
  confirm?: boolean
  pending?: boolean
  voice?: boolean
  cancel?: () => Promise<void>
} = {}) {
  let position = 0
  let version = 0
  let api!: ReturnType<typeof useInteractionApi>
  let control!: ReturnType<typeof useContinuousInteraction>
  const ledger = new OperationLedger({ scope: "canvas", cancel: options.cancel })
  const execute = vi.fn((value: number): ActionExecutionResult => {
    if (options.pending) return { status: "pending", operationId: "remote" }
    position = value
    version++
    return { status: "changed" }
  })
  const stopPlayback = vi.fn()
  const onSettled = vi.fn()
  function Canvas() {
    api = useInteractionApi()
    useInteractionActions({
      namespace: "shape",
      actions: { "shape.move": {
        executeScope: "object", attachTo: { entityType: "shape" }, voiceCallable: options.voice,
        confirmation: { required: !!options.confirm, expiresInMs: 500 },
        authorize: options.authorize,
        paramsFrom: ({ candidate }) => ({ x: candidate?.params?.x }),
      } },
      execute: action => execute(Number(action.x)),
    })
    control = useContinuousInteraction({
      scope: "canvas", operations: ledger, stopPlayback, onSettled,
      read: () => ({ value: position, version }),
      interpret: text => text === "再往右一点" ? { kind: "continue", draft: { value: position + 10 } }
        : text === "不对，向左" ? { kind: "revise", draft: { value: -10 } }
        : { kind: "new", draft: { entityId: "1", field: "x", value: 10 } },
      describe: p => "移动到" + p.change.value,
      question: () => "移动多少？",
      resolve: plan => ({ actionId: "shape.move", targetId: "a", params: { x: plan.change.value } }),
    })
    return <MultimodalGroup id="a" role="shape" entity={{ type: "shape", id: "1" }}>矩形</MultimodalGroup>
  }
  render(<React.StrictMode><MultimodalProvider operations={ledger}><Canvas /></MultimodalProvider></React.StrictMode>)
  return {
    get api() { return api }, get control() { return control }, execute, ledger, stopPlayback, onSettled,
    set(value: number) { position = value; version++ },
    async say(text: string | VoiceInput) {
      let result: string | undefined
      await act(async () => { result = await control.submit(text) })
      return result
    },
  }
}

describe("continuous runtime", () => {
  it.each([undefined, 1])("does not claim a later collaborator version for receipt %s", async fieldVersion => {
    const c = canvas({ pending: true })
    await c.say("向右")
    const op = c.ledger.pending()[0]
    c.set(10)
    c.set(30)
    c.set(10)
    act(() => { c.ledger.receive(op.requestId, { status: "succeeded", version: 3, fieldVersion }) })
    expect(c.control.session.canUndo).toBe(false)
    await c.say("撤销")
    expect(c.execute).toHaveBeenCalledOnce()
  })

  it("settles a recovered plan from the stored receipt without a second write", async () => {
    const scope = "recovered"
    const storage = window.sessionStorage
    const options = { scope, storage, validate: () => true, read: () => ({ value: 0, version: 1 }) }
    const { TaskSession } = await import("@xue160709/omni-ui-core/advanced")
    const previous = new TaskSession(options)
    const step = previous.step({ kind: "new", draft: { entityId: "a", field: "x", value: 10 } })
    if (step.kind !== "dispatch") throw Error("Missing plan")
    const original = new OperationLedger(options)
    const op = original.begin({ actionId: "move", resource: "a", commandId: "c", turnId: step.plan.turnId })!
    previous.track(op.requestId, step.plan)
    original.receive(op.requestId, { version: 1, status: "failed" })
    const ledger = new OperationLedger(options)
    const onSettled = vi.fn()
    const resolve = vi.fn()
    function Page() {
      useContinuousInteraction({ ...options, onSettled, resolve, interpret: () => undefined,
        describe: () => "", question: () => "" })
      return null
    }
    render(<MultimodalProvider operations={ledger}><Page /></MultimodalProvider>)
    expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }), false)
    expect(new TaskSession(options).pendingPlans).toHaveLength(0)
    expect(resolve).not.toHaveBeenCalled()
  })
  it("reads the latest committed React state when a delayed action finishes", async () => {
    let control!: ReturnType<typeof useContinuousInteraction>
    let finish!: () => void
    let submitted!: Promise<string | undefined>
    const result = new Promise<void>(resolve => { finish = resolve })
    function Page({ position }: { position: number }) {
      useInteractionActions({
        namespace: "shape",
        actions: { "shape.move": { executeScope: "object", attachTo: { entityType: "shape" }, risk: "low" } },
        execute: async () => { await result; return { status: "changed" as const } },
      })
      control = useContinuousInteraction({
        scope: "canvas", read: () => ({ value: position, version: position }),
        interpret: () => ({ kind: "new", draft: { entityId: "1", field: "x", value: 10 } }),
        describe: () => "移动到" + position, question: () => "移动多少？",
        resolve: () => ({ actionId: "shape.move", targetId: "a", params: { x: 10 } }),
      })
      return <MultimodalGroup id="a" role="shape" entity={{ type: "shape", id: "1" }}>矩形</MultimodalGroup>
    }
    const page = (position: number) => <MultimodalProvider><Page position={position} /></MultimodalProvider>
    const view = render(page(0))
    await act(async () => { submitted = control.submit("移动") })
    view.rerender(page(10))
    await act(async () => {
      finish()
      expect(await submitted).toBe("已移动到10。")
    })
    expect(control.session.canUndo).toBe(true)
  })
  it("applies two distinct increments but never a replayed voice final or an interim transcript", async () => {
    const c = canvas()
    await c.say("向右")
    const voice = { kind: "final" as const, sessionId: "mic", receivedAt: Date.now(), text: "再往右一点" }
    await c.say({ ...voice, kind: "partial" })
    expect(c.stopPlayback).toHaveBeenCalledTimes(1)
    expect(c.execute).toHaveBeenCalledTimes(1)
    await c.say(voice)
    await c.say(voice)
    await c.say({ ...voice, receivedAt: voice.receivedAt + 1000 })
    expect(c.execute.mock.calls.flat()).toEqual([10, 20, 30])
    await c.say("撤销")
    expect(c.execute).toHaveBeenLastCalledWith(20)
    await c.say("重做")
    expect(c.execute).toHaveBeenLastCalledWith(30)
  })
  it("preserves voice quality and capability checks on follow-ups", async () => {
    const c = canvas({ voice: false })
    await c.say("向右")
    const input = { kind: "final" as const, receivedAt: Date.now(), text: "再往右一点" }
    await c.say(input)
    await c.say({ ...input, receivedAt: input.receivedAt + 1, confidence: .01 })
    expect(c.execute).toHaveBeenCalledTimes(1)
  })
  it("does not authorize a superseded correction or approve on resume", async () => {
    const c = canvas({ confirm: true })
    expect(await c.say("向右")).toContain("确认")
    const id = c.api.getActiveTurn()!.id
    await c.say("不对，向左")
    await act(async () => { expect((await c.api.confirmTurn(id)).ok).toBe(false) })
    await c.say("暂停")
    expect(await c.say("继续")).toContain("确认")
    expect(c.execute).not.toHaveBeenCalled()
    await c.say("确认")
    expect(c.execute.mock.calls.flat()).toEqual([-10])
  })
  it("stops before a late authorization reaches the executor", async () => {
    let pass!: (value: boolean) => void
    const gate = new Promise<boolean>(resolve => { pass = resolve })
    const c = canvas({ authorize: () => gate })
    let request!: Promise<unknown>
    await act(async () => { request = c.control.submit("向右") })
    expect(c.api.getActiveTurn()?.status).toBe("validating")
    await c.say("停止")
    await act(async () => { pass(true); await request })
    expect(c.execute).not.toHaveBeenCalled()
    expect(c.control.session.canUndo).toBe(false)
  })
  it("keeps an asynchronous effect after a stop and does not steal the newer task", async () => {
    const cancel = vi.fn(async () => {})
    const c = canvas({ pending: true, cancel })
    expect(await c.say("向右")).toContain("核实")
    const id = c.ledger.pending()[0].requestId
    await c.say("停止")
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(await c.say("不对，向左")).toContain("暂存")
    expect(c.execute).toHaveBeenCalledTimes(1)
    c.set(10)
    act(() => {
      c.ledger.receive(id, { status: "succeeded", version: 1, fieldVersion: 1 })
      c.ledger.receive(id, { status: "succeeded", version: 1, fieldVersion: 1 })
    })
    expect(c.onSettled).toHaveBeenCalledTimes(1)
    expect(c.control.session.canUndo).toBe(true)
    expect(await c.say("继续")).toContain("确认")
    expect(c.execute).toHaveBeenCalledTimes(1)
  })
  it("retires expired confirmations", async () => {
    vi.useFakeTimers()
    const c = canvas({ confirm: true })
    await c.say("向右")
    expect(c.control.prompt).toBeTruthy()
    act(() => { vi.advanceTimersByTime(501) })
    expect(c.control.prompt).toBeUndefined()
    expect(c.api.getActiveTurn()).toBeUndefined()
    expect(c.execute).not.toHaveBeenCalled()
  })
})
