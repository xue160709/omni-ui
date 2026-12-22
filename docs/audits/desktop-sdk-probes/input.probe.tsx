import * as React from "react"
import { act, cleanup, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  MultimodalGroup,
  MultimodalProvider,
  OperationLedger,
  useContinuousInteraction,
  useInteractionActions,
  useInteractionApi,
  type ActionExecutionResult,
  type VoiceInput,
} from "../../../packages/react/src"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function canvas(
  options: {
    authorize?: () => Promise<boolean>
    confirm?: boolean
    high?: boolean
    pending?: boolean
    pushFailure?: boolean
    voice?: boolean
    cancel?: () => Promise<void>
  } = {},
) {
  let position = 0
  let version = 0
  let api!: ReturnType<typeof useInteractionApi>
  let control!: ReturnType<typeof useContinuousInteraction>
  const ledger = new OperationLedger({ scope: "canvas", cancel: options.cancel })
  const execute = vi.fn((value: number): ActionExecutionResult => {
    if (options.pending) return { status: "pending", operationId: "remote" }
    if (options.pushFailure) ledger.receive(ledger.pending()[0].requestId, { version: 1, status: "failed" })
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
      actions: {
        "shape.move": {
          executeScope: "object",
          attachTo: { entityType: "shape" },
          voiceCallable: options.voice,
          risk: options.high ? "high" : "low",
          confirmation: { required: !!options.confirm, expiresInMs: 500 },
          authorize: options.authorize,
          paramsFrom: ({ candidate }) => ({ x: candidate?.params?.x }),
        },
      },
      execute: (action) => execute(Number(action.x)),
    })
    control = useContinuousInteraction({
      scope: "canvas",
      operations: ledger,
      stopPlayback,
      onSettled,
      read: () => ({ value: position, version }),
      interpret: (text) =>
        text === "再往右一点"
          ? { kind: "continue", draft: { value: position + 10 } }
          : text === "不对，向左"
            ? { kind: "revise", draft: { value: -10 } }
            : { kind: "new", draft: { entityId: "1", field: "x", value: 10 } },
      describe: (p) => "移动到" + p.change.value,
      question: () => "移动多少？",
      resolve: (plan) => ({ actionId: "shape.move", targetId: "a", params: { x: plan.change.value } }),
    })
    return (
      <MultimodalGroup id="a" role="shape" entity={{ type: "shape", id: "1" }}>
        矩形
      </MultimodalGroup>
    )
  }
  render(
    <React.StrictMode>
      <MultimodalProvider operations={ledger}>
        <Canvas />
      </MultimodalProvider>
    </React.StrictMode>,
  )
  return {
    get api() {
      return api
    },
    get control() {
      return control
    },
    execute,
    ledger,
    stopPlayback,
    onSettled,
    set(value: number) {
      position = value
      version++
    },
    async say(text: string | VoiceInput) {
      let result: string | undefined
      await act(async () => {
        result = await control.submit(text)
      })
      return result
    },
  }
}

it("A1 approving in a different voice session", async () => {
  const c = canvas({ confirm: true, high: true })
  await c.say({ kind: "final", receivedAt: Date.now(), sessionId: "A", text: "向右" })
  expect(c.control.prompt).toBeTruthy()
  const result = await c.say({ kind: "final", receivedAt: Date.now(), sessionId: "B", text: "确认" })
  console.log("different session", result, c.execute.mock.calls.length)
  expect(c.execute).not.toHaveBeenCalled()
})
it("A2 stopping playback does not cancel a pending operation", async () => {
  const cancel = vi.fn(async () => {})
  const c = canvas({ pending: true, cancel })
  await c.say("向右")
  await c.say({ kind: "final", sessionId: "mic", text: "停", receivedAt: Date.now() })
  expect(c.stopPlayback).toHaveBeenCalledTimes(1)
  expect(cancel).not.toHaveBeenCalled()
})
it("A3 a failed operation with another writer producing the same value", async () => {
  const c = canvas({ pending: true })
  await c.say("向右")
  c.set(10)
  const id = c.ledger.pending()[0].requestId
  act(() => {
    c.ledger.receive(id, { status: "failed", version: 1 })
  })
  expect(c.control.session.canUndo).toBe(false)
})
it("A4 failure push before local success", async () => {
  const c = canvas({ pushFailure: true })
  const result = await c.say("向右")
  expect(result).toContain("失败")
  expect(c.ledger.list()[0].status).toBe("failed")
  expect(c.control.session.canUndo).toBe(false)
})
it("A5 same value, later collaborator version", async () => {
  const c = canvas({ pending: true })
  await c.say("向右")
  const req = c.ledger.pending()[0]
  c.set(10)
  c.set(30)
  c.set(10)
  act(() => {
    c.ledger.receive(req.requestId, { status: "succeeded", version: 1, effectId: "my-effect" })
  })
  expect(c.control.session.canUndo).toBe(false)
  await c.say("撤销")
  expect(c.execute.mock.calls.flat()).toEqual([10])
})
it("A6 low confidence speech while checking a task", async () => {
  const c = canvas({ confirm: true })
  await c.say("向右")
  expect(c.control.prompt).toBeTruthy()
  await c.say({ kind: "final", text: "天气", receivedAt: Date.now(), confidence: 0.1 })
  expect(c.control.prompt).toBeUndefined()
  expect(c.control.session.active).toBeUndefined()
  expect(c.control.session.suspended).toHaveLength(1)
  expect(c.execute).not.toHaveBeenCalled()
})
