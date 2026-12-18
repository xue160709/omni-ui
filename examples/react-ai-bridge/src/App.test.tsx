import * as React from "react"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { App } from "./App"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function open(model = "") {
  render(
    <React.StrictMode>
      <App model={model} />
    </React.StrictMode>
  )
  const row = (name: string) => screen.getByRole("button", { name: new RegExp(name) })
  const run = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
  const send = (text: string) => {
    fireEvent.change(screen.getByRole("textbox", { name: "给待办助手的指令" }), { target: { value: text } })
    run("发送")
  }
  return { row, run, send }
}

it("changes only the selected item and asks before archiving it", async () => {
  const { row, run } = open()
  fireEvent.click(row("写周报"))
  run("改到周五")
  await within(row("写周报")).findByText("周五")
  expect(row("买牛奶").textContent).toContain("今天")
  run("改到周五")
  await screen.findByText("未变化")
  expect(row("买牛奶").textContent).toContain("今天")
  fireEvent.click(row("写周报"))
  run("归档这项")
  fireEvent.click(await screen.findByRole("button", { name: "取消" }))
  expect(row("写周报").textContent).toContain("周五")
  expect(row("写周报").textContent).not.toContain("已归档")
  fireEvent.click(row("写周报"))
  run("归档这项")
  fireEvent.click(await screen.findByRole("button", { name: "确认归档" }))
  await within(row("写周报")).findByText("已归档")
  expect(row("买牛奶").textContent).not.toContain("已归档")
})

it("ignores a superseded reply and lets the user correct the date", async () => {
  const { row, run } = open()
  fireEvent.click(row("买牛奶"))
  run("改到周五")
  run("改到周六")
  await within(row("买牛奶")).findByText("周六")
  expect(row("写周报").textContent).toContain("今天")
})

it("asks again when a different item is selected during inference", async () => {
  const { row, run } = open()
  fireEvent.click(row("写周报"))
  run("改到周五")
  fireEvent.click(row("买牛奶"))
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("重新选择"))
  expect(row("写周报").textContent).toContain("今天")
  expect(row("买牛奶").textContent).toContain("今天")
})

it("passes the current turn to the host and displays the returned proposal unchanged", async () => {
  const proposal = { action: "todo.move", target: "todo.milk", params: { due: "周六" } }
  const request = vi.fn().mockResolvedValue(Response.json({ proposal, elapsedMs: 1250 }))
  vi.stubGlobal("fetch", request)
  const { row, send } = open("Test MLX")
  send("买牛奶挪到星期六")
  await within(row("买牛奶")).findByText("周六")
  expect(request).toHaveBeenCalledOnce()
  const [path, options] = request.mock.calls[0]
  expect(path).toBe("/api/todo/propose")
  expect(JSON.parse(options.body)).toMatchObject({ utterance: "买牛奶挪到星期六" })
  expect(options.body).not.toContain('"entity"')
  expect(screen.getByText("模型耗时 1.25 秒")).toBeTruthy()
  const details = JSON.parse(document.querySelector("pre")!.textContent!)
  expect(details.proposal).toEqual(proposal)
  expect(details.receipt.status).toBe("committed")
})

it("never falls back to a simulated write on a failed model call", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 502 })))
  const { row, run } = open("Test MLX")
  fireEvent.click(row("写周报"))
  run("改到周五")
  await screen.findByText("请求失败")
  expect(row("写周报").textContent).toContain("今天")
})

it("aborts a stopped request and ignores a response that arrives after it", async () => {
  let finish!: (value: Response) => void
  const request = vi.fn().mockReturnValue(
    new Promise<Response>((resolve) => {
      finish = resolve
    })
  )
  vi.stubGlobal("fetch", request)
  const { row, run, send } = open("Test MLX")
  send("把写周报改到周五")
  run("停止")
  expect(request.mock.calls[0][1].signal.aborted).toBe(true)
  finish(
    Response.json({
      proposal: { action: "todo.move", target: "todo.report", params: { due: "周五" } },
      elapsedMs: 5,
    })
  )
  await screen.findByText("已停止")
  expect(row("写周报").textContent).toContain("今天")
})

it("does not offer a confirmation for a model clarification", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ proposal: { ask: "target" }, elapsedMs: 25 })))
  const { run } = open("Test MLX")
  run("归档这项")
  await screen.findByText("未执行")
  expect(screen.queryByRole("button", { name: "确认归档" })).toBeNull()
})
