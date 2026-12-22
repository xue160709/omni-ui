import { act, cleanup, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  MultimodalProvider,
  MultimodalGroup,
  MultimodalPage,
  useInteractionActions,
  useInteractionApi,
  useInteractionAssistant,
  useAssistantConversation,
  useVoiceAdapter,
} from "../../../packages/react/src"
import { executeDomPrimitiveAction } from "../../../packages/react/src/primitive-executor"
import type { VoiceInput } from "@xue160709/omni-ui-core/advanced"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function workspace(
  confirmationMs?: number,
  voiceCallable = true,
  callModel?: () => Promise<string>,
  local = false,
) {
  const execute = vi.fn(() => ({ status: "changed" as const }))
  let api!: ReturnType<typeof useInteractionApi>
  let assistant!: ReturnType<typeof useInteractionAssistant>
  let conversation!: ReturnType<typeof useAssistantConversation>
  function Tasks({ pageId }: { pageId: string }) {
    api = useInteractionApi()
    assistant = useInteractionAssistant({
      localFastPath: { mode: local ? "all" : "off" },
      modelActionPolicy: { mode: "allowlist", actionIds: ["task.complete"], allowDomainActions: true },
    })
    conversation = useAssistantConversation({ assistant, callModel })
    useInteractionActions({
      namespace: "task",
      execute,
      actions: {
        "task.complete": {
          attachTo: { entityType: "task" },
          executeScope: "object",
          modelCallable: true,
          voiceCallable,
          risk: "low",
          confirmation:
            confirmationMs === undefined ? undefined : { required: true, expiresInMs: confirmationMs },
          paramsFrom: ({ target }) => ({ taskId: target.entity?.id }),
        },
      },
    })
    return (
      <MultimodalGroup id="tasks" role="list" indexBy="visible_order">
        <MultimodalGroup id="a" role="list_item" label="例会" entity={{ type: "task", id: "1" }}>
          <span>甲</span>
        </MultimodalGroup>
        <MultimodalGroup id="b" role="list_item" label="例会" entity={{ type: "task", id: pageId + "-2" }}>
          <span>乙</span>
        </MultimodalGroup>
      </MultimodalGroup>
    )
  }
  const page = (id: string) => (
    <MultimodalProvider>
      <MultimodalPage id={id} title={id}>
        <Tasks pageId={id} />
      </MultimodalPage>
    </MultimodalProvider>
  )
  const view = render(page("home"))
  return {
    get api() {
      return api
    },
    get assistant() {
      return assistant
    },
    get conversation() {
      return conversation
    },
    execute,
    navigate: (id: string) => view.rerender(page(id)),
  }
}

