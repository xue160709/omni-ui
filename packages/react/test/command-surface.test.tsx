import * as React from "react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  CommandInput, MultimodalGroup, MultimodalProvider, useInteractionActions, useInteractionApi,
} from "../src"
import { OmniDevTools } from "../src/devtools"

afterEach(cleanup)

function setup(onSubmit?: (text: string) => void | Promise<void>) {
  const execute = vi.fn(() => ({ status: "changed" as const }))
  const resolve = vi.fn(async () => ({
    status: "resolved" as const, targetId: "customer", actionId: "account.archive",
    confidence: 0.94, utterance: "Archive Acme",
  }))
  let api!: ReturnType<typeof useInteractionApi>
  function Workspace() {
    api = useInteractionApi()
    useInteractionActions({
      namespace: "account",
      actions: { "account.archive": {
        attachTo: { entityType: "account" }, executeScope: "object", modelCallable: true,
        confirmation: { required: true }, stalePolicy: { mode: "strict" }, execute,
      } },
    })
    return (
      <>
        <CommandInput aria-label="Command" onSubmit={onSubmit} />
        <MultimodalGroup id="customer" role="row" entity={{ type: "account", id: "1" }}>Acme</MultimodalGroup>
        <OmniDevTools />
      </>
    )
  }
  render(
    <React.StrictMode>
      <MultimodalProvider resolverMode="llm-first" resolvers={[{ id: "mock", kind: "model", resolve }]}>
        <Workspace />
      </MultimodalProvider>
    </React.StrictMode>
  )
  return { get api() { return api }, execute, resolve, input: screen.getByRole("textbox", { name: "Command" }) as HTMLInputElement }
}

describe("command and diagnostic surfaces", () => {
  it("does not let live DevTools invalidate a strict pending action during resolution", async () => {
    const w = setup()
    await act(async () => { await w.api.submitUtterance("Archive Acme") })
    expect(w.api.getActiveTurn()?.status).toBe("awaiting_confirmation")
    expect(w.execute).not.toHaveBeenCalled()
    await act(async () => { await w.api.confirmTurn(w.api.getActiveTurn()!.id) })
    expect(w.execute).toHaveBeenCalledTimes(1)
  })

  it("keeps the command field outside the application snapshot and permits confirmation after it clears", async () => {
    const w = setup()
    expect(w.api.getSnapshot().visibleObjects.some(object => object.label === "Command")).toBe(false)
    fireEvent.change(w.input, { target: { value: "Archive Acme" } })
    await act(async () => { fireEvent.keyDown(w.input, { key: "Enter" }) })
    expect(w.input.value).toBe("")
    expect(w.api.getActiveTurn()?.status).toBe("awaiting_confirmation")
    await act(async () => { await w.api.confirmTurn(w.api.getActiveTurn()!.id) })
    expect(w.execute).toHaveBeenCalledTimes(1)
  })

  it.each(["text", "voice"])("retires a pending command when a newer %s input withdraws it", async modality => {
    const w = setup()
    await act(async () => { await w.api.submitUtterance("Archive Acme") })
    const turnId = w.api.getActiveTurn()!.id
    const text = "Do not archive Acme"
    await act(async () => {
      if (modality === "text") await w.api.submitUtterance(text)
      else {
        const partial = { kind: "partial" as const, text, sessionId: "voice", receivedAt: Date.now() }
        await w.api.resolveVoice(partial)
        expect(w.api.getActiveTurn()?.id).toBe(turnId)
        await w.api.submitVoice({ ...partial, kind: "final", receivedAt: Date.now() })
      }
    })
    await act(async () => {
      expect(await w.api.confirmTurn(turnId)).toMatchObject({ ok: false, error: { code: "turn_inactive" } })
    })
    expect(w.api.getTurn(turnId)?.status).toBe("superseded")
    expect(w.execute).not.toHaveBeenCalled()
  })

  it("honors a synchronous submit handler without falling through to model dispatch", async () => {
    const onSubmit = vi.fn()
    const w = setup(onSubmit)
    fireEvent.change(w.input, { target: { value: "Archive Acme" } })
    await act(async () => { fireEvent.keyDown(w.input, { key: "Enter" }) })
    expect(onSubmit).toHaveBeenCalledWith("Archive Acme")
    expect(w.resolve).not.toHaveBeenCalled()
  })

  it("waits for IME composition to finish and ignores key repeats", async () => {
    const onSubmit = vi.fn(async () => {})
    const w = setup(onSubmit)
    fireEvent.change(w.input, { target: { value: "完成" } })
    await act(async () => {
      fireEvent.keyDown(w.input, { key: "Enter", isComposing: true })
      fireEvent.keyDown(w.input, { key: "Enter", keyCode: 229 })
      fireEvent.keyDown(w.input, { key: "Enter", repeat: true })
    })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(w.input.value).toBe("完成")
    await act(async () => { fireEvent.keyDown(w.input, { key: "Enter" }) })
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it("does not clear a newer draft when an earlier submission returns", async () => {
    let finish!: () => void
    const onSubmit = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    const w = setup(onSubmit)
    fireEvent.change(w.input, { target: { value: "Archive Acme" } })
    fireEvent.keyDown(w.input, { key: "Enter" })
    fireEvent.keyDown(w.input, { key: "Enter" })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    fireEvent.change(w.input, { target: { value: "New draft" } })
    await act(async () => { finish() })
    expect(w.input.value).toBe("New draft")
  })
})
