import * as React from "react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  MultimodalProvider, MultimodalGroup, MultimodalPage, useInteractionActions,
  useInteractionApi, useInteractionAssistant, useAssistantConversation, useActionExecutor, useVoiceAdapter,
} from "../src"
import { executeDomPrimitiveAction } from "../src/primitive-executor"
import type { VoiceInput } from "@xue160709/omni-ui-core/advanced"

afterEach(() => { cleanup(); vi.useRealTimers() })

function workspace(confirmationMs?: number, voiceCallable = true, callModel?: () => Promise<string>, local = false) {
  const execute = vi.fn(() => ({ status: "changed" as const }))
  let api!: ReturnType<typeof useInteractionApi>
  let assistant!: ReturnType<typeof useInteractionAssistant>
  let conversation!: ReturnType<typeof useAssistantConversation>
  function Tasks() {
    api = useInteractionApi()
    assistant = useInteractionAssistant({
      localFastPath: { mode: local ? "all" : "off" },
      modelActionPolicy: { mode: "allowlist", actionIds: ["task.complete"], allowDomainActions: true },
    })
    conversation = useAssistantConversation({ assistant, callModel })
    useInteractionActions({
      namespace: "task", execute,
      actions: {
        "task.complete": {
          attachTo: { entityType: "task" }, executeScope: "object", modelCallable: true, voiceCallable, risk: "low",
          confirmation: confirmationMs === undefined ? undefined : { required: true, expiresInMs: confirmationMs },
          paramsFrom: ({ target }) => ({ taskId: target.entity?.id }),
        },
      },
    })
    return (
      <MultimodalGroup id="tasks" role="list" indexBy="visible_order">
        <MultimodalGroup id="a" role="list_item" label="例会" entity={{ type: "task", id: "1" }}>
          <span>甲</span>
        </MultimodalGroup>
        <MultimodalGroup id="b" role="list_item" label="例会" entity={{ type: "task", id: "2" }}>
          <span>乙</span>
        </MultimodalGroup>
      </MultimodalGroup>
    )
  }
  const page = (id: string) => (
    <MultimodalProvider>
      <MultimodalPage id={id} title={id}><Tasks /></MultimodalPage>
    </MultimodalProvider>
  )
  const view = render(page("home"))
  return {
    get api() { return api }, get assistant() { return assistant }, get conversation() { return conversation },
    execute, navigate: (id: string) => view.rerender(page(id)),
  }
}

