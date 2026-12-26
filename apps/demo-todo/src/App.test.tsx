import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { App } from "./App"
import { chatEndpoint } from "./chat-config"

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.pushState(null, "", "/")
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.pushState(null, "", "/")
})

describe("mobile todo app", () => {
  it.each(["{", "{}", JSON.stringify([null, { id: "ok", title: "保留" }, { id: "ok", title: "重复" }])])(
    "preserves damaged input before recovering valid rows: %s", raw => {
      window.localStorage.setItem("todo_items", raw)
      render(<App />)
      expect(window.localStorage.getItem("todo_items.recovery")).toBe(raw)
      const rows = JSON.parse(window.localStorage.getItem("todo_items")!)
      expect(rows.map((row: { title: string }) => row.title)).toEqual(raw.includes("保留") ? ["保留"] : [])
    })

  it("navigates with bottom tabs", () => {
    render(<App />)

    expect(screen.getByRole("heading", { level: 1, name: "首页" })).not.toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "待办" }))

    expect(window.location.pathname).toBe("/todos")
    expect(screen.getByRole("heading", { level: 1, name: "待办" })).not.toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "设置" }))

    expect(window.location.pathname).toBe("/settings")
    expect(screen.getByRole("heading", { level: 1, name: "设置" })).not.toBeNull()
  })

  it("opens a todo detail page from the list", () => {
    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: /买牛奶/ }))

    expect(window.location.pathname).toBe("/todos/todo_1")
    expect(screen.getByRole("heading", { level: 1, name: "买牛奶" })).not.toBeNull()
    expect(screen.getByLabelText("详情")).not.toBeNull()
  })

  it("opens the expanded workspace pages from home", () => {
    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "项目" }))

    expect(window.location.pathname).toBe("/projects")
    expect(screen.getByRole("heading", { level: 1, name: "项目" })).not.toBeNull()

    fireEvent.click(screen.getByRole("button", { name: /生活整理/ }))

    expect(window.location.pathname).toBe("/projects/project_personal")
    expect(screen.getByRole("heading", { level: 1, name: "生活整理" })).not.toBeNull()
    expect(screen.getByText("买牛奶")).not.toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "首页" }))
    fireEvent.click(screen.getByRole("button", { name: "日历" }))
    expect(window.location.pathname).toBe("/calendar")
    expect(screen.getByRole("heading", { level: 1, name: "日历" })).not.toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "首页" }))
    fireEvent.click(screen.getByRole("button", { name: "看板" }))
    expect(window.location.pathname).toBe("/kanban")
    expect(screen.getByRole("heading", { level: 1, name: "看板" })).not.toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "首页" }))
    fireEvent.click(screen.getByRole("button", { name: "统计" }))
    expect(window.location.pathname).toBe("/analytics")
    expect(screen.getByRole("heading", { level: 1, name: "统计" })).not.toBeNull()
  })

  it("adds a todo from a project detail page", async () => {
    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "项目" }))
    fireEvent.click(screen.getByRole("button", { name: /发布准备/ }))
    fireEvent.change(screen.getByLabelText("新增事项"), {
      target: { value: "补充验收记录" },
    })
    fireEvent.click(screen.getByRole("button", { name: "添加项目事项" }))

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /补充验收记录/ })).not.toBeNull()
    })

    const stored = JSON.parse(window.localStorage.getItem("todo_items") ?? "[]") as Array<{
      title: string
      projectId: string
    }>
    expect(stored.find((todo) => todo.title === "补充验收记录")?.projectId).toBe(
      "project_launch"
    )
  })

  it("infers the project composer target for model todo.add actions", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  type: "interaction_action",
                  resolution: {
                    status: "resolved",
                    utterance: "帮我在生活整理项目里增加买鸡蛋",
                    actionId: "todo.add",
                    confidence: 0.92,
                    params: { title: "买鸡蛋" },
                  },
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "项目" }))
    fireEvent.click(screen.getByRole("button", { name: /生活整理/ }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "帮我在生活整理项目里增加买鸡蛋" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("已添加待办：买鸡蛋。")).not.toBeNull()
      expect(screen.getByRole("button", { name: /买鸡蛋/ })).not.toBeNull()
    })

    const stored = JSON.parse(window.localStorage.getItem("todo_items") ?? "[]") as Array<{
      title: string
      projectId: string
    }>
    expect(stored.find((todo) => todo.title === "买鸡蛋")?.projectId).toBe("project_personal")
  })

  it("keeps tomorrow dates when adding todos from the calendar assistant", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  type: "interaction_actions",
                  resolutions: [
                    {
                      status: "resolved",
                      utterance: "明天帮我增加两个事情，第一是去拜访客户，第二是回学校拿东西",
                      actionId: "todo.add",
                      confidence: 0.92,
                      params: { title: "去拜访客户" },
                    },
                    {
                      status: "resolved",
                      utterance: "明天帮我增加两个事情，第一是去拜访客户，第二是回学校拿东西",
                      actionId: "todo.add",
                      confidence: 0.92,
                      params: { title: "回学校拿东西" },
                    },
                  ],
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "日历" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "明天帮我增加两个事情，第一是去拜访客户，第二是回学校拿东西" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("已执行 2 个操作。")).not.toBeNull()
      expect(screen.getByRole("button", { name: /去拜访客户/ })).not.toBeNull()
      expect(screen.getByRole("button", { name: /回学校拿东西/ })).not.toBeNull()
    })

    const stored = JSON.parse(window.localStorage.getItem("todo_items") ?? "[]") as Array<{
      title: string
      due: string
    }>
    expect(stored.find((todo) => todo.title === "去拜访客户")?.due).toBe("明天")
    expect(stored.find((todo) => todo.title === "回学校拿东西")?.due).toBe("明天")
  })

  it("updates existing todo due dates from model actions", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  type: "interaction_actions",
                  resolutions: [
                    {
                      status: "resolved",
                      utterance: "把去拜访客户和回学校拿东西改到明天",
                      targetId: "todo_1",
                      actionId: "todo.update",
                      confidence: 0.92,
                      params: { due: "明天" },
                    },
                    {
                      status: "resolved",
                      utterance: "把去拜访客户和回学校拿东西改到明天",
                      targetId: "todo_2",
                      actionId: "todo.update",
                      confidence: 0.92,
                      params: { due: "明天" },
                    },
                  ],
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "日历" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "把买牛奶和写周报改到明天" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("已执行 2 个操作。")).not.toBeNull()
    })

    const stored = JSON.parse(window.localStorage.getItem("todo_items") ?? "[]") as Array<{
      id: string
      due: string
    }>
    expect(stored.find((todo) => todo.id === "todo_1")?.due).toBe("明天")
    expect(stored.find((todo) => todo.id === "todo_2")?.due).toBe("明天")
  })

  it("updates todo details", async () => {
    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: /买牛奶/ }))
    fireEvent.change(screen.getByLabelText("详情"), {
      target: { value: "买两盒牛奶" },
    })
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    fireEvent.click(screen.getByRole("button", { name: "待办" }))

    await waitFor(() => {
      expect(screen.getByText("买两盒牛奶")).not.toBeNull()
    })
  })

  it("persists todo changes in localStorage across remounts", async () => {
    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByLabelText("完成 买牛奶"))

    await waitFor(() => {
      const stored = JSON.parse(window.localStorage.getItem("todo_items") ?? "[]") as Array<{
        id: string
        completed: boolean
      }>
      expect(stored.find((todo) => todo.id === "todo_1")?.completed).toBe(true)
    })

    cleanup()
    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))

    await waitFor(() => {
      expect((screen.getByLabelText("取消完成 买牛奶") as HTMLInputElement).checked).toBe(true)
    })
  })

  it("stores the SiliconFlow API key in settings", () => {
    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "设置" }))
    fireEvent.change(screen.getByLabelText("API Key"), {
      target: { value: "test-key" },
    })
    fireEvent.click(screen.getByRole("button", { name: "保存" }))

    expect(window.localStorage.getItem("siliconflow_api_key")).toBe("test-key")
    expect(screen.getByText("已保存到本机")).not.toBeNull()
    expect(screen.getByText("MiniMaxAI/MiniMax-M2.5")).not.toBeNull()
  })

  it("saves a custom API URL, model and key and uses them after a reload", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ choices: [{ message: { content: "来自新接口的回复" } }] })
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "old-provider-key")
    window.history.pushState(null, "", "/settings")
    const view = render(<App />)
    const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name)
    const change = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })

    expect(field("API URL").value).toBe("https://api.siliconflow.cn/v1")
    expect(field("API Key").value).toBe("old-provider-key")
    change("API URL", "https://api.siliconflow.cn/v1/chat/completions")
    expect(field("API Key").value).toBe("old-provider-key")
    change("API URL", "https://gateway.example.com/compatible/v1/")
    expect(field("API Key").value).toBe("")
    change("模型", "  demo/model-v2  ")
    change("API Key", " new-provider-key ")
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    expect(window.localStorage.getItem("siliconflow_api_key")).toBeNull()
    expect(screen.getByText("已保存到本机")).not.toBeNull()
    view.unmount()
    render(<App />)

    expect(field("API URL").value).toBe("https://gateway.example.com/compatible/v1/")
    expect(field("模型").value).toBe("demo/model-v2")
    expect(field("API Key").type).toBe("password")
    expect(field("API Key").value).toBe("new-provider-key")
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), { target: { value: "你好" } })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))
    expect(await screen.findByText("来自新接口的回复")).not.toBeNull()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/api/chat")
    expect(init.headers).toMatchObject({ "x-siliconflow-api-key": "new-provider-key" })
    const body = JSON.parse(String(init.body))
    expect(body.endpoint).toBe("https://gateway.example.com/compatible/v1/chat/completions")
    expect(body.model).toBe("demo/model-v2")
    expect(String(init.body)).not.toContain("provider-key")
    expect(JSON.stringify(body.messages)).not.toContain("gateway.example.com")
  })

  it("switches services on save without carrying over chat history or the previous key", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ choices: [{ message: { content: "本次回复" } }] })
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "old-key")
    window.history.pushState(null, "", "/settings")
    render(<App />)
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
    const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
    click("Chatbot")
    change("消息", "上一段对话的内容")
    click("发送")
    expect(await screen.findByText("本次回复")).not.toBeNull()
    click("关闭 Chatbot")
    change("API URL", "https://another.example.com/v1")
    change("模型", "another-model")
    change("API Key", "another-key")
    click("保存")
    click("Chatbot")
    expect(screen.queryByText("本次回复")).toBeNull()
    change("消息", "你好")
    click("发送")
    expect(await screen.findByText("本次回复")).not.toBeNull()
    const init = fetchMock.mock.calls[1][1]
    expect(init.headers).toMatchObject({ "x-siliconflow-api-key": "another-key" })
    expect(String(init.body)).not.toContain("上一段对话的内容")
    expect(JSON.parse(String(init.body))).toMatchObject({
      endpoint: "https://another.example.com/v1/chat/completions",
      model: "another-model",
    })
  })

  it("keeps saved settings intact when the URL or model is invalid", () => {
    window.localStorage.setItem("siliconflow_api_key", "original-key")
    window.history.pushState(null, "", "/settings")
    render(<App />)
    const save = screen.getByRole("button", { name: "保存" })
    const url = screen.getByLabelText("API URL")
    fireEvent.change(url, { target: { value: "http://remote.example.com/v1" } })
    fireEvent.click(save)
    expect(screen.getByRole("alert").textContent).toContain("HTTPS")
    fireEvent.change(url, { target: { value: "http://localhost:8080/v1" } })
    fireEvent.change(screen.getByLabelText("模型"), { target: { value: "  " } })
    fireEvent.click(save)
    expect(screen.getByRole("alert").textContent).toContain("请填写模型")
    expect(window.localStorage.getItem("siliconflow_api_key")).toBe("original-key")
    expect(window.localStorage.getItem("omni_todo_chat_config")).toBeNull()
  })

  it("normalizes base URLs and complete chat endpoints without accepting embedded secrets", () => {
    const target = "https://gateway.example.com/v1/chat/completions"
    for (const url of ["https://gateway.example.com", "https://gateway.example.com/v1/", target, target + "/"]) {
      expect(chatEndpoint(url)).toBe(target)
    }
    expect(chatEndpoint("http://127.0.0.1:8080/api")).toBe("http://127.0.0.1:8080/api/chat/completions")
    for (const url of ["https:host", "https://user:pass@host/v1", "http://host", target + "?key=secret", target + "#key"]) {
      expect(chatEndpoint(url)).toBeUndefined()
    }
  })

  it("opens the floating chatbot from the bottom tab", () => {
    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))

    expect(screen.getByRole("heading", { level: 2, name: "Chatbot" })).not.toBeNull()
    expect(screen.getByLabelText("消息")).not.toBeNull()
  })

  it("opens the floating chatbot from the legacy chat URL", () => {
    window.history.pushState(null, "", "/chat")

    render(<App />)

    expect(screen.getByRole("heading", { level: 1, name: "首页" })).not.toBeNull()
    expect(screen.getByRole("heading", { level: 2, name: "Chatbot" })).not.toBeNull()
  })

  it("keeps the floating chatbot open while switching pages", () => {
    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.click(screen.getByRole("button", { name: "设置" }))

    expect(window.location.pathname).toBe("/settings")
    expect(screen.getByRole("heading", { level: 1, name: "设置" })).not.toBeNull()
    expect(screen.getByRole("heading", { level: 2, name: "Chatbot" })).not.toBeNull()
  })

  it("sends chatbot messages with the configured API key", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "你好，我是你的任务助手。" } }],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "你好" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("你好，我是你的任务助手。")).not.toBeNull()
    })

    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>
    expect(calls[0][0]).toBe("/api/chat")
    expect((calls[0][1].headers as Record<string, string>)["x-siliconflow-api-key"]).toBe(
      "test-key"
    )

    const body = JSON.parse(String(calls[0][1].body)) as {
      messages: Array<{ role: string; content: string }>
    }
    expect(body.messages[0].role).toBe("system")
    expect(body.messages[0].content).toContain("Interaction Snapshot")
    // A greeting should not send unrelated tasks. Request each group explicitly instead.
    expect(body.messages[0].content).toContain("visibleObjects")
    expect(body.messages[0].content).not.toContain("买牛奶")
    expect(body.messages[0].content).not.toContain("写周报")
    const ask = async (value: string) => {
      const before = calls.length
      fireEvent.change(screen.getByLabelText("消息"), { target: { value } })
      fireEvent.click(screen.getByRole("button", { name: "发送" }))
      await waitFor(() => expect(calls.length).toBe(before + 1))
      await screen.findByRole("button", { name: "发送" })
      const prompt = JSON.parse(String(calls[before][1].body)).messages[0].content
      const context = prompt.split("<untrusted_ui_context>\n\n")[1].split("\n\n</untrusted_ui_context>")[0]
      expect(new TextEncoder().encode(context).length).toBeLessThanOrEqual(1200)
      return context
    }
    expect(await ask("买牛奶的情况如何？")).toContain("买牛奶")
    expect(await ask("写周报的情况如何？")).toContain("写周报")
    expect(await ask("发布准备的情况如何？")).toContain('"project.entity.project_launch"')
    for (const [label, id] of [["设置","settings"],["项目","projects"],["看板","kanban"]]) {
      const prompt = await ask(label + "页面在哪里？")
      expect(prompt).toContain('"manifest"')
      expect(prompt).toContain('"navigation.goto"')
      expect(prompt).toContain('"app.route.' + id + '"')
    }
  })

  it("falls back to the LLM for todo commands outside the local JSON allowlist", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  type: "interaction_action",
                  resolution: {
                    status: "resolved",
                    utterance: "帮我将买牛奶改成完成",
                    targetId: "todo_1",
                    actionId: "todo.complete",
                    confidence: 0.92,
                  },
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "帮我将买牛奶改成完成" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("已将「买牛奶」标记为完成。")).not.toBeNull()
    })
    expect((screen.getByLabelText("取消完成 买牛奶") as HTMLInputElement).checked).toBe(true)
    expect(fetchMock).toHaveBeenCalled()
  })

  it("updates todo detail from an LLM action without navigating first", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  type: "interaction_action",
                  resolution: {
                    status: "resolved", actionId: "todo.update", targetId: "todo_1",
                    params: { description: "看《铁达尼号》" }, confidence: 0.92,
                  },
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "买牛奶的详情页里是看《铁达尼号》" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("已执行：todo.update。")).not.toBeNull()
    })

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: /买牛奶/ }))

    await waitFor(() => {
      expect((screen.getByLabelText("详情") as HTMLTextAreaElement).value).toBe(
        "看《铁达尼号》"
      )
    })
  })

  it("updates todo priority from an LLM action", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  type: "interaction_action",
                  resolution: {
                    status: "resolved", actionId: "todo.update", targetId: "todo_1",
                    params: { priority: "high" }, confidence: 0.92,
                  },
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "把买牛奶设为高优先级" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("已执行：todo.update。")).not.toBeNull()
    })

    await waitFor(() => {
      const stored = JSON.parse(window.localStorage.getItem("todo_items") ?? "[]") as Array<{
        id: string
        priority: string
      }>
      expect(stored.find((todo) => todo.id === "todo_1")?.priority).toBe("high")
    })
  })

  it("executes natural completion phrasing from an LLM action reply", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  type: "interaction_action",
                  resolution: {
                    status: "resolved",
                    utterance: "牛奶买了",
                    targetId: "todo.item.todo_1",
                    actionId: "todo.complete",
                    confidence: 0.92,
                  },
                  reply: "已将「买牛奶」标记为完成。",
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "牛奶买了" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("已将「买牛奶」标记为完成。")).not.toBeNull()
    })
    expect((screen.getByLabelText("取消完成 买牛奶") as HTMLInputElement).checked).toBe(true)
    expect(fetchMock).toHaveBeenCalled()
  })

  it("executes loose LLM action JSON with entity ids", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: [
                  "```json",
                  "{",
                  '  "intent": "标记为已完成",',
                  '  "action": "todo.complete",',
                  '  "confidence": 0.93,',
                  '  "targetId": "todo_1"',
                  "}",
                  "```",
                ].join("\n"),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "牛奶买好了" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("已将「买牛奶」标记为完成。")).not.toBeNull()
    })
    expect((screen.getByLabelText("取消完成 买牛奶") as HTMLInputElement).checked).toBe(true)
  })

  it("blocks an unscored tool call even when the target exists", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: [
                  "<minimax:tool_call>",
                  '<invoke name="todo.complete">',
                  '<parameter name="targetId">todo_1</parameter>',
                  "</invoke>",
                  "</minimax:tool_call>",
                ].join("\n"),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "牛奶买好了" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    expect(await screen.findByText(/候选意图置信度不足/)).not.toBeNull()
    expect((screen.getByLabelText("完成 买牛奶") as HTMLInputElement).checked).toBe(false)
  })

  it("executes batched LLM actions for all incomplete todos", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  type: "interaction_actions",
                  resolutions: [
                    {
                      status: "resolved",
                      utterance: "把全部任务都设置成完成",
                      targetId: "todo_1",
                      actionId: "todo.complete",
                      confidence: 0.92,
                    },
                    {
                      status: "resolved",
                      utterance: "把全部任务都设置成完成",
                      targetId: "todo_2",
                      actionId: "todo.complete",
                      confidence: 0.92,
                    },
                  ],
                  reply: "已将全部未完成任务标记为完成。",
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "把全部任务都设置成完成" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("已将全部未完成任务标记为完成。")).not.toBeNull()
      expect((screen.getByLabelText("取消完成 买牛奶") as HTMLInputElement).checked).toBe(true)
      expect((screen.getByLabelText("取消完成 写周报") as HTMLInputElement).checked).toBe(true)
      expect((screen.getByLabelText("取消完成 整理发布清单") as HTMLInputElement).checked).toBe(
        true
      )
    })
  })

  it("does not infer completion from unscored empty updates", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: [
                  "<minimax:tool_call>",
                  '<invoke name="todo.update"><parameter name="targetId">todo_1</parameter></invoke>',
                  '<invoke name="todo.update"><parameter name="targetId">todo_2</parameter></invoke>',
                  "</minimax:tool_call>",
                ].join("\n"),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "全部任务完成了" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    expect(await screen.findByText(/候选意图置信度不足/)).not.toBeNull()
    expect((screen.getByLabelText("完成 买牛奶") as HTMLInputElement).checked).toBe(false)
    expect((screen.getByLabelText("完成 写周报") as HTMLInputElement).checked).toBe(false)
  })

  it("adds a todo from an explicitly scored model proposal", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  type: "interaction_action",
                  resolution: {
                    status: "resolved", actionId: "todo.add", targetId: "todo.composer",
                    params: { title: "写作业" }, confidence: 0.92,
                  },
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "新增一个事项：写作业" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("已添加待办：写作业。")).not.toBeNull()
      expect(screen.getByRole("button", { name: /写作业/ })).not.toBeNull()
    })

    const stored = JSON.parse(window.localStorage.getItem("todo_items") ?? "[]") as Array<{
      title: string
    }>
    expect(stored.some((todo) => todo.title === "写作业")).toBe(true)
  })

  it("requires confirmation before executing risky LLM actions", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  type: "interaction_action",
                  resolution: {
                    status: "resolved",
                    utterance: "删除买牛奶",
                    targetId: "todo_1",
                    actionId: "todo.delete",
                    confidence: 0.92,
                  },
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "删掉买牛奶" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getAllByText(/这个操作需要确认：todo.delete/).length).toBeGreaterThan(0)
      expect(screen.getByRole("button", { name: "确认执行" })).not.toBeNull()
    })
    expect(screen.getByRole("button", { name: /买牛奶/ })).not.toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "确认执行" }))

    await waitFor(() => {
      expect(screen.getByText("已删除「买牛奶」。")).not.toBeNull()
      expect(screen.queryByRole("button", { name: /买牛奶/ })).toBeNull()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("lets the LLM clarify bare completion instead of selecting the completed filter", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "你想完成哪一项？" } }],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "完成" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("你想完成哪一项？")).not.toBeNull()
    })
    expect(screen.queryByText("已执行：select。")).toBeNull()
    expect(fetchMock).toHaveBeenCalled()
  })

  it("navigates locally from chatbot messages", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "回到首页" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/")
      expect(screen.getByRole("heading", { level: 1, name: "首页" })).not.toBeNull()
      expect(screen.getByText("已打开首页。")).not.toBeNull()
    })

    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "打开待办页面" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/todos")
      expect(screen.getByRole("heading", { level: 1, name: "待办" })).not.toBeNull()
      expect(screen.getByText("已打开待办。")).not.toBeNull()
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("moves backward and forward locally from chatbot messages", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "打开日历" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/calendar")
      expect(screen.getByRole("heading", { level: 1, name: "日历" })).not.toBeNull()
      expect(screen.getByText("已打开日历。")).not.toBeNull()
    })

    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "返回上一页" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/")
      expect(screen.getByRole("heading", { level: 1, name: "首页" })).not.toBeNull()
      expect(screen.getByText("已返回上一页。")).not.toBeNull()
    })

    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "前进下一页" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(window.location.pathname).toBe("/calendar")
      expect(screen.getByRole("heading", { level: 1, name: "日历" })).not.toBeNull()
      expect(screen.getByText("已前进到下一页。")).not.toBeNull()
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("asks for an API key before sending chatbot messages", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "帮我拆任务" },
    })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      expect(screen.getByText("请先在设置页填写 API Key。")).not.toBeNull()
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("stops listening on chat close and discards transcripts from the old panel session", async () => {
    const abort = vi.fn()
    let deliver!: () => void
    class MockRecognition {
      onresult?: (event: { results: { transcript: string }[][] }) => void
      start() { deliver = () => this.onresult?.({ results: [[{ transcript: "旧语音" }]] }) }
      stop() {}
      abort = abort
    }
    vi.stubGlobal("SpeechRecognition", MockRecognition)
    render(<App />)
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), { target: { value: "保留草稿" } })
    fireEvent.click(screen.getByRole("button", { name: "语音输入" }))
    expect((screen.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: "关闭 Chatbot" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    await act(async () => { deliver() })
    expect((screen.getByLabelText("消息") as HTMLTextAreaElement).value).toBe("保留草稿")
    expect(abort).toHaveBeenCalledTimes(1)
    expect((screen.getByRole("button", { name: "语音输入" }) as HTMLButtonElement).disabled).toBe(false)
  })

  it("cancels pending model requests on close even if a transport still delivers an action", async () => {
    let deliver!: (response: Response) => void
    const response = new Promise<Response>(resolve => { deliver = resolve })
    const fetchMock = vi.fn((_url: string, _options: RequestInit) => response)
    vi.stubGlobal("fetch", fetchMock)
    window.localStorage.setItem("siliconflow_api_key", "test-key")
    render(<App />)
    fireEvent.click(screen.getByRole("button", { name: "待办" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), { target: { value: "帮我将买牛奶改成完成" } })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole("button", { name: "关闭 Chatbot" }))
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), { target: { value: "完成第二个任务" } })
    fireEvent.click(screen.getByRole("button", { name: "发送" }))
    await screen.findByLabelText("取消完成 写周报")
    await act(async () => {
      deliver(Response.json({ choices: [{ message: { content: JSON.stringify({
        type: "interaction_action", resolution: {
          status: "resolved", targetId: "todo_1", actionId: "todo.complete", confidence: 0.99,
        },
      }) } }] }))
    })
    expect(screen.queryByLabelText("取消完成 买牛奶")).toBeNull()
    expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(true)
  })

  it("allows another speech attempt after recognition ends without a transcript", () => {
    class SilentRecognition {
      onend?: () => void
      start() { this.onend?.() }
      stop() {}
    }
    vi.stubGlobal("SpeechRecognition", SilentRecognition)
    render(<App />)
    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.click(screen.getByRole("button", { name: "语音输入" }))
    expect(screen.queryByRole("button", { name: "聆听中" })).toBeNull()
    expect((screen.getByRole("button", { name: "语音输入" }) as HTMLButtonElement).disabled).toBe(false)
  })

  it("uses Web Speech API transcripts as chatbot input", async () => {
    class MockRecognition {
      lang = ""
      continuous = false
      interimResults = false
      onresult: ((event: { results: Array<Array<{ transcript: string }>> }) => void) | null = null
      onerror: (() => void) | null = null
      onend: (() => void) | null = null

      start() {
        this.onresult?.({ results: [[{ transcript: "语音任务" }]] })
        this.onend?.()
      }

      stop() {}
    }

    vi.stubGlobal("webkitSpeechRecognition", MockRecognition)
    render(<App />)

    fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
    fireEvent.change(screen.getByLabelText("消息"), {
      target: { value: "" },
    })
    fireEvent.click(screen.getByRole("button", { name: "语音输入" }))

    await waitFor(() => {
      expect((screen.getByLabelText("消息") as HTMLTextAreaElement).value).toBe("语音任务")
    })
  })
})