import { OperationLedger, TaskSession } from "../../../packages/react/src"
it("C1 adapter ignores abort", async () => {
  const execute = vi.fn(() => ({ status: "changed" as const }))
  let receive!: (input: VoiceInput) => void
  let voice!: ReturnType<typeof useVoiceAdapter>
  const adapter = {
    start() {},
    stop() {},
    subscribe(fn: typeof receive) {
      receive = fn
      return () => {}
    },
  }
  function Page() {
    useInteractionActions({
      namespace: "task",
      execute,
      actions: {
        "task.complete": {
          attachTo: { entityType: "task" },
          executeScope: "object",
          risk: "low",
          voiceCallable: true,
        },
      },
    })
    voice = useVoiceAdapter(adapter)
    return (
      <MultimodalGroup id="a" role="list_item" label="例会" entity={{ type: "task", id: "1" }}>
        甲
      </MultimodalGroup>
    )
  }
  render(
    <MultimodalProvider
      resolvers={[
        {
          id: "local",
          kind: "rule",
          resolve: () => ({
            status: "resolved",
            actionId: "task.complete",
            targetId: "a",
            confidence: 1,
            utterance: "完成例会",
          }),
        },
      ]}
    >
      <Page />
    </MultimodalProvider>,
  )
  const ctl = new AbortController()
  await act(async () => {
    await voice.start({ signal: ctl.signal })
    ctl.abort()
  })
  await act(async () => {
    receive({ kind: "final", text: "完成例会", sessionId: "aborted", receivedAt: Date.now(), confidence: 1 })
  })
  console.log("on abort", execute.mock.calls.length)
  expect(execute).not.toHaveBeenCalled()
})
it("C2 same-storage windows", () => {
  const opts = { storage: sessionStorage, scope: "2-replicas" }
  const a = new OperationLedger(opts),
    b = new OperationLedger(opts)
  const make = (x: string) => ({ turnId: x, actionId: "send", resource: "r", commandId: x })
  expect(a.begin(make("a"))).toBeDefined()
  expect(b.begin(make("b"))).toBeUndefined()
  expect(b.begin({ ...make("b"), resource: "other" })).toBeDefined()
  const recovered = new OperationLedger(opts).pending()
  expect(recovered.map((row) => row.turnId)).toEqual(["a", "b"])
})
it("C3 stale user draft", () => {
  let removed = false
  const opts = { scope: "edit", read: () => (removed ? undefined : { version: 1, value: "old" }) }
  const task = new TaskSession(opts)
  task.step({ kind: "new", draft: { entityId: "s1", field: "comment", value: "my unsent comment" } })
  task.step({ kind: "suspend" })
  removed = true
  const step = task.step({ kind: "resume" })
  console.log("draft", step, task.active, task.suspended.length)
  expect(task.active).toBeUndefined()
  expect(task.suspended.length).toBe(1)
})
it("C4 ARIA-only controlled slide", () => {
  const value = 25
  const view = render(
    <div role="slider" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
      {value}
    </div>,
  )
  const slider = view.getByRole("slider")
  const result = executeDomPrimitiveAction(slider, "increase")
  expect(result.status).toBe("unsupported")
  expect(slider.getAttribute("aria-valuenow")).toBe("25")
  expect(slider.textContent).toBe("25")
})
it("C5 final-only input arrives after moving pages", async () => {
  const w = workspace()
  const endedAt = Date.now()
  expect(w.api.getSnapshot().visibleObjects.find((x) => x.id === "b")?.entity?.id).toBe("home-2")
  w.navigate("other")
  await act(async () => {
    await w.api.submitVoice({
      kind: "final",
      text: "完成第二个",
      sessionId: "old",
      endedAt,
      receivedAt: Date.now(),
      confidence: 1,
    })
  })
  expect(w.execute).not.toHaveBeenCalled()
})
it("C6 ledger settled in absence of task UI, then reload", async () => {
  const opts = {
    scope: "reload",
    storage: sessionStorage,
    validate: () => true,
    read: () => ({ value: 0, version: 1 }),
  }
  const draft = { entityId: "a", field: "x", value: 10 }
  const session = new TaskSession(opts)
  const ledger = new OperationLedger(opts)
  const step = session.step({ kind: "new", draft })
  if (step.kind !== "dispatch") throw Error("no plan")
  const req = ledger.begin({ turnId: step.plan.turnId, actionId: "move", resource: "a", commandId: "k" })!
  ledger.finish(req.requestId, { status: "pending", operationId: "q" })
  session.track(req.requestId, step.plan)
  ledger.receive(req.requestId, { status: "failed", version: 1 })
  const recovered = new OperationLedger(opts)
  await recovered.recover()
  const restored = new TaskSession(opts)
  expect(recovered.get(req.requestId)).toBeUndefined()
  expect(recovered.settledReceipt(req.requestId)?.status).toBe("failed")
  restored.settle(req.requestId)
  expect(restored.pendingPlans).toHaveLength(0)
  expect(restored.step({ kind: "new", draft }).kind).toBe("dispatch")
})
import { useAiBridge } from "../../../packages/react/src/ai-bridge"
it("C7 same high-risk declaration, local vs bridge", async () => {
  let api!: ReturnType<typeof useInteractionApi>
  let bridge!: ReturnType<typeof useAiBridge>
  const execute = vi.fn(() => ({ status: "changed" as const }))
  function Page() {
    api = useInteractionApi()
    bridge = useAiBridge()
    useInteractionActions({
      namespace: "task",
      execute,
      actions: {
        "task.complete": {
          attachTo: { entityType: "task" },
          executeScope: "object",
          risk: "high",
          modelCallable: true,
        },
      },
    })
    return (
      <MultimodalGroup id="a" role="list_item" label="例会" entity={{ type: "task", id: "1" }}>
        甲
      </MultimodalGroup>
    )
  }
  render(
    <MultimodalProvider
      resolvers={[
        {
          id: "local",
          kind: "rule",
          resolve: () => ({
            status: "resolved",
            actionId: "task.complete",
            targetId: "a",
            confidence: 1,
            utterance: "完成例会",
          }),
        },
      ]}
    >
      <Page />
    </MultimodalProvider>,
  )
  await act(async () => {
    const first = await bridge.begin({ text: "完成例会" }).propose({ action: "task.complete", target: "a" })
    expect(first.status).toBe("needs_confirmation")
    expect(execute).not.toHaveBeenCalled()
    bridge.cancel(first.turnId)
  })
  await act(async () => {
    await api.submitUtterance("完成例会")
  })
  expect(execute).not.toHaveBeenCalled()
})