describe("cross-modal continuity", () => {
  it("invalidates an ordinal after rows reorder on the same page", async () => {
    const w = workspace()
    const revision = w.api.getSnapshot().voiceRevision
    const first = screen.getByText("甲").parentElement!
    const second = screen.getByText("乙").parentElement!
    await act(async () => { first.before(second) })
    expect(w.api.getSnapshot().voiceRevision).not.toBe(revision)
    await act(async () => {
      await w.api.submitVoice({ kind: "final", text: "完成第二个", receivedAt: Date.now(),
        voiceRevision: revision, confidence: 1 })
    })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("rejects unanchored finals after navigation and accepts a new anchored utterance only once", async () => {
    const w = workspace()
    const before = w.api.getSnapshot().voiceRevision
    w.navigate("other")
    const input = { kind: "final" as const, text: "完成第二个", receivedAt: Date.now(), confidence: 1 }
    await act(async () => {
      await w.api.submitVoice({ ...input, sessionId: "old" })
      await w.api.submitVoice({ ...input, sessionId: "earlier", voiceRevision: before })
      expect(w.execute).not.toHaveBeenCalled()
      const fresh = { ...input, sessionId: "fresh", voiceRevision: w.api.getSnapshot().voiceRevision }
      await w.api.submitVoice(fresh)
      await w.api.submitVoice(fresh)
    })
    expect(w.execute).toHaveBeenCalledTimes(1)
  })

  it("drops aborted callbacks after restart and accepts a normal stop's last transcript", async () => {
    let receive!: (input: VoiceInput) => void
    let voice!: ReturnType<typeof useVoiceAdapter>
    const onInput = vi.fn()
    const adapter = { start() {}, stop() {}, subscribe(fn: typeof receive) { receive = fn; return () => {} } }
    function Test() { voice = useVoiceAdapter(adapter, { onInput, submitFinal: false }); return null }
    render(<MultimodalProvider><Test /></MultimodalProvider>)
    const controller = new AbortController()
    await voice.start({ signal: controller.signal })
    const old = receive
    controller.abort()
    await voice.start()
    await voice.stop()
    const input = { kind: "final" as const, text: "完成第二个", receivedAt: Date.now() }
    await act(async () => {
      old(input)
      receive({...input, kind:"partial"})
      receive(input)
      receive({...input, text:"迟到的第二条"})
    })
    expect(onInput).toHaveBeenCalledTimes(1)
    expect(onInput).toHaveBeenCalledWith(expect.objectContaining({text:input.text}))
  })

  it("stops a signal-ignorant microphone on explicit cancel and ignores its delayed final", async () => {
    let voice!: ReturnType<typeof useVoiceAdapter>
    let receive!: (input: VoiceInput) => void
    const onInput = vi.fn()
    const adapter = { start() {}, stop:vi.fn(), subscribe(fn: typeof receive) { receive = fn; return () => {} } }
    function Test() { voice = useVoiceAdapter(adapter, { onInput, submitFinal: false }); return null }
    const view = render(<MultimodalProvider><Test /></MultimodalProvider>)
    await voice.start()
    voice.cancel()
    voice.cancel()
    receive({kind:"final",text:"完成第二条",receivedAt:Date.now()})
    view.unmount()
    expect(onInput).not.toHaveBeenCalled()
    expect(adapter.stop).toHaveBeenCalledTimes(1)
  })

  it("exposes actual model provenance to action parameter mapping before freezing", async () => {
    let api!: ReturnType<typeof useInteractionApi>
    const execute = vi.fn(() => ({ status: "changed" as const }))
    function Page() {
      api = useInteractionApi()
      useInteractionActions({
        namespace: "task", execute,
        actions: { record: {
          attachTo: { id: "row" }, executeScope: "object", modelCallable: true,
          paramsFrom: ({ candidate }) => ({
            model: candidate?.provenance?.source.modelGenerated,
            resolver: candidate?.provenance?.source.resolverIds[0],
          }),
        } },
      })
      return <MultimodalGroup id="row" role="list_item">甲</MultimodalGroup>
    }
    render(<MultimodalProvider resolverMode="llm-first" resolvers={[{
      id: "custom", kind: "model",
      resolve: () => ({ status: "resolved", targetId: "row", actionId: "record", confidence: 1, utterance: "记录" }),
    }]}><Page /></MultimodalProvider>)
    await act(async () => { await api.submitUtterance("记录") })
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ model: true, resolver: "custom" }), expect.anything())
  })

  it("blocks duplicate conversation submissions in the same tick", async () => {
    const callModel = vi.fn(async () => JSON.stringify({ type: "interaction_action", resolution: {
      status: "resolved", actionId: "task.complete", targetId: "a", confidence: 0.98,
    } }))
    const w = workspace(undefined, true, callModel)
    await act(async () => {
      await Promise.all([w.conversation.submitMessage("完成第一项"), w.conversation.submitMessage("完成第一项")])
    })
    expect(callModel).toHaveBeenCalledTimes(1)
    expect(w.execute).toHaveBeenCalledTimes(1)
  })

  it("discards a reply after the chat surface unmounts even when the underlying page stays mounted", async () => {
    let deliver!: (reply: string) => void
    const response = new Promise<string>(resolve => { deliver = resolve })
    let conversation!: ReturnType<typeof useAssistantConversation>
    const execute = vi.fn(() => ({ status: "changed" as const }))
    function Chat() {
      conversation = useAssistantConversation({
        callModel: () => response,
        assistantOptions: {
          localFastPath: { mode: "off" }, modelActionPolicy: { mode: "all", allowDomainActions: true },
        },
      })
      return null
    }
    function Page({ chat }: { chat: boolean }) {
      useInteractionActions({
        namespace: "task", execute,
        actions: { complete: { attachTo: { id: "row" }, executeScope: "object", modelCallable: true } },
      })
      return <><MultimodalGroup id="row" role="list_item">甲</MultimodalGroup>{chat && <Chat />}</>
    }
    const renderPage = (chat: boolean) => <MultimodalProvider><Page chat={chat} /></MultimodalProvider>
    const view = render(renderPage(true))
    let work!: Promise<void>
    await act(async () => { work = conversation.submitMessage("完成甲") })
    view.rerender(renderPage(false))
    await act(async () => {
      deliver(JSON.stringify({ resolution: { targetId: "row", actionId: "complete", confidence: 0.99 } }))
      await work
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it("lets a user confirm a pending local assistant command without making a model call", async () => {
    const callModel = vi.fn(async () => "不应调用模型")
    const w = workspace(30_000, true, callModel, true)
    await act(async () => { await w.conversation.submitMessage("完成第二项") })
    expect(w.execute).not.toHaveBeenCalled()
    expect(w.conversation.pendingModelAction?.command.targetId).toBe("b")
    await act(async () => { await w.conversation.submitMessage("确认") })
    expect(w.execute).toHaveBeenCalledTimes(1)
    expect(callModel).not.toHaveBeenCalled()
  })

  it("invalidates captured command anchors for direct label changes and ignored controls", async () => {
    let api!: ReturnType<typeof useInteractionApi>
    function Button() {
      api = useInteractionApi()
      return <button>保存</button>
    }
    render(<MultimodalProvider><Button /></MultimodalProvider>)
    const button = screen.getByRole("button")
    await act(async () => {
      const before = api.getSnapshot()
      button.firstChild!.nodeValue = "删除"
      const renamed = api.getSnapshot()
      expect(renamed.visibleObjects[0].label).toBe("删除")
      expect(renamed.stateVersion).toBeGreaterThan(before.stateVersion)
      button.setAttribute("aria-label", "清空")
      expect(api.getSnapshot().stateVersion).toBeGreaterThan(renamed.stateVersion)
      button.setAttribute("data-mm-ignore", "true")
      expect(api.getSnapshot().visibleObjects).toHaveLength(0)
    })
  })

  it("redacts common secrets in messages sent to the chat provider", () => {
    const w = workspace()
    const messages = w.assistant.createChatMessages([
      { role: "user", content: "我的验证码 815711" },
      { role: "assistant", content: "token=abc123" },
      { role: "user", content: "请完成这项" },
    ])
    expect(messages.slice(1).map(message => message.content)).toEqual(["[redacted]", "[redacted]", "请完成这项"])
  })

  it("indexes visible rows only and reads actual ARIA selection without confusing input focus", async () => {
    let api!: ReturnType<typeof useInteractionApi>
    function List() {
      api = useInteractionApi()
      return (
        <MultimodalGroup id="list" role="list" indexBy="visible_order">
          <MultimodalGroup role="list_item" id="hidden" hidden><span>隐藏项</span></MultimodalGroup>
          <MultimodalGroup role="list_item" id="first" aria-selected="true"><span>可见项</span></MultimodalGroup>
          <input aria-label="搜索" />
        </MultimodalGroup>
      )
    }
    render(<MultimodalProvider><List /></MultimodalProvider>)
    fireEvent.focusIn(screen.getByLabelText("搜索"))
    const snapshot = api.getSnapshot()
    expect(snapshot.visibleObjects.find(item => item.id === "first")?.state?.index).toBe(1)
    expect(snapshot.unifiedFocus.selectedObjectIds).toEqual(["first"])
    expect(snapshot.unifiedFocus.inputFocus?.objectId).not.toBe("first")
    await act(async () => {
      screen.getByText("可见项").parentElement!.setAttribute("aria-selected", "false")
    })
    expect(api.getSnapshot().unifiedFocus.selectedObjectIds).toEqual([])
  })

  it("keeps the original selection time through a delayed speech callback and snapshot refresh", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(10000)
    const w = workspace()
    const row = screen.getByText("乙").parentElement!
    await act(async () => { row.setAttribute("aria-selected", "true") })
    expect(w.api.getSnapshot().unifiedFocus.selectedAt).toBe(10000)
    vi.setSystemTime(14000)
    await act(async () => {
      await w.api.submitVoice({
        kind: "final", text: "完成这个任务", confidence: 0.96, startedAt: 10100, endedAt: 11000, receivedAt: 14000,
      })
    })
    expect(w.api.getSnapshot().unifiedFocus.selectedAt).toBe(10000)
    expect(w.execute).toHaveBeenCalledWith(expect.objectContaining({ taskId: "2" }), expect.anything())
  })

  it("keeps a fresh voice command with unreliable recognition from executing on a recent click", async () => {
    const w = workspace()
    fireEvent.click(screen.getByText("乙"))
    await act(async () => {
      await w.api.submitVoice({ kind: "final", text: "完成这个", confidence: 0.02, receivedAt: Date.now() })
    })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("does not reuse a cancelled partial turn on a late final", async () => {
    const w = workspace()
    await act(async () => {
      const input = { text: "完成第二个", sessionId: "s", receivedAt: Date.now() }
      const partial = await w.api.resolveVoice({ ...input, kind: "partial" })
      w.api.cancelTurn(partial.id)
      await w.api.submitVoice({ ...input, kind: "final" })
      expect(w.api.getTurn(partial.id)?.status).toBe("cancelled")
    })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("blocks a final transcript when its matching partial came from a different screen", async () => {
    const w = workspace()
    const input = { text: "完成第二个", sessionId: "s", receivedAt: Date.now() }
    await act(async () => { await w.api.resolveVoice({ ...input, kind: "partial" }) })
    w.navigate("elsewhere")
    await act(async () => { await w.api.submitVoice({ ...input, kind: "final" }) })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it.each(["不要选第一个", "删除第二个", "明天10点", "例会"])("does not silently reuse the pending action for %s", async reply => {
    const w = workspace()
    await act(async () => {
      expect((await w.api.submitUtterance("完成例会")).resolution.status).toBe("needs_clarification")
      await w.api.submitUtterance(reply)
    })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("does not bypass voiceCallable when voice answers a text clarification", async () => {
    const w = workspace(undefined, false)
    await act(async () => {
      await w.api.submitUtterance("完成例会")
      await w.api.submitVoice({ kind: "final", text: "第二个", confidence: 0.98, receivedAt: Date.now() })
    })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("does not promote a low-confidence ASR clarification to a definite answer", async () => {
    const w = workspace()
    await act(async () => {
      await w.api.submitUtterance("完成例会")
      await w.api.submitVoice({ kind: "final", text: "第二个", confidence: 0.01, receivedAt: Date.now() })
    })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("does not confirm an ordinal when a close ASR alternative says not to select it", async () => {
    const w = workspace()
    await act(async () => {
      await w.api.submitUtterance("完成例会")
      await w.api.submitVoice({
        kind: "final", text: "第二个", confidence: 0.93, receivedAt: Date.now(),
        nBest: [{ text: "不要选第二个", confidence: 0.91 }],
      })
    })
    expect(w.execute).not.toHaveBeenCalled()
    expect(w.api.getActiveTurn()?.status).toBe("needs_clarification")
  })

  it("expires the pending command from when confirmation was requested", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(10000)
    const w = workspace(100)
    await act(async () => {
      const pending = await w.api.submitUtterance("完成第一个")
      expect(pending.pendingCommand).toBeDefined()
      vi.setSystemTime(10101)
      const id = pending.pendingCommand!.turnId
      expect(await w.api.confirmTurn(id)).toMatchObject({ ok: false, error: { code: "confirmation_expired" } })
      expect(w.api.getTurn(id)?.status).toBe("expired")
    })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("rejects an action-id-only confirmation for a newly resolved target", async () => {
    const w = workspace(30000)
    await act(async () => {
      const result = await w.api.submitUtterance("完成第二个", { confirmedActionId: "task.complete" })
      expect(result.validation).toMatchObject({ code: "confirmation_required" })
    })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("does not infer the first task from a model action with no target", async () => {
    const w = workspace()
    await act(async () => {
      await w.assistant.trySubmitModelReply(JSON.stringify({
        type: "interaction_action", resolution: { actionId: "task.complete", confidence: 0.99 },
      }), "完成任务")
    })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("does not carry pointing across page changes or a return to the same page", async () => {
    const w = workspace()
    fireEvent.click(screen.getByText("乙"))
    const before = w.api.getSnapshot()
    expect(before.unifiedFocus.semanticFocus?.objectId).toBe("b")
    w.navigate("other")
    w.navigate("home")
    expect(w.api.getSnapshot().contextEpoch).toBeGreaterThan(before.contextEpoch)
    await act(async () => { await w.api.submitUtterance("完成这个") })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("does not consume a delayed model reply on a different page with reused IDs", async () => {
    let deliver!: (reply: string) => void
    const response = new Promise<string>(resolve => { deliver = resolve })
    const w = workspace(undefined, true, () => response)
    let work!: Promise<void>
    await act(async () => { work = w.conversation.submitMessage("完成例会") })
    w.navigate("other")
    await act(async () => {
      deliver(JSON.stringify({ type: "interaction_action", resolution: {
        status: "resolved", actionId: "task.complete", targetId: "a", confidence: 0.98,
      } }))
      await work
    })
    expect(w.execute).not.toHaveBeenCalled()
  })
  it("sees unflushed DOM changes before anchoring a request", async () => {
    const w = workspace()
    const row = screen.getByText("乙").parentElement!
    row.setAttribute("aria-selected", "true")
    expect(w.api.getSnapshot().unifiedFocus.selectedObjectIds).toEqual(["b"])
    await act(async () => {
      const result = await w.api.submitUtterance("完成这个")
      expect(result.executed).toBe(true)
    })
    expect(w.execute).toHaveBeenCalledTimes(1)
  })

  it("never resubmits the same completed resolution", async () => {
    const w = workspace()
    fireEvent.click(screen.getByText("乙"))
    await act(async () => {
      const { resolution } = await w.api.resolveText("完成这个")
      expect((await w.api.dispatchResolution(resolution)).executed).toBe(true)
      expect((await w.api.dispatchResolution(resolution)).executed).toBe(false)
    })
    expect(w.execute).toHaveBeenCalledTimes(1)
  })

  it("cannot swap the target of an already resolved turn", async () => {
    const w = workspace()
    await act(async () => {
      const { resolution } = await w.api.resolveText("完成第二个")
      const other = await w.api.dispatchResolution({ ...resolution, targetId: "a" })
      expect(other.executed).toBe(false)
    })
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("does not let a model resolver dispatch through a local-only assistant policy", async () => {
    let assistant!: ReturnType<typeof useInteractionAssistant>
    const execute = vi.fn(() => ({ status: "changed" as const }))
    function Test() {
      assistant = useInteractionAssistant({ localFastPath: { mode: "all" }, modelActionPolicy: { mode: "off" } })
      useInteractionActions({
        namespace: "task", execute,
        actions: { write: { attachTo: { id: "item" }, executeScope: "object", modelCallable: true } },
      })
      return <MultimodalGroup id="item" role="list_item">条目</MultimodalGroup>
    }
    render(<MultimodalProvider resolverMode="llm-first" resolvers={[{
      id: "third-party", kind: "model",
      resolve: () => ({ status: "resolved", targetId: "item", actionId: "write", confidence: 1, utterance: "记录" }),
    }]}><Test /></MultimodalProvider>)
    await act(async () => { await assistant.trySubmitLocal("记录") })
    expect(execute).not.toHaveBeenCalled()
  })

  it("uses the latest authorization callback after a parent permission change", async () => {
    const execute = vi.fn(() => ({ status: "changed" as const }))
    let api!: ReturnType<typeof useInteractionApi>
    function Test({ allowed }: { allowed: boolean }) {
      api = useInteractionApi()
      useInteractionActions({
        namespace: "task", execute, actions: {
          "task.complete": { attachTo: { id: "row" }, executeScope: "object", authorize: () => allowed },
        },
      })
      return <MultimodalGroup id="row" role="list_item" label="发布">发布</MultimodalGroup>
    }
    const ui = (allowed: boolean) => <MultimodalProvider><Test allowed={allowed} /></MultimodalProvider>
    const view = render(ui(true))
    view.rerender(ui(false))
    await act(async () => {
      const result = await api.submitUtterance("完成发布")
      expect(result.validation).toMatchObject({ code: "authorization_denied" })
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it("passes schema-normalized payloads into useActionExecutor", async () => {
    let api!: ReturnType<typeof useInteractionApi>
    const execute = vi.fn(() => ({ status: "changed" as const }))
    function Test() {
      api = useInteractionApi()
      useActionExecutor({
        id: "task.complete", title: "完成", attachTo: { id: "row" }, executeScope: "object",
        paramsFrom: () => ({ taskId: " 1 " }),
        paramsSchema: { safeParse: () => ({ success: true, data: { taskId: "1" } }) },
      }, execute)
      return <MultimodalGroup id="row" role="list_item" label="发布">发布</MultimodalGroup>
    }
    render(<MultimodalProvider><Test /></MultimodalProvider>)
    await act(async () => { await api.submitUtterance("完成发布") })
    expect(execute).toHaveBeenCalledWith({ taskId: "1" }, expect.anything())
  })

  it("ignores delayed callbacks from a replaced voice adapter", async () => {
    let oldListener!: (input: VoiceInput) => void
    const old = { start() {}, stop() {}, subscribe(fn: typeof oldListener) { oldListener = fn; return () => {} } }
    const receive = vi.fn()
    function Test({ current }: { current: boolean }) {
      useVoiceAdapter(current ? old : undefined, { onInput: receive })
      return null
    }
    const ui = (current: boolean) => (
      <React.StrictMode><MultimodalProvider><Test current={current} /></MultimodalProvider></React.StrictMode>
    )
    const view = render(ui(true))
    view.rerender(ui(false))
    await act(async () => { oldListener({ text: "完成第二项", kind: "final", receivedAt: Date.now() }) })
    expect(receive).not.toHaveBeenCalled()
  })

  it("releases manually started voice sessions on unmount without stopping an unused adapter", async () => {
    let voice!: ReturnType<typeof useVoiceAdapter>
    let signal: AbortSignal | undefined
    const adapter = {
      start: vi.fn((options?: { signal?: AbortSignal }) => { signal = options?.signal }),
      stop: vi.fn(),
      subscribe: () => () => {},
    }
    function Bridge() { voice = useVoiceAdapter(adapter); return null }
    const ui = <MultimodalProvider><Bridge /></MultimodalProvider>
    render(ui).unmount()
    expect(adapter.stop).not.toHaveBeenCalled()
    const view = render(ui)
    await act(async () => { await voice.start() })
    view.unmount()
    expect(signal?.aborted).toBe(true)
    expect(adapter.stop).toHaveBeenCalledTimes(1)
    await voice.start()
    expect(adapter.start).toHaveBeenCalledTimes(1)
  })

  it("preserves external abort and normal stop semantics in the voice hook", async () => {
    let voice!: ReturnType<typeof useVoiceAdapter>
    let signal: AbortSignal | undefined
    const adapter = {
      start: (options?: { signal?: AbortSignal }) => { signal = options?.signal },
      stop: vi.fn(),
      subscribe: () => () => {},
    }
    function Bridge() { voice = useVoiceAdapter(adapter); return null }
    const view = render(<MultimodalProvider><Bridge /></MultimodalProvider>)
    const external = new AbortController()
    await voice.start({ signal: external.signal })
    external.abort()
    expect(signal?.aborted).toBe(true)
    await voice.start()
    await voice.stop()
    expect(signal?.aborted).toBe(false)
    view.unmount()
    expect(signal?.aborted).toBe(true)
    expect(adapter.stop).toHaveBeenCalledTimes(1)
  })

  it("does not silently default an invalid select index to the first option or choose a duplicate", () => {
    const select = document.createElement("select")
    select.innerHTML = '<option>重复</option><option disabled>禁用</option><option>重复</option><option>原值</option>'
    select.selectedIndex = 3
    for (const index of [undefined, NaN, 1.6, 2, "not-a-number"]) {
      expect(executeDomPrimitiveAction(select, "selectByIndex", { index }).status).toBe("rejected")
    }
    expect(executeDomPrimitiveAction(select, "selectByLabel", { label: "重复" }).status).toBe("rejected")
    expect(select.selectedIndex).toBe(3)
  })
  it("invalidates prior pointing when a virtualized row is reused", async () => {
    let api!: ReturnType<typeof useInteractionApi>
    const execute = vi.fn(() => ({ status: "changed" as const }))
    function Row({ entityId }: { entityId: string }) {
      api = useInteractionApi()
      useInteractionActions({
        namespace: "task", execute,
        actions: { "task.complete": { executeScope: "object", attachTo: { entityType: "task" } } },
      })
      return <MultimodalGroup role="list_item" id="row" entity={{ type: "task", id: entityId }}>{entityId}</MultimodalGroup>
    }
    const page = (id: string) => <MultimodalProvider><Row entityId={id} /></MultimodalProvider>
    const view = render(page("A"))
    fireEvent.click(screen.getByText("A"))
    expect(api.getSnapshot().unifiedFocus.semanticFocus?.objectId).toBe("row")
    view.rerender(page("B"))
    await act(async () => { await api.submitUtterance("完成这个任务") })
    expect(execute).not.toHaveBeenCalled()
  })

  it("does not accept a model rewriting a negative instruction as an affirmative one", async () => {
    const w = workspace()
    await act(async () => {
      await w.assistant.trySubmitModelReply(JSON.stringify({ resolution: {
        utterance: "完成第一个", actionId: "task.complete", targetId: "a", confidence: 1,
      } }), "不要完成第一个")
    })
    expect(w.execute).not.toHaveBeenCalled()
  })
})

it("EX-01 discovers a plain button without an SDK registration", () => {
  let api!: ReturnType<typeof useInteractionApi>
  function OrdinaryPage() {
    api = useInteractionApi()
    return <button type="button">查看详情</button>
  }
  render(<MultimodalProvider><OrdinaryPage /></MultimodalProvider>)
  const items = api.getSnapshot().visibleObjects.filter(item => item.label === "查看详情")
  expect(items).toHaveLength(1)
  expect(items[0].role).toBe("button")
})