describe("EX-01 / EX-06 registered voice navigation", () => {
  it.each([
    ["打开设置", true, "/settings"],
    ["进入配置", true, "/settings"],
    ["打开设置", false, "/"],
    ["打开不存在的页面", true, "/"],
  ] as const)("routes %s with access=%s only once", async (text, allowed, path) => {
    let deliver!: () => void
    class Recognition {
      onresult?: (event: unknown) => void
      start() {
        deliver = () => {
          const row = Object.assign([{ transcript: text, confidence: .98 }], { isFinal: true })
          const event = { resultIndex: 0, results: [row] }
          this.onresult?.(event)
          this.onresult?.(event)
          if (allowed && path === "/settings") this.onresult?.({ resultIndex: 1, results: [row, row] })
        }
      }
      abort() {}
      stop() {}
    }
    vi.stubGlobal("SpeechRecognition", Recognition)
    const network = vi.fn()
    vi.stubGlobal("fetch", network)
    const push = vi.spyOn(window.history, "pushState")
    try {
      render(<App canNavigate={p => allowed || p !== "/settings"} />)
      screen.getByRole("button", { name: "设置" }).hidden = true
      fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
      fireEvent.click(screen.getByRole("button", { name: "语音输入" }))
      await act(async () => deliver())
      if (path === "/settings") await screen.findByRole("heading", { name: "设置", level: 1 })
      else expect((screen.getByLabelText("消息") as HTMLTextAreaElement).value).toBe(text)
      expect(window.location.pathname).toBe(path)
      expect(push).toHaveBeenCalledTimes(allowed && path === "/settings" ? 1 : 0)
      if (path === "/settings") {
        fireEvent.click(screen.getByRole("button", { name: "首页" }))
        fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
        expect(screen.queryByText(/未打开页面/)).toBeNull()
        fireEvent.click(screen.getByRole("button", { name: "语音输入" }))
        await act(async () => deliver())
        await screen.findByRole("heading", { name: "设置", level: 1 })
        expect(push).toHaveBeenCalledTimes(3)
      }
      expect(network).not.toHaveBeenCalled()
    } finally { push.mockRestore() }
  })
})

it("cancels an unresolved voice route when the panel closes", async () => {
  let deliver!: () => void
  class Recognition {
    onresult?: (event: unknown) => void
    start() {
      deliver = () => this.onresult?.({ resultIndex: 0, results: [
        Object.assign([{ transcript: "打开设置", confidence: .98 }], { isFinal: true }),
      ] })
    }
    abort() {}
    stop() {}
  }
  vi.stubGlobal("SpeechRecognition", Recognition)
  render(<App />)
  fireEvent.click(screen.getByRole("button", { name: "Chatbot" }))
  fireEvent.click(screen.getByRole("button", { name: "语音输入" }))
  await act(async () => {
    deliver()
    fireEvent.click(screen.getByRole("button", { name: "关闭 Chatbot" }))
  })
  expect(window.location.pathname).toBe("/")
  expect(screen.getByRole("heading", { name: "首页", level: 1 })).toBeTruthy()
})
