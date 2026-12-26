import * as React from "react"
import { createSnapshotAnchor } from "@xue160709/omni-ui-core"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MultimodalGroup, MultimodalProvider, useAssistantConversation, useInteractionActions, useInteractionApi, useInteractionAssistant } from "../src"
import { useAiBridge } from "../src/ai-bridge"

afterEach(cleanup)

describe("host application boundaries", () => {
  it("binds a chat reply to its disclosed candidate set, including direct IDs and semantic proposals", async () => {
    let chat!: ReturnType<typeof useAssistantConversation>
    const execute = vi.fn(() => ({status:"changed" as const}))
    const prompts: string[] = []
    function Page() {
      useInteractionActions({namespace:"note", actions:{ "note.read": {
        attachTo:{entityType:"note"}, executeScope:"object", risk:"low", modelCallable:true, execute,
      } }})
      chat = useAssistantConversation({
        assistantOptions:{localFastPath:{mode:"off"}, modelActionPolicy:{mode:"all",allowDomainActions:true}},
        async callModel(messages) {
          prompts.push(messages[0].content)
          return JSON.stringify(prompts.length === 2
            ? {type:"interaction_hypotheses",hypotheses:[{actionHint:"note.read",intent:"note.read",
                targetReference:{kind:"explicit_id",objectId:"item8"},confidence:1}]}
            : {type:"interaction_action",resolution:{status:"resolved",targetId:"item8",actionId:"note.read",confidence:1}})
        },
      })
      return <>{Array.from({length:8},(_,i) => (
        <MultimodalGroup id={"item"+(i+1)} key={i} label={"记录"+(i+1)} role="row" entity={{type:"note",id:String(i)}}>
          <span>{"记录"+(i+1)}</span>
        </MultimodalGroup>
      ))}</>
    }
    render(<MultimodalProvider><Page /></MultimodalProvider>)
    for (const text of ["读取记录","请读取记录"]) {
      await act(async () => { await chat.submitMessage(text) })
      expect(prompts.at(-1)).not.toContain("item8")
      expect(execute).not.toHaveBeenCalled()
    }
    await act(async () => { await chat.submitMessage("读取记录8") })
    expect(prompts.at(-1)).toContain("item8")
    expect(execute).toHaveBeenCalledOnce()
  })
  it("retains default confirmation rules with a partial model policy", async () => {
    let assistant!: ReturnType<typeof useInteractionAssistant>
    const execute = vi.fn(() => ({ status: "changed" as const }))
    function Page() {
      assistant = useInteractionAssistant({ modelActionPolicy: { mode: "all" } })
      useInteractionActions({ namespace: "note", actions: { "note.delete": {
        executeScope: "object", attachTo: { entityType: "note" }, risk: "high", modelCallable: true, execute,
      } } })
      return <MultimodalGroup id="card" role="list_item" label="备忘" entity={{ type: "note", id: "1" }}>备忘</MultimodalGroup>
    }
    render(<MultimodalProvider><Page /></MultimodalProvider>)
    const request = (confidence: number) => assistant.trySubmitModelReply(JSON.stringify({
      type: "interaction_action", resolution: { status: "resolved", actionId: "note.delete", targetId: "card", confidence },
    }), "删除备忘")
    await act(async () => {
      expect((await request(0.75)).result?.validation).toMatchObject({ code: "policy_denied" })
      expect((await request(0.95)).result?.pendingCommand).toBeTruthy()
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it("never infers form messages or labels from textarea values or private options", () => {
    let api!: ReturnType<typeof useInteractionApi>
    function Probe() { api = useInteractionApi(); return null }
    render(<MultimodalProvider>
      <Probe />
      <div data-mm-sensitive="true">
        <MultimodalGroup id="private-field" role="form_field" label="备注">
          <textarea defaultValue="private-notes" />
          <select><option>private-choice</option></select>
        </MultimodalGroup>
      </div>
      <MultimodalGroup id="field" role="form_field" label="标题">
        <label>内容<textarea defaultValue="private-initial" /></label>
        <span role="alert">请输入标题</span>
      </MultimodalGroup>
    </MultimodalProvider>)
    const snapshot = api.getSnapshot()
    expect(snapshot.visibleObjects.find(item => item.id === "field")?.state?.message).toBe("请输入标题")
    expect(JSON.stringify(snapshot)).not.toMatch(/private-(notes|choice|initial)/)
  })
  it("hides disabled model actions and formats a confirmed local write with its actual receipt", async () => {
    let chat!: ReturnType<typeof useAssistantConversation>
    let assistant!: ReturnType<typeof useInteractionAssistant>
    const execute = vi.fn(() => ({ status: "changed" as const }))
    const callModel = vi.fn(async () => "unexpected")
    function Page() {
      useInteractionActions({ namespace: "note", actions: { "note.archive": {
        executeScope: "object", attachTo: { entityType: "note" }, risk: "medium", modelCallable: true, execute,
      } } })
      assistant = useInteractionAssistant()
      chat = useAssistantConversation({
        assistantOptions: {
          localFastPath: { mode: "allowlist", actionIds: ["note.archive"], requireConfirmationForRisk: ["medium"] },
          localReply: { actionReplies: {
            "note.archive": ({ result }) => result.target?.label + "/" + result.dispatch?.status,
          } },
        },
        callModel,
      })
      return <MultimodalGroup id="card" role="list_item" label="备忘" entity={{ type: "note", id: "1" }}>备忘</MultimodalGroup>
    }
    render(<MultimodalProvider resolvers={[{ id: "local", resolve: ({ utterance }) => ({
      utterance, status: "resolved", actionId: "note.archive", targetId: "card", confidence: 1,
    }) }]}><Page /></MultimodalProvider>)
    expect(assistant.createSystemPrompt()).not.toContain("note.archive")
    await act(async () => { await chat.submitMessage("归档备忘") })
    expect(callModel).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    expect(chat.pendingModelAction).toBeTruthy()
    await act(async () => { await chat.confirmPendingModelAction() })
    expect(chat.messages.at(-1)?.content).toBe("备忘/committed")
    expect(execute).toHaveBeenCalledTimes(1)
  })
  it("finishes failed text and voice turns when the host resolver throws", async () => {
    let api!: ReturnType<typeof useInteractionApi>
    const states: string[] = []
    function Probe() { api = useInteractionApi(); return null }
    render(<MultimodalProvider onTurnChange={turn => states.push(turn.status)}
      resolvers={[{ id: "remote", resolve: async () => { throw new Error("private-transport-detail") } }]}>
      <Probe />
    </MultimodalProvider>)
    await act(async () => {
      const result = await api.submitUtterance("帮我安排")
      expect(result).toMatchObject({ ok: false, executed: false })
      expect(result.error).not.toContain("private-transport-detail")
      expect(states.at(-1)).toBe("failed")
      const voice = await api.submitVoice({ text: "再来一次", kind: "final", receivedAt: Date.now() })
      expect(voice.status).toBe("failed")
      expect(states.filter(state => state === "failed")).toHaveLength(2)
    })
  })

  it.each(["mixed", "confirmation", "force"] as const)("publishes all item receipts and one final turn for a %s batch", async mode => {
    let api!: ReturnType<typeof useInteractionApi>
    const events: string[] = []
    const states: string[] = []
    const errors = vi.fn()
    const execute = vi.fn((id: string) => id === "a"
      ? { status: "rejected" as const, reason: "denied" } : { status: "changed" as const })
    function Page() {
      api = useInteractionApi()
      useInteractionActions({
        namespace: "note",
        actions: Object.fromEntries(["a", "b"].map(id => ["note." + id, {
          executeScope: "object" as const, attachTo: { entityType: "note" },
          confirmation: { required: mode === "confirmation" && id === "b" },
          execute: () => execute(id),
        }])),
      })
      return <>{["a", "b"].map(id => <MultimodalGroup key={id} id={id} role="list_item"
        entity={{ type: "note", id }}>{id}</MultimodalGroup>)}</>
    }
    render(<MultimodalProvider onTurnChange={turn => states.push(turn.status)}
      onRegistryError={errors} onInteractionEvent={e => events.push(e.type)}><Page /></MultimodalProvider>)
    const snapshot = api.getSnapshot()
    const provenance = { turnId: "shared", anchor: createSnapshotAnchor(snapshot), resolvedAt: Date.now(),
      source: { modality: "text" as const, resolverIds: ["test"], modelGenerated: false } }
    await act(async () => {
      const outcome = await api.dispatchBatchResolutions(["a", "b"].map(id => ({
        status: "resolved" as const, utterance: "全部保存", targetId: id, actionId: "note." + id, confidence: 1, provenance,
      })), { forceConfirmation: mode === "force" })
      expect(outcome.results).toHaveLength(2)
      if (mode === "mixed") {
        expect(outcome.batch.status).toBe("partial")
        expect(events).toContain("action.rejected")
        expect(events).toContain("action.committed")
        expect(api.getSnapshot().stateVersion).toBeGreaterThan(snapshot.stateVersion)
        expect(api.getTurn("shared")?.status).toBe("failed")
      } else {
        expect(execute).not.toHaveBeenCalled()
        expect(outcome.batch.status).toBe("rejected")
        expect(outcome.results.every(item => !item.executed && !item.pendingCommand)).toBe(true)
        expect(outcome.results.some(item => item.error?.includes("单独提交"))).toBe(true)
        expect(api.getTurn("shared")?.status).toBe("rejected")
      }
      expect(states.filter(s => ["failed", "committed", "rejected"].includes(s))).toHaveLength(1)
      expect(errors).not.toHaveBeenCalled()
    })
  })
  it("keeps password input out of callbacks, snapshots and the event buffer", () => {
    let api!: ReturnType<typeof useInteractionApi>
    const events: unknown[] = []
    function Probe() { api = useInteractionApi(); return null }
    render(<MultimodalProvider onInteractionEvent={event => events.push(event)}>
      <Probe />
      <input type="password" aria-label="密码" data-mm-exposure="value" />
    </MultimodalProvider>)
    fireEvent.input(screen.getByLabelText("密码"), { target: { value: "private-entered-value" } })
    const snapshot = api.getSnapshot()
    expect(events).toContainEqual(expect.objectContaining({ type: "gui.input.changed" }))
    expect(snapshot.recentEvents).toContainEqual(expect.objectContaining({ type: "gui.input.changed" }))
    expect(JSON.stringify({ events, snapshot })).not.toContain("private-entered-value")
  })

  it("honors sensitive ancestors for nested text, option labels, ARIA values and events", () => {
    let api!: ReturnType<typeof useInteractionApi>
    const events: unknown[] = []
    function Probe() { api = useInteractionApi(); return null }
    render(<MultimodalProvider onInteractionEvent={event => events.push(event)}>
      <Probe />
      <div data-mm-sensitive="true">
        <input aria-label="文本" data-mm-exposure="value" defaultValue="private-text" />
        <select><option value="private-option">private-label</option></select>
        <span role="slider" aria-valuenow={5421987} />
        <textarea defaultValue="private-area" />
      </div>
      <input aria-label="公开" data-mm-exposure="value" defaultValue="visible-text" />
    </MultimodalProvider>)
    fireEvent.input(screen.getByLabelText("文本"), { target: { value: "private-edited" } })
    const payload = JSON.stringify({ events, snapshot: api.getSnapshot() })
    expect(payload).toContain("visible-text")
    expect(payload).not.toMatch(/private-|5421987/)
  })

  it("enforces authorization added after mount and removes it when explicitly unregistered", async () => {
    let bridge!: ReturnType<typeof useAiBridge>
    const execute = vi.fn(() => ({ status: "changed" as const }))
    function Page({ deny }: { deny: boolean }) {
      useInteractionActions({
        namespace: "note",
        actions: { "note.save": {
          executeScope: "object", attachTo: { entityType: "note" }, risk: "low", modelCallable: true,
          authorize: deny ? () => false : undefined, execute,
        } },
      })
      bridge = useAiBridge()
      return <MultimodalGroup id="card" role="list_item" label="备忘" entity={{ type: "note", id: "1" }}>备忘</MultimodalGroup>
    }
    const page = (deny: boolean) => <MultimodalProvider><Page deny={deny} /></MultimodalProvider>
    const view = render(page(false))
    const save = async () => { await act(async () => {
      await bridge.begin({ text: "保存备忘" }).propose({ action: "note.save", target: "card", params: {} })
    }) }
    await save()
    expect(execute).toHaveBeenCalledTimes(1)
    view.rerender(page(true))
    await save()
    expect(execute).toHaveBeenCalledTimes(1)
    view.rerender(page(false))
    await save()
    expect(execute).toHaveBeenCalledTimes(2)
  })
})
