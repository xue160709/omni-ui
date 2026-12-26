import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { App } from "./App"

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.pushState(null, "", "/todos")
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
  window.localStorage.clear()
})

function openChat() {
  render(<App />)
  fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
}
async function send(input: string, expectedControl = "发送") {
  const previous = screen.getByRole("log").querySelectorAll("article").length
  fireEvent.change(screen.getByLabelText("消息"), { target: { value: input } })
  fireEvent.click(screen.getByRole("button", { name: "发送" }))
  await waitFor(() => {
    expect(screen.getByRole("log").querySelectorAll("article").length).toBeGreaterThanOrEqual(previous + 2)
    // The placeholder is already an article. Wait for settlement before reading storage or starting another turn.
    expect(screen.getByRole("button", { name: expectedControl })).toBeTruthy()
  })
  return screen.getByRole("log").lastElementChild?.textContent
}
const rows = () => JSON.parse(window.localStorage.getItem("todo_items")!)
describe("offline continuous interaction", () => {
  it("reverses a composer addition and interleaved field edits through reload", async () => {
    render(<App />)
    fireEvent.change(screen.getByLabelText("新事项"), { target: { value: "取快递" } })
    fireEvent.click(screen.getByRole("button", { name: "添加事项" }))
    const id = rows()[0].id
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    await send("把取快递改到周五")
    await send("撤销")
    expect(await send("撤销")).toContain("移除")
    expect(rows()).toHaveLength(3)
    cleanup()
    openChat()
    expect(await send("重做")).toContain("恢复")
    expect(rows()[0]).toMatchObject({ id, title: "取快递", due: "今天" })
    await send("重做")
    expect(rows()[0].due).toBe("周五")
  })
  it.each(["todo.delete", "todo.clearCompleted"])("restores exact rows and redoes confirmed %s", async actionId => {
    window.localStorage.setItem("siliconflow_api_key", "test-key")
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify({
      type: "interaction_action", resolution: { status: "resolved", confidence: .99, actionId,
        targetId: actionId === "todo.delete" ? "todo_2" : "page.todos", utterance: "处理待办" },
    }) } }] })))
    openChat()
    await send("完成买牛奶")
    const original = rows()
    const clear = actionId === "todo.clearCompleted"
    expect(await send(clear ? "清空已完成" : "删除写周报")).toContain("确认")
    expect(rows()).toEqual(original)
    await send("确认")
    const changed = rows()
    expect(changed).toHaveLength(clear ? 1 : 2)
    await send("撤销")
    expect(rows()).toEqual(original)
    await send("重做")
    expect(rows()).toEqual(changed)
    await send("撤销")
    await send("撤销")
    expect(rows()[0].completed).toBe(false)
  })
  it.each(["删除写周报", "删除这个"])("handles focus expiry during a slow model reply to %s", async text => {
    window.localStorage.setItem("siliconflow_api_key", "test-key")
    let now = Date.now()
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now)
    try {
      vi.stubGlobal("fetch", vi.fn(async () => {
        now += 18000
        return Response.json({ choices: [{ message: { content: JSON.stringify({
          type: "interaction_action", resolution: { status: "resolved", confidence: .99,
            actionId: "todo.delete", targetId: "todo_2" },
        }) } }] })
      }))
      openChat()
      await send("把周报改到明天")
      const reply = await send(text)
      expect(reply).toContain(text === "删除这个" ? "已变化" : "需要确认")
      expect(rows()).toHaveLength(3)
    } finally {
      clock.mockRestore()
    }
  })
  it("freezes the clear selection and refuses a broadened confirmation", async () => {
    window.localStorage.setItem("siliconflow_api_key", "test-key")
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify({
      type: "interaction_action", resolution: { status: "resolved", confidence: .99,
        actionId: "todo.clearCompleted", targetId: "page.todos", params: { ids: ["todo_1"] } },
    }) } }] })))
    openChat()
    expect(await send("清空已完成")).toContain("确认清空 1 条")
    fireEvent.click(screen.getByLabelText("完成 买牛奶"))
    expect(screen.getByRole("status").textContent).toContain("确认清空 1 条")
    await send("确认执行。")
    expect(rows()).toHaveLength(3)
    expect(rows()[0].completed).toBe(true)
  })
  it("does not remove a manually changed addition on undo", async () => {
    render(<App />)
    fireEvent.change(screen.getByLabelText("新事项"), { target: { value: "取快递" } })
    fireEvent.click(screen.getByRole("button", { name: "添加事项" }))
    fireEvent.click(screen.getByLabelText("完成 取快递"))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    expect(await send("撤销")).toContain("无法安全恢复")
    expect(rows()[0].completed).toBe(true)
  })
  it("answers a spoken schedule question with the requested names without a write", async () => {
    openChat()
    const before = rows()
    expect(await send("今天还有哪些待办没完成？只说名字。")).toContain("买牛奶、写周报")
    expect(rows()).toEqual(before)
  })
  it("revises a date, looks up a schedule, resumes, repeats, undoes twice and redoes twice", async () => {
    openChat()
    expect(await send("把周报改到明天")).toContain("已将「写周报」改到明天")
    expect(await send("不对，改成周五")).toContain("改到周五")
    expect(rows()[1].due).toBe("周五")
    expect(await send("先看看周五有什么安排")).toContain("写周报")
    expect(await send("继续刚才的")).toContain("无需再次执行")
    expect(await send("买牛奶也一样")).toContain("买牛奶")
    expect(rows()[0].due).toBe("周五")
    expect(await send("撤销最后一个")).toContain("已撤销")
    expect(rows()[0].due).toBe("今天")
    expect(await send("撤销上一步")).toContain("已撤销")
    expect(rows()[1].due).toBe("明天")
    await send("重做")
    await send("重做")
    expect(rows().slice(0, 2).map((row: {due:string}) => row.due)).toEqual(["周五", "周五"])
  })
  it("expires the original confirmation when changing targets and confirms only the replacement", async () => {
    openChat()
    expect(await send("准备把买牛奶改到明天")).toContain("请确认")
    expect(await send("不对，是第二个")).toContain("写周报")
    expect(rows()[0].due).toBe("今天")
    expect(await send("确认")).toContain("已将")
    expect(rows()[1].due).toBe("明天")
    expect(rows()[0].due).toBe("今天")
    expect(await send("确认")).toContain("没有可确认")
  })
  it("recovers a suspended draft without restoring its approval after reload", async () => {
    openChat()
    await send("准备把周报改到明天")
    await send("等一下")
    expect(screen.queryByRole("button", { name: "确认执行" })).toBeNull()
    cleanup()
    openChat()
    expect(await send("继续")).toContain("请确认")
    expect(rows()[1].due).toBe("今天")
    await send("取消")
    expect(await send("确认")).toContain("没有可确认")
    expect(rows()[1].due).toBe("今天")
  })
  it("fills missing values and refuses undo after an intervening manual change", async () => {
    openChat()
    expect(await send("把买牛奶改到")).toContain("哪天")
    await send("明天")
    expect(rows()[0].due).toBe("明天")
    expect(await send("完成第二个任务")).toContain("标记为完成")
    fireEvent.click(screen.getByRole("button", { name: "关闭 Chatbot" }))
    fireEvent.click(screen.getByLabelText("取消完成 写周报"))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    expect(await send("撤销")).toContain("无法安全恢复")
    expect(rows()[1].completed).toBe(false)
  })
  it("uses a selected entity once, preserves drafts and understands a second spoken undo", async () => {
    openChat()
    const select = screen.getByRole("combobox", { name: "这次指向的待办" })
    fireEvent.change(select, { target: { value: "todo_2" } })
    expect(await send("把这个移到明天")).toContain("写周报")
    expect(await send("不对，改成星期四")).toContain("周四")
    fireEvent.change(screen.getByLabelText("消息"), { target: { value: "保留未发送草稿" } })
    fireEvent.click(screen.getByRole("button", { name: "撤销" }))
    await waitFor(() => expect(rows()[1].due).toBe("明天"))
    expect((screen.getByLabelText("消息") as HTMLTextAreaElement).value).toBe("保留未发送草稿")
    expect(screen.queryByRole("button", { name: "暂停" })).toBeNull()
    expect(await send("算了，把前一个也恢复")).toContain("已撤销")
    expect(rows()[1].due).toBe("今天")
    expect(await send("把这个改到明天")).toContain("要修改哪项")
    expect(await send("第二个")).toContain("写周报")
    expect(rows()[1].due).toBe("明天")
  })
  it("does not restore a model grant but accepts undo of a verified model update", async () => {
    window.localStorage.setItem("siliconflow_api_key", "test-key")
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify({
      type: "interaction_action", resolution: { status: "resolved", targetId: "todo_1", actionId: "todo.update",
        confidence: .99, params: { priority: "high" } },
    }) } }] }))
    vi.stubGlobal("fetch", fetch)
    openChat()
    await send("把买牛奶设为高优先级")
    await waitFor(() => expect(rows()[0].priority).toBe("high"))
    expect(await send("撤销")).toContain("已撤销")
    expect(rows()[0].priority).toBe("medium")
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it("holds a corrected target until the first effect is dealt with and the new target approved", async () => {
    openChat()
    await send("把周报改到周三")
    expect(await send("不对，是第一个")).toContain("新目标已暂存")
    expect(rows()[0].due).toBe("今天")
    expect(rows()[1].due).toBe("周三")
    await send("撤销")
    expect(rows()[1].due).toBe("今天")
    expect(await send("继续")).toContain("请确认是否将「买牛奶」改到周三")
    await send("确认执行")
    expect(rows()[0].due).toBe("周三")
  })
  it("preserves a preparation request through a missing date and resumes with new approval", async () => {
    openChat()
    expect(await send("准备把周报改到")).toContain("哪天")
    expect(await send("周二")).toContain("请确认")
    expect(rows()[1].due).toBe("今天")
    await send("取消")
    expect(rows()[1].due).toBe("今天")
  })
  it("interrupts a slow model, accepts a new instruction and ignores a late reply", async () => {
    let release!: (response: Response) => void
    const delayed = new Promise<Response>(resolve => { release = resolve })
    const fetch = vi.fn((_url: string, _opts: RequestInit) => delayed)
    vi.stubGlobal("fetch", fetch)
    window.localStorage.setItem("siliconflow_api_key", "test-key")
    openChat()
    await send("请分析我的计划", "停止")
    fireEvent.click(screen.getByRole("button", { name: "停止" }))
    expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true)
    await send("把周报改到明天")
    await act(async () => release(Response.json({ choices: [{ message: { content: "过时回答" } }] })))
    expect(screen.queryByText("过时回答")).toBeNull()
    expect(rows()[1].due).toBe("明天")
  })
})
