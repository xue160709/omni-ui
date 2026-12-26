import * as React from "react"
import * as runtime from "../src/runtime"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  MultimodalGroup,
  MultimodalPage,
  MultimodalProvider,
  OperationLedger,
  useInteractionActions,
  useInteractionApi,
  type ActionExecutor,
  type DomainActionSpec,
} from "../src"
import { useAiBridge, type AiBridgeOptions, type AiBridgeReceipt } from "../src/ai-bridge"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const candidate = { action: "todo.move", target: "row.a", params: { due: "周五" } }
const move = "把写周报改到周五"
const point = "把这个改到周五"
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
  selected = false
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
          state={{ due: "今天", note: "item-private", apiKey: "credential-private", ...(selected && { selected }) }}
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

describe("useAiBridge", () => {
  it("exposes only opted-in actions, safe metadata and explicit state keys", () => {
    const w = setup({}, { paramHints: { "todo.move": { due: ["周五"], apiKey: "hint-private" } } })
    const { context } = w.begin("买牛奶 Bearer token_secret_987654321")
    expect(context.targets.map((t) => t.id)).toEqual(["row.a", "row.b"])
    expect(context.actions.map((a) => a.id)).toEqual(["todo.move"])
    expect(context.actions[0].paramsHint).toMatchObject({ due: ["周五"] })
    expect(context.utterance).toBe("[redacted]")
    expect(context.targets[0]).not.toHaveProperty("entity.id")
    expect(JSON.stringify(context)).not.toMatch(
      /private|今天|stateVersion|actionSpecs|primitiveActions|contextHash|snapshot/
    )
    expect(Object.isFrozen(context.targets[0].actions)).toBe(true)
    w.setOptions({ stateKeys: ["due", "apiKey"] })
    const exposed = w.begin().context
    expect(exposed.targets[0].state).toMatchObject({ due: "今天" })
    expect(JSON.stringify(exposed)).not.toContain("private")
    w.setOptions({ allowedActionIds: [] })
    expect(w.begin().context.targets).toHaveLength(0)
  })

  it("fails closed for an invalid object limit or an unclassified risk under an explicit risk filter", () => {
    const w = setup({ risk: undefined }, { allowedRiskLevels: ["low"] })
    expect(w.begin().context.actions).toHaveLength(0)
    w.setOptions({ maxObjects: NaN })
    expect(w.begin().context.targets).toHaveLength(0)
    w.setOptions({ maxObjects: 0 })
    expect(w.begin().context.targets).toHaveLength(0)
  })

  it("prevents writes outside the original target and action projection", async () => {
    const w = setup({}, { maxObjects: 1 })
    const turn = w.begin("把买牛奶改到周五")
    expect(turn.context.targets.map((t) => t.id)).toEqual(["row.a"])
    w.setOptions({ maxObjects: 20 })
    expect((await receipt(() => turn.propose(second))).ok).toBe(false)
    for (const action of ["todo.localOnly", "todo.hidden", "primitive.click", "other"]) {
      expect((await w.propose({ ...candidate, action })).ok).toBe(false)
    }
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("rejects forged metadata, non-JSON parameters and prototype keys before dispatch", async () => {
    const w = setup()
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    const forged = [
      null,
      [candidate],
      { ...candidate, confirmed: true },
      { ...candidate, source: {} },
      { ...candidate, turnId: "previous" },
      { ...candidate, commandId: "previous" },
      ...[NaN, Infinity, new Date(), () => 0, cycle, JSON.parse('{"__proto__":{}}'), { confirmed: true }].map(
        (bad) => ({ ...candidate, params: { due: "周五", bad } })
      ),
    ]
    for (const value of forged) expect((await w.propose(value)).ok).toBe(false)
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("applies the local schema and authorization even to plausible model output", async () => {
    const authorize = vi.fn(() => false)
    const w = setup({ authorize })
    expect((await w.propose({ ...candidate, params: { due: "周四" } })).ok).toBe(false)
    expect(authorize).not.toHaveBeenCalled()
    expect((await w.propose()).ok).toBe(false)
    expect(authorize).toHaveBeenCalledOnce()
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("rejects model parameters when no local schema is registered", async () => {
    const w = setup({ paramsSchema: undefined })
    expect((await w.propose()).ok).toBe(false)
    expect(w.execute).not.toHaveBeenCalled()
    expect((await w.propose({ action: "todo.move", target: "row.a" })).status).toBe("committed")
    expect(w.execute.mock.calls[0][0]).toEqual({ type: "todo.move", todoId: "1" })
  })

  it("blocks negative utterances, questions, and ambiguous or mismatched references", async () => {
    const w = setup()
    for (const text of [
      "",
      "不要把写周报改到周五",
      "能否把写周报改到周五？",
      "把写周报改到周五是什么意思",
      "改第二项到周五",
      "改第十一项到周五",
      point,
    ]) {
      expect((await w.propose(candidate, text)).ok).toBe(false)
    }
    fireEvent.click(screen.getByText("写周报"))
    expect((await w.propose(second, point)).ok).toBe(false)
    expect(w.execute).not.toHaveBeenCalled()
    expect(await w.propose(candidate, point)).toMatchObject({ status: "committed", effectId: "moved" })
    expect(w.execute).toHaveBeenCalledOnce()
  })

  it("requires confirmation for an action with no risk classification", async () => {
    const w = setup({ risk: undefined })
    expect((await w.propose()).status).toBe("needs_confirmation")
    expect(w.execute).not.toHaveBeenCalled()
  })

  it.each(["推迟到周五：买牛奶", "改为完成，买牛奶", "Move to Friday: 买牛奶"])(
    "retains a named target following a value in %s", async text => {
      const w = setup()
      fireEvent.click(screen.getByText("写周报"))
      expect((await w.propose(candidate, text)).status).toBe("needs_clarification")
      expect(w.execute).not.toHaveBeenCalled()
      expect((await w.propose(second, text)).status).toBe("committed")
    }
  )

  it("retains a single selected row when the page command input has focus", async () => {
    const w = setup({}, {}, undefined, "买牛奶", true)
    act(() => screen.getByLabelText("命令").focus())
    expect(w.begin().context.focus.selectedTargetIds).toEqual(["row.a"])
    expect((await w.propose(second, "把选中的改到周五")).status).toBe("needs_clarification")
    expect((await w.propose(candidate, "把选中的改到周五")).status).toBe("committed")
  })

  it("asks the host to disambiguate duplicate labels", async () => {
    const w = setup({}, {}, undefined, "写周报")
    expect((await w.propose()).status).toBe("needs_clarification")
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("does not fall back to the only available action when the user points elsewhere", async () => {
    const w = setup({ availableWhen: ({ target }) => target.id === "row.b" })
    fireEvent.click(screen.getByText("写周报"))
    expect(w.begin().context.targets.map((t) => t.id)).toEqual(["row.b"])
    expect((await w.propose(second, point)).status).toBe("needs_clarification")
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("does not infer a different target for the demo's short request", async () => {
    const w = setup()
    fireEvent.click(screen.getByText("写周报"))
    expect((await w.propose(second, "改到周五")).status).toBe("needs_clarification")
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("never treats an argument matching another row's name as a redirect of a pointing gesture", async () => {
    const w = setup({}, {}, undefined, "周五")
    fireEvent.click(screen.getByText("写周报"))
    expect((await w.propose(second, point)).status).toBe("needs_clarification")
    expect(w.execute).not.toHaveBeenCalled()
    expect((await w.propose(candidate, point)).status).toBe("committed")
  })

  it("does not mistake a short command's parameter for a different target", async () => {
    const w = setup({}, {}, undefined, "周五")
    fireEvent.click(screen.getByText("写周报"))
    expect((await w.propose(second, "改到周五")).status).toBe("needs_clarification")
    expect(w.execute).not.toHaveBeenCalled()
    expect((await w.propose(candidate, "改到周五")).status).toBe("committed")
  })

  it("clarifies conflicting row names and ordinals before executing", async () => {
    const w = setup()
    expect((await w.propose(second, "把第二项写周报改到周五")).status).toBe("needs_clarification")
    expect(w.execute).not.toHaveBeenCalled()
  })

  it.each(["把写周报改到这个周五", "Move 写周报 to this Friday"])(
    "keeps a time expression from overriding the named row in %s",
    async (text) => {
      const w = setup()
      fireEvent.click(screen.getByText("买牛奶"))
      expect((await w.propose(second, text)).status).toBe("needs_clarification")
      expect(w.execute).not.toHaveBeenCalled()
      expect((await w.propose(candidate, text)).status).toBe("committed")
    }
  )

  it("clarifies an explicit name that disagrees with a pointer", async () => {
    const w = setup()
    fireEvent.click(screen.getByText("买牛奶"))
    expect((await w.propose(second, "把这个写周报改到周五")).status).toBe("needs_clarification")
    expect(w.execute).not.toHaveBeenCalled()
  })

  it.each(["买牛奶", "购买鲜牛奶"])(
    "does not silently choose one of two named rows including %s",
    async (label) => {
      const w = setup({}, {}, undefined, label)
      fireEvent.click(screen.getByText(label))
      expect((await w.propose(second, "把写周报和" + label + "改到周五")).status).toBe("needs_clarification")
      expect(w.execute).not.toHaveBeenCalled()
    }
  )

  it("recognizes a complete title even if a shorter title is nested inside it", async () => {
    const w = setup({}, {}, undefined, "写周报初稿")
    expect((await w.propose(second, "把写周报初稿改到周五")).status).toBe("committed")
    expect(w.execute.mock.calls[0][0]).toMatchObject({ todoId: "2" })
  })

  it("keeps unavailable namesakes in the ambiguity check", async () => {
    const w = setup({ availableWhen: ({ target }) => target.id === "row.b" }, {}, undefined, "写周报")
    expect((await w.propose(second)).status).toBe("needs_clarification")
    expect(w.execute).not.toHaveBeenCalled()
  })

  it.each(["第一季度汇报", "第一阶段总结", "第2版方案", "IT工单"])(
    "treats %s as a title, not a row number or pronoun",
    async (title) => {
      const w = setup({}, {}, undefined, title)
      const text = "把" + title + "改到周五"
      expect((await w.propose(candidate, text)).status).toBe("needs_clarification")
      expect(w.execute).not.toHaveBeenCalled()
      expect((await w.propose(second, text)).status).toBe("committed")
    }
  )

  it("keeps a page action usable after a click inside an unrelated row", async () => {
    const w = setup({
      title: "刷新列表",
      executeScope: "page",
      attachTo: { id: "todos" },
      paramsFrom: {},
      paramsSchema: undefined,
    })
    fireEvent.click(screen.getByText("写周报"))
    const refresh = { action: "todo.move", target: "todos" }
    expect(w.begin().context.targets.map((t) => t.id)).toContain("todos")
    expect((await w.propose(refresh, "刷新这个")).status).toBe("needs_clarification")
    expect((await w.propose(refresh, "刷新列表")).status).toBe("committed")
    expect(w.execute).toHaveBeenCalledOnce()
  })

  it("keeps a truncated duplicate and an unavailable first row in the reference check", async () => {
    const w = setup({}, { maxObjects: 1 }, undefined, "写周报")
    expect((await w.propose()).status).toBe("needs_clarification")
    fireEvent.click(screen.getAllByText("写周报")[1])
    expect(w.begin().context.targets.map((t) => t.id)).toEqual(["row.b"])
    expect((await w.propose(second, "把第一项改到周五")).ok).toBe(false)
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("uses visible order even if another row was recently focused", async () => {
    const w = setup()
    fireEvent.click(screen.getByText("买牛奶"))
    expect((await w.propose(candidate, "把第一项改到周五")).status).toBe("committed")
    expect(w.execute.mock.calls[0][0]).toMatchObject({ todoId: "1" })
  })

  it("binds IDs locally, preserves validated params through confirmation and rejects replay", async () => {
    const w = setup({ risk: "medium" })
    const proposal = { ...candidate, params: { due: "周五", todoId: "2", extra: "ignored" } }
    const turn = w.begin()
    expect(await receipt(() => turn.propose(proposal))).toMatchObject({ status: "needs_confirmation" })
    expect(w.bridge.pendingConfirmation).toMatchObject({ turnId: turn.turnId, target: { id: "row.a" } })
    expect(w.bridge.pendingConfirmation?.paramsSummary).toEqual({ due: "周五" })
    expect(w.execute).not.toHaveBeenCalled()
    proposal.params.due = "周六"
    await act(async () => {
      await Promise.all([w.bridge.confirm(turn.turnId), w.bridge.confirm(turn.turnId)])
    })
    expect(w.bridge.pendingConfirmation).toBeNull()
    expect((await receipt(() => turn.propose(proposal))).ok).toBe(false)
    expect(w.execute).toHaveBeenCalledTimes(1)
    const [action, context] = w.execute.mock.calls[0]
    expect(action).toEqual({ type: "todo.move", todoId: "1", due: "周五" })
    expect(context.command?.source.modelGenerated).toBe(true)
  })

  it("blocks a hidden schema default until it is allowed in the local summary", async () => {
    const w = setup({ risk: "high", paramsSchema: {
      safeParse: () => ({ success: true as const, data: { due: "周五", notifyAttendees: true } }),
    } })
    expect(await w.propose()).toMatchObject({ code: "invalid_params" })
    expect(w.bridge.pendingConfirmation).toBeNull()
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("binds confirmation to the normalized parameters without re-parsing the preview", async () => {
    let day = "星期五"
    const safeParse = vi.fn(() => ({ success: true as const, data: { due: day } }))
    const w = setup({ risk: "medium", paramsSchema: { safeParse } })
    const approval = await w.propose()
    expect(w.bridge.pendingConfirmation?.paramsSummary).toEqual({ due: day })
    expect(safeParse).toHaveBeenCalledOnce()
    day = "星期六"
    expect(await w.confirm(approval.turnId)).toMatchObject({ ok: false, code: "confirmation_mismatch" })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("honors the bridge's shorter confirmation deadline through async authorization", async () => {
    let allow!: (ok: boolean) => void
    const check = new Promise<boolean>((resolve) => {
      allow = resolve
    })
    const w = setup({ risk: "high", authorize: () => check }, { confirmationTtlMs: 2_000 })
    const approval = await w.propose()
    const expiresAt = w.bridge.pendingConfirmation!.expiresAt
    const result = await receipt(async () => {
      const pending = w.bridge.confirm(approval.turnId)
      vi.spyOn(Date, "now").mockReturnValue(expiresAt + 1)
      allow(true)
      return pending
    })
    expect(w.execute).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok: false, code: "confirmation_expired" })
  })

  it("keeps local bindings out of the preview even if the model guessed their exact values", async () => {
    const paramsFrom = vi.fn(() => ({ todoId: "1", scope: "internal" }))
    const w = setup({
      risk: "medium",
      paramsFrom,
      paramsSchema: { safeParse: (value) => ({ success: true, data: value as Record<string, unknown> }) },
    })
    const proposal = { ...candidate, params: { ...candidate.params, todoId: "1", scope: "internal" } }
    const pending = await w.propose(proposal)
    expect(w.bridge.pendingConfirmation?.paramsSummary).toEqual({ due: "周五" })
    expect(await w.confirm(pending.turnId)).toMatchObject({ status: "committed" })
    expect(paramsFrom).toHaveBeenCalledOnce()
    expect(w.execute.mock.calls[0][0]).toMatchObject({ todoId: "1", scope: "internal", due: "周五" })
  })

  it("never writes mutated schema output after authorization starts", async () => {
    let allow!: (ok: boolean) => void
    const wait = new Promise<boolean>((resolve) => {
      allow = resolve
    })
    const data = { due: "周五" }
    const w = setup({
      risk: "medium",
      paramsSchema: { safeParse: () => ({ success: true, data }) },
      authorize: () => wait,
    })
    const approval = await w.propose()
    const receiptAfterAuth = await receipt(async () => {
      const result = w.bridge.confirm(approval.turnId)
      data.due = "周六"
      allow(true)
      return result
    })
    expect(receiptAfterAuth.status).toBe("committed")
    expect(w.execute.mock.calls[0][0]).toMatchObject({ due: "周五" })
  })

  it.each([{ risk: "high" as const }, { confirmation: { required: true } }])(
    "requires a trusted, active, unexpired confirmation for %j",
    async (spec) => {
      const w = setup(spec)
      const result = await w.propose()
      expect(result.status).toBe("needs_confirmation")
      expect((await w.confirm("foreign-turn")).ok).toBe(false)
      act(() => w.bridge.cancel(result.turnId))
      expect((await w.confirm(result.turnId)).ok).toBe(false)
      const next = await w.propose()
      const deadline = w.bridge.pendingConfirmation!.expiresAt
      vi.spyOn(Date, "now").mockReturnValue(deadline + 1)
      expect((await w.confirm(next.turnId)).ok).toBe(false)
      expect(w.execute).not.toHaveBeenCalled()
    }
  )

  it("rejects delayed proposals after a new turn, changed focus, entity recycling or unmount", async () => {
    const w = setup()
    const old = w.begin()
    const changedFocus = w.begin()
    fireEvent.click(screen.getByText("买牛奶"))
    for (const turn of [old, changedFocus]) expect((await receipt(() => turn.propose(candidate))).ok).toBe(false)
    const recycled = w.begin()
    w.recycleRow()
    expect((await receipt(() => recycled.propose(candidate))).ok).toBe(false)
    const closed = w.begin()
    w.close()
    expect((await receipt(() => closed.propose(candidate))).ok).toBe(false)
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("respects a newly restricted allowlist before proposing and while awaiting approval", async () => {
    const w = setup({ risk: "high" })
    const old = w.begin()
    w.setOptions({ allowedActionIds: [] })
    expect((await receipt(() => old.propose(candidate))).status).not.toBe("needs_confirmation")
    w.setOptions({})
    const result = await w.propose()
    expect(result.status).toBe("needs_confirmation")
    w.setOptions({ allowedActionIds: [] })
    expect((await w.confirm(result.turnId)).ok).toBe(false)
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("removes an old confirmation when ordinary runtime input replaces it", async () => {
    const w = setup({ risk: "high" })
    const result = await w.propose()
    expect(result.status).toBe("needs_confirmation")
    await act(async () => {
      await w.api.resolveText("停止")
    })
    expect(w.bridge.pendingConfirmation).toBeNull()
    expect((await w.confirm(result.turnId)).ok).toBe(false)
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("discards the host's slow answer after a newer text interaction in the same provider", async () => {
    const w = setup({ stalePolicy: { mode: "revalidate" } })
    const turn = w.begin()
    await act(async () => {
      await w.api.resolveText("停止")
    })
    expect((await receipt(() => turn.propose(candidate))).ok).toBe(false)
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("drops an old proposal when another input finishes before React commits", async () => {
    const w = setup({ stalePolicy: { mode: "revalidate" } })
    const turn = w.begin()
    const result = await receipt(async () => {
      await w.api.resolveText("停止")
      return turn.propose(candidate)
    })
    expect(w.execute).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
  })

  it.each(["text", "voice"])("does not let an old answer supersede new %s before React commits", async (mode) => {
    const w = setup({ stalePolicy: { mode: "revalidate" } })
    const turn = w.begin()
    const result = await receipt(async () => {
      const stop =
        mode === "voice"
          ? w.api.resolveVoice({ kind: "final", text: "停止", receivedAt: Date.now() })
          : w.api.resolveText("停止")
      const pending = turn.propose(candidate)
      await stop
      return pending
    })
    expect(w.execute).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok: false, code: "turn_superseded" })
  })

  it("keeps an uncommitted voice preview from cancelling a valid proposal", async () => {
    const w = setup({ stalePolicy: { mode: "revalidate" } })
    const turn = w.begin()
    const result = await receipt(async () => {
      await w.api.resolveVoice({ kind: "partial", text: "等", receivedAt: Date.now() })
      return turn.propose(candidate)
    })
    expect(result.status).toBe("committed")
    expect(w.execute).toHaveBeenCalledOnce()
  })

  it("consumes a turn once and reports the real outcome of an already started executor", async () => {
    let finish!: () => void
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    const w = setup({
      execute: async () => {
        await done
        return { status: "changed", effectId: "real-effect", data: { private: true } }
      },
    })
    const turn = w.begin()
    let result!: Promise<AiBridgeReceipt>
    await act(async () => {
      result = turn.propose(candidate)
      expect((await turn.propose(candidate)).ok).toBe(false)
    })
    expect(w.execute).toHaveBeenCalledOnce()
    await act(async () => {
      w.begin("等一下")
      finish()
      const completed = await result
      expect(completed).toMatchObject({ status: "committed", effectId: "real-effect" })
      expect(JSON.stringify(completed)).not.toContain("private")
    })
  })

  it("does not lose a valid authorization when unrelated host options change", async () => {
    let allow!: (ok: boolean) => void
    const check = new Promise<boolean>((resolve) => {
      allow = resolve
    })
    const w = setup({ authorize: () => check, stalePolicy: { mode: "revalidate", stateKeys: ["due"] } })
    let result!: Promise<AiBridgeReceipt>
    await act(async () => {
      result = w.begin().propose(candidate)
    })
    w.setOptions({
      onReceipt: () => {
        throw new Error("observer-private")
      },
    })
    await act(async () => {
      allow(true)
      const received = await result
      expect(received.status, JSON.stringify(received)).toBe("committed")
    })
    expect(w.execute).toHaveBeenCalledOnce()
  })

  it.each([
    "supersede",
    "unmount",
    "revoke",
    "require-approval",
    "revoke-during-confirm",
    "ordinary-input",
    "ordinary-during-confirm",
  ] as const)("blocks stale writes during asynchronous authorization on %s", async (change) => {
    let allow!: (ok: boolean) => void
    const check = new Promise<boolean>((resolve) => {
      allow = resolve
    })
    const authorize = vi.fn(() => check)
    const confirming = change === "unmount" || change.endsWith("-during-confirm")
    const w = setup({
      authorize,
      risk: confirming ? "medium" : "low",
      stalePolicy: { mode: "revalidate", stateKeys: ["due"] },
    })
    const approval = confirming ? await w.propose() : null
    let result!: Promise<AiBridgeReceipt>
    await act(async () => {
      result = approval ? w.bridge.confirm(approval.turnId) : w.begin().propose(candidate)
      await Promise.resolve()
    })
    expect(authorize).toHaveBeenCalledOnce()
    if (change === "supersede")
      act(() => {
        w.begin("等一下")
      })
    if (change === "unmount") w.close()
    if (change.startsWith("ordinary"))
      await act(async () => {
        await w.api.resolveText("停止")
      })
    if (change.startsWith("revoke")) w.setOptions({ allowedActionIds: [] })
    if (change === "require-approval") w.setOptions({ requireConfirmationForRisk: ["low"] })
    await act(async () => {
      allow(true)
      await result
    })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("keeps executor exceptions and private business data out of receipts", async () => {
    const w = setup({
      execute: () => {
        throw new Error("db-private")
      },
    })
    const result = await w.propose()
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).not.toContain("private")
  })

  it("does not relay a success message when the postcondition fails", async () => {
    const w = setup({
      execute: () => ({ status: "changed", message: "saved prematurely" }),
      postcondition: () => false,
      verificationTimeoutMs: 1,
    })
    const result = await w.propose()
    expect(result).toMatchObject({ ok: false, status: "failed" })
    expect(result.message).toBeUndefined()
  })

  it("distinguishes no change from an unverified legacy executor", async () => {
    const w = setup()
    w.execute.mockReturnValueOnce({ status: "noop", reason: "unchanged" }).mockReturnValueOnce(undefined)
    expect((await w.propose()).status).toBe("noop")
    expect((await w.propose()).status).toBe("unverified")
  })

  it("projects final receipts only for its own requests from the provider ledger", async () => {
    const ledger = new OperationLedger({ scope: "bridge-test", pollMs: 0 })
    const onOperationSettled = vi.fn()
    const w = setup(
      { execute: () => ({ status: "pending", operationId: "job-1" }) },
      { onOperationSettled },
      ledger
    )
    expect(w.api.operations).toBe(ledger)
    const foreign = ledger.begin({ commandId: "other", actionId: "other", resource: "other", turnId: "other" })!
    expect(w.bridge.getReceipt(foreign.requestId)).toBeUndefined()
    const result = await w.propose()
    expect(result).toMatchObject({ ok: false, status: "pending", operationId: "job-1" })
    const id = result.requestId!
    expect(w.bridge.getReceipt(id)?.status).toBe("pending")
    act(() => {
      ledger.receive(id, { version: 1, status: "succeeded", effectId: "saved" })
      ledger.receive(id, { version: 1, status: "succeeded", effectId: "saved" })
    })
    expect(onOperationSettled).toHaveBeenCalledOnce()
    expect(w.bridge.getReceipt(id)).toMatchObject({
      status: "committed",
      turnId: result.turnId,
      effectId: "saved",
    })
  })

  it("updates a previously settled receipt if the ledger reconciles a contradictory push", async () => {
    const ledger = new OperationLedger({
      scope: "bridge-reconcile",
      pollMs: 0,
      query: async () => ({ version: 3, status: "failed" }),
    })
    const onOperationSettled = vi.fn()
    const w = setup(
      { execute: () => ({ status: "pending", operationId: "job" }) },
      { onOperationSettled },
      ledger
    )
    const id = (await w.propose()).requestId!
    await act(async () => {
      ledger.receive(id, { version: 1, status: "succeeded" })
      ledger.receive(id, { version: 2, status: "failed" })
    })
    expect(ledger.get(id)?.status).toBe("failed")
    expect(w.bridge.getReceipt(id)?.status).toBe("failed")
    expect(onOperationSettled.mock.calls.map(([receipt]) => receipt.status)).toEqual(["committed", "failed"])
  })

  it("reports an earlier server failure instead of a late successful executor response", async () => {
    const ledger = new OperationLedger({ scope: "bridge-before-execute", pollMs: 0 })
    const w = setup(
      {
        execute: (_action, context) => {
          ledger.receive(context.requestId!, { version: 1, status: "failed" })
          return { status: "changed", message: "saved", effectId: "late-client-effect" }
        },
      },
      {},
      ledger
    )
    const result = await w.propose()
    expect(result).toMatchObject({ ok: false, status: "failed", operationStatus: "failed" })
    expect(result.message).toBeUndefined()
    expect(result.effectId).toBeUndefined()
    expect(w.bridge.getReceipt(result.requestId!)).toEqual(result)
  })
})

describe("bounded bridge selectors", () => {
  const proposal = (selector: unknown) => ({action: "todo.move", selector, params:{due:"周五"}})
  it("resolves an exact query, a presentation ordinal and a selection locally", async () => {
    const w = setup()
    expect((await w.propose(proposal({kind:"query",text:"写周报"}))).status).toBe("committed")
    expect((await w.propose(proposal({kind:"ordinal",index:2}), "把第二项改到周五")).status).toBe("committed")
    fireEvent.click(screen.getByText("买牛奶"))
    expect((await w.propose(proposal({kind:"selected"}), point)).status).toBe("committed")
    expect(w.execute.mock.calls.map(([a]) => a.todoId)).toEqual(["1","2","2"])
  })
  it("never treats a model selector as permission to access an unexposed target or batch", async () => {
    const w = setup({}, {maxObjects:1})
    for (const value of [
      proposal({kind:"query",text:"买牛奶"}),proposal({kind:"ordinal",index:2}),
      proposal({kind:"ordinal",index:1,scope:"forged"}),proposal({kind:"all"}),
      {...candidate, selector:{kind:"selected"}}, candidate,
    ]) expect((await w.propose(value, "把全部改到周五")).ok).toBe(false)
    expect((await w.propose(proposal({kind:"query",text:"买牛奶"}),"把买牛奶改到周五")).ok).toBe(false)
    expect(w.execute).not.toHaveBeenCalled()
  })
  it("keeps selector approval local and invalidates it when the record is replaced", async () => {
    const w = setup({risk:"medium"})
    const first = await w.propose(proposal({kind:"query",text:"写周报"}))
    expect(first.status).toBe("needs_confirmation")
    expect((await w.confirm(first.turnId)).status).toBe("committed")
    const pending = await w.propose(proposal({kind:"query",text:"写周报"}))
    expect(pending.status).toBe("needs_confirmation")
    w.recycleRow()
    expect((await w.confirm(pending.turnId)).ok).toBe(false)
    expect(w.execute).toHaveBeenCalledTimes(1)
  })
  it("refuses to fit oversized utterances by cutting them or dropping negations", () => {
    const w = setup()
    expect(() => w.begin("不要".repeat(2000))).toThrow(/budget/)
  })
  it("binds the displayed approval to the same command and decision", async () => {
    const useApi = runtime.useInteractionApi
    let swapped = false
    vi.spyOn(runtime, "useInteractionApi").mockImplementation(() => {
      const api = useApi()
      return { ...api, getTurn(id) {
        const original = api.getTurn(id)
        if (!swapped || !original?.pendingCommand) return original
        const cmd = original.pendingCommand
        return {...original, pendingCommand:{...cmd, decisionBinding:{...cmd.decisionBinding, canonical:"swapped"}}}
      } }
    })
    const w = setup({risk:"medium"})
    const {turnId} = await w.propose()
    swapped = true
    expect(await w.confirm(turnId)).toMatchObject({status:"rejected",code:"command_changed"})
    expect(w.execute).not.toHaveBeenCalled()
  })
  it("does not misreport an already completed confirmation if the return path throws", async () => {
    const useApi = runtime.useInteractionApi
    const wrap = vi.fn()
    vi.spyOn(runtime,"useInteractionApi").mockImplementation(() => {
      const api = useApi()
      return { ...api, async confirmTurn(...args) {
        await api.confirmTurn(...args)
        wrap()
        throw Error("lost return value")
      } }
    })
    const w = setup({risk:"medium"})
    const {turnId} = await w.propose()
    expect(await w.confirm(turnId)).toMatchObject({status:"committed"})
    expect(wrap).toHaveBeenCalledOnce()
    expect((await w.confirm(turnId)).ok).toBe(false)
    expect(w.execute).toHaveBeenCalledOnce()
  })
})
