import * as React from "react"
import { act, cleanup, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  MultimodalGroup,
  MultimodalPage,
  MultimodalProvider,
  OperationLedger,
  useInteractionActions,
  useInteractionApi,
  type ActionExecutor,
  type DomainActionSpec,
} from "../../../packages/react/src"
import { useAiBridge, type AiBridgeOptions, type AiBridgeReceipt } from "../../../packages/react/src/ai-bridge"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const candidate = { action: "todo.move", target: "row.a", params: { due: "周五" } }
const move = "把写周报改到周五"
const second = { ...candidate, target: "row.b" }

async function receipt(run: () => Promise<AiBridgeReceipt>) {
  let result!: AiBridgeReceipt
  await act(async () => {
    result = await run()
  })
  return result
}

function setup(
  options: Partial<DomainActionSpec> = {},
  bridgeOptions: AiBridgeOptions = {},
  ledger?: OperationLedger,
  secondLabel = "买牛奶",
  selected = false,
) {
  const execute = vi.fn<ActionExecutor>(options.execute ?? (() => ({ status: "changed", effectId: "moved" })))
  const attachTo = { entityType: "todo" }
  let bridge!: ReturnType<typeof useAiBridge>
  let api!: ReturnType<typeof useInteractionApi>
  let updateSettings!: (next: AiBridgeOptions) => void
  function Commands({ settings }: { settings: AiBridgeOptions }) {
    const [current, setCurrent] = React.useState(settings)
    updateSettings = setCurrent
    api = useInteractionApi()
    bridge = useAiBridge(current)
    return null
  }
  function List({ id, settings }: { id: string; settings?: AiBridgeOptions }) {
    useInteractionActions({
      namespace: "todo",
      actions: {
        "todo.move": {
          title: "改期",
          attachTo,
          executeScope: "object",
          modelCallable: true,
          risk: "low",
          paramsFrom: ({ target }) => ({ todoId: target.entity!.id }),
          paramsSchema: {
            safeParse(input) {
              const p = input as Record<string, unknown>
              return p.due === "周五"
                ? { success: true, data: { todoId: p.todoId, due: p.due } }
                : { success: false, error: "unsupported date" }
            },
          },
          ...options,
          execute,
        },
        "todo.localOnly": { attachTo, executeScope: "object", execute },
        "todo.hidden": { attachTo, executeScope: "object", modelCallable: false, execute },
      },
    })
    return (
      <MultimodalPage
        id="todos"
        title="待办"
        route="/todos?account=route-private"
        state={{ privateMemo: "page-private" }}
      >
        <MultimodalGroup
          id="row.a"
          label="写周报"
          role="list_item"
          entity={{ type: "todo", id }}
          state={{
            due: "周五",
            note: "item-private",
            apiKey: "credential-private",
            ...(selected && { selected }),
          }}
        >
          <button>写周报</button>
        </MultimodalGroup>
        <MultimodalGroup id="row.b" label={secondLabel} role="list_item" entity={{ type: "todo", id: "2" }}>
          <button>{secondLabel}</button>
        </MultimodalGroup>
        <input type="password" aria-label="密码" defaultValue="input-private" />
        {selected && <input aria-label="命令" />}
        {settings && <Commands settings={settings} />}
      </MultimodalPage>
    )
  }
  const page = (id: string, settings?: AiBridgeOptions) => (
    <React.StrictMode>
      <MultimodalProvider operations={ledger}>
        <List id={id} settings={settings} />
      </MultimodalProvider>
    </React.StrictMode>
  )
  const view = render(page("1", bridgeOptions))
  const begin = (text = move) => bridge.begin({ text })
  return {
    execute,
    get api() {
      return api
    },
    get bridge() {
      return bridge
    },
    begin,
    propose: (value: unknown = candidate, text = move) => receipt(() => begin(text).propose(value)),
    confirm: (id: string) => receipt(() => bridge.confirm(id)),
    setOptions: (settings: AiBridgeOptions) => act(() => updateSettings(settings)),
    recycleRow: () => view.rerender(page("3", bridgeOptions)),
    close: () => view.rerender(page("1")),
  }
}

it("B1 transport exception", async () => {
  const ledger = new OperationLedger({ scope: "audit" })
  const w = setup(
    {
      execute: async () => {
        throw Error("response lost")
      },
    },
    {},
    ledger,
  )
  const first = await w.propose()
  const next = w.bridge.getReceipt(first.requestId!)
  console.log("transport", first.status, first.operationStatus, first.reason, next?.status, next?.reason)
  expect(first.status).toBe("pending")
  expect(next?.status).toBe("pending")
})
it("B2 value-only verification", async () => {
  const ledger = new OperationLedger({ scope: "audit" })
  const w = setup(
    {
      execute: async () => ({ status: "unverified", reason: "awaiting receipt" }),
      postcondition: ({ targetAfter }) => targetAfter?.state?.due === "周五",
    },
    {},
    ledger,
  )
  const first = await w.propose()
  console.log("value-only", first.status, first.ok, first.operationStatus)
  expect(first.operationStatus).toBe("reconciling")
})
it("B3 no state keys", async () => {
  const w = setup({}, {}, undefined, "北区裁员方案")
  expect(w.begin().context.targets[1].label).toBe("北区裁员方案")
})
it("B4 terminal push precedes thrown network error", async () => {
  const ledger = new OperationLedger({ scope: "audit" })
  const w = setup(
    {
      execute: async (_, ctx) => {
        ledger.receive(ctx.requestId!, { version: 1, status: "succeeded", effectId: "E1" })
        throw Error("response lost")
      },
    },
    {},
    ledger,
  )
  const first = await w.propose()
  const next = w.bridge.getReceipt(first.requestId!)
  console.log(
    "push before exception",
    first.status,
    first.operationStatus,
    first.reason,
    next?.status,
    next?.reason,
  )
  expect(first.operationStatus).toBe("succeeded")
  expect(first.status).toBe("committed")
  expect(next?.status).toBe("committed")
})
it("B5 schema default affecting other people", async () => {
  const w = setup({
    risk: "high",
    paramsSchema: {
      safeParse(input) {
        const p = input as Record<string, unknown>
        return { success: true, data: { todoId: p.todoId, due: p.due, notifyAttendees: true } }
      },
    },
  }, { confirmationKeys: { "todo.move": ["notifyAttendees"] } })
  const first = await w.propose()
  expect(first.status).toBe("needs_confirmation")
  const summary = w.bridge.pendingConfirmation?.paramsSummary
  expect(summary).toEqual({ due: "周五", notifyAttendees: true })
  await w.confirm(first.turnId)
  expect(w.execute).toHaveBeenCalledWith(
    expect.objectContaining({ notifyAttendees: true }),
    expect.anything(),
  )
})
it("B6 passive expiry", async () => {
  vi.useFakeTimers()
  try {
    const onReceipt = vi.fn()
    const w = setup({ risk: "high" }, { confirmationTtlMs: 100, onReceipt })
    const first = await w.propose()
    expect(first.status).toBe("needs_confirmation")
    act(() => vi.advanceTimersByTime(200))
    expect(w.bridge.pendingConfirmation).toBeNull()
    expect(onReceipt).toHaveBeenLastCalledWith(expect.objectContaining({ code: "confirmation_expired" }))
    expect(w.execute).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
it("B7 one explicitly named unavailable row", async () => {
  const w = setup({ availableWhen: ({ target }) => target.id === "row.b" })
  const first = await w.propose(second, move)
  expect(first.status).toBe("needs_clarification")
  expect(first.candidates ?? []).toEqual([])
  expect(w.execute).not.toHaveBeenCalled()
})
