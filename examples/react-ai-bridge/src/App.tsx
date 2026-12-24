import * as React from "react"
import { MultimodalGroup, MultimodalProvider, useInteractionActions } from "@xue160709/omni-ui-react"
import type { RuntimeSchema } from "@xue160709/omni-ui-react"
import { useAiBridge } from "@xue160709/omni-ui-react/ai-bridge"
import type {
  AiBridgeContext,
  AiBridgeProposal,
  AiBridgeReceipt,
  AiBridgeReceiptStatus,
} from "@xue160709/omni-ui-react/ai-bridge"

declare const __TODO_MODEL__: string
const configuredModel = typeof __TODO_MODEL__ === "string" ? __TODO_MODEL__ : ""
type ModelReply = {
  proposal: unknown
  elapsedMs: number
  usage?: { prompt_tokens: number; completion_tokens: number }
}

// Only the app knows how to reach its model. A failed live request never falls back to a mock action.
async function requestProposal(context: Readonly<AiBridgeContext>, signal: AbortSignal): Promise<ModelReply> {
  const response = await fetch("/api/todo/propose", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(context),
    signal,
  })
  if (!response.ok) throw new Error("model_unavailable")
  const data = await response.json()
  if (!data || !("proposal" in data) || !Number.isFinite(data.elapsedMs)) throw new Error("invalid_reply")
  return data
}

function clarification(value: unknown) {
  if (!value || typeof value !== "object" || !("ask" in value) || Object.keys(value).length !== 1) return
  if (value.ask === "target") return "请点选或说出一条待办的名称，再试一次。"
  if (value.ask === "date") return "目前只能改到周五或周六，请指定其中一天。"
  if (value.ask === "unsupported") return "没有执行操作。可以要求将一条待办改到周五、周六，或归档它。"
}

type Todo = { id: string; title: string; due: string; archived: boolean }
const INITIAL_TODOS: Todo[] = [
  { id: "report", title: "写周报", due: "今天", archived: false },
  { id: "milk", title: "买牛奶", due: "今天", archived: false },
]
const STATUS_META: Record<AiBridgeReceiptStatus, [string, string]> = {
  committed: ["已执行", "success"],
  noop: ["未变化", "neutral"],
  pending: ["执行中", "pending"],
  unverified: ["未核实", "warning"],
  needs_confirmation: ["待确认", "pending"],
  needs_clarification: ["需澄清", "warning"],
  cancelled: ["已取消", "neutral"],
  rejected: ["已拒绝", "warning"],
  failed: ["执行失败", "warning"],
}
const moveParamsSchema: RuntimeSchema<Record<string, unknown>> = {
  safeParse(input: unknown) {
    const due = input && typeof input === "object" ? (input as { due?: unknown }).due : undefined
    return due === "周五" || due === "周六"
      ? { success: true, data: { due } }
      : { success: false, error: "due 仅支持周五或周六" }
  },
}

// 模拟应用已有的助手。它只接收本轮上下文，拿不到业务状态和执行函数。
function mockAgent(context: Readonly<AiBridgeContext>): Promise<AiBridgeProposal | null> {
  return new Promise((resolve) =>
    setTimeout(() => {
      const target = context.targets.find((item) => item.id === context.focus.activeTargetId)
      if (!target) return resolve(null)
      const can = (id: string) => target.actions.includes(id) && context.actions.some((a) => a.id === id)
      if (context.utterance.includes("归档") && can("todo.archive")) {
        return resolve({ action: "todo.archive", target: target.id })
      }
      const due = context.utterance.includes("周六") ? "周六" : context.utterance.includes("周五") ? "周五" : null
      resolve(due && can("todo.move") ? { action: "todo.move", target: target.id, params: { due } } : null)
    }, 400)
  )
}

function summarizeReceipt(receipt: AiBridgeReceipt) {
  const { status, code, message, reason } = receipt
  if (code === "focus_changed" || code === "context_changed" || code === "state_changed") {
    return { label: "已拦截", tone: "warning", text: "等待期间页面或选中的待办变了。请重新选择后再试。" }
  }
  const [label, tone] = STATUS_META[status]
  return { label, tone, text: message ?? reason ?? label }
}

const BASE = {
  attachTo: { entityType: "todo" },
  executeScope: "object",
  modelCallable: true,
  stalePolicy: { mode: "strict" },
} as const

function TodoAiDemo({ model }: { model: string }) {
  const bridge = useAiBridge({ paramHints: { "todo.move": { due: ["周五", "周六"] } } })
  const persistent = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("extended")
  const [todos, setTodos] = React.useState<Todo[]>(() => {
    if (!persistent) return INITIAL_TODOS
    const stored = localStorage.getItem("bridge.todos")
    if (stored) return JSON.parse(stored)
    return [...INITIAL_TODOS, ...Array.from({ length: 18 }, (_, i) => ({
      id: "extra-" + i, title: i === 0 ? "写周报" : "待办 " + (i + 3), due: "今天", archived: false,
    }))]
  })
  const persist = (next: Todo[]) => {
    if (persistent) localStorage.setItem("bridge.todos", JSON.stringify(next))
    setTodos(next)
  }
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [draft, setDraft] = React.useState("")
  const [view, setView] = React.useState<{
    busy: boolean
    note: string
    label?: string
    reply?: ModelReply
    context: Readonly<AiBridgeContext> | null
    receipt: AiBridgeReceipt | null
  }>({
    busy: false,
    note: model ? "输入指令，或先点选待办再用快捷操作。" : "先选一条待办，再点击指令按钮。",
    context: null,
    receipt: null,
  })

  const turnRef = React.useRef<string | null>(null)
  const requestRef = React.useRef<AbortController | null>(null)
  React.useEffect(
    () => () => {
      turnRef.current = null
      requestRef.current?.abort()
    },
    []
  )

  const findTodo = (id?: string) => todos.find((t) => t.id === id)
  useInteractionActions({
    namespace: "todo",
    actions: {
      "todo.move": {
        ...BASE,
        title: "改期待办",
        risk: "low",
        paramsSchema: moveParamsSchema,
        availableWhen: ({ target }) => target.state?.archived !== true,
        execute: (action, context) => {
          const todo = findTodo(context.target.entity?.id)
          const due = action.due === "周五" || action.due === "周六" ? action.due : null
          if (!todo || !due || todo.archived) return { status: "rejected", reason: "该待办当前不可改期。" }
          if (todo.due === due) return { status: "noop", reason: `「${todo.title}」已是${due}，未变化。` }
          persist(todos.map((t) => (t.id === todo.id ? { ...t, due } : t)))
          return { status: "changed", message: `已将「${todo.title}」改到${due}。` }
        },
      },
      "todo.archive": {
        ...BASE,
        title: "归档待办",
        risk: "high",
        confirmation: { required: true },
        availableWhen: ({ target }) => target.state?.archived !== true,
        execute: (_action, context) => {
          const todo = findTodo(context.target.entity?.id)
          if (!todo) return { status: "rejected", reason: "未找到对应待办。" }
          if (todo.archived) return { status: "noop", reason: `「${todo.title}」已归档，未变化。` }
          persist(todos.map((t) => (t.id === todo.id ? { ...t, archived: true } : t)))
          return { status: "changed", message: `已归档「${todo.title}」。` }
        },
      },
    },
  })

  const run = async (text: string) => {
    if (!text.trim()) return
    requestRef.current?.abort()
    const request = new AbortController()
    requestRef.current = request
    const turn = bridge.begin({ text })
    turnRef.current = turn.turnId
    setView({
      busy: true,
      note: "正在等待助手回复。试试现在选中另一条待办。",
      context: turn.context,
      receipt: null,
    })
    try {
      const reply = model ? await requestProposal(turn.context, request.signal) : undefined
      const proposal = reply ? reply.proposal : await mockAgent(turn.context)
      if (turnRef.current !== turn.turnId) return
      requestRef.current = null
      const ask = clarification(proposal)
      if (ask || (!reply && !proposal)) {
        turn.cancel()
        const note = ask ?? (selectedId ? "该待办当前不可操作，请重新选择。" : "请先选择一条待办。")
        setView((v) => ({ ...v, busy: false, label: "未执行", note, reply }))
        return
      }
      const receipt = await turn.propose(proposal)
      if (turnRef.current === turn.turnId) setView((v) => ({ ...v, busy: false, receipt, reply }))
    } catch {
      if (turnRef.current !== turn.turnId) return
      requestRef.current = null
      turn.cancel()
      setView((v) => ({
        ...v,
        busy: false,
        label: "请求失败",
        note: "未取得有效的模型回复，请检查本机模型后重试。",
      }))
    }
  }
  const stop = () => {
    if (!requestRef.current || !turnRef.current) return
    requestRef.current.abort()
    requestRef.current = null
    bridge.cancel(turnRef.current)
    turnRef.current = null
    setView((v) => ({ ...v, busy: false, label: "已停止", note: "已停止等待模型，待办未变化。" }))
  }
  const confirm = async (turnId: string) => {
    setView((v) => ({ ...v, busy: true, note: "正在归档…", receipt: null }))
    const receipt = await bridge.confirm(turnId)
    if (turnRef.current === turnId) setView((v) => ({ ...v, busy: false, receipt }))
  }
  const cancel = (turnId: string, label: string) => {
    bridge.cancel(turnId)
    setView((v) => ({ ...v, label: "已取消", receipt: null, note: `已取消归档「${label}」，待办未变化。` }))
  }

  const pending = bridge.pendingConfirmation
  const summary =
    view.receipt?.status === "needs_confirmation" && !pending
      ? { label: "已失效", tone: "warning", text: "本次确认已失效。请重新发起操作。" }
      : view.receipt
        ? summarizeReceipt(view.receipt)
        : {
            label: view.busy ? "处理中" : (view.label ?? "等待指令"),
            tone: view.busy ? "pending" : "idle",
            text: view.note,
          }
  const target = view.receipt?.target

  return (
    <div className="app-shell">
      <header className="hero" data-mm-ignore="true">
        <div className="hero-title">
          <h1>用助手管理待办</h1>
          <span className={`pill${model ? " tone-success" : ""}`}>
            {model ? "本机模型 · " + model : "离线模拟"}
          </span>
        </div>
        <p className="subtitle">
          {model
            ? "直接说出待办名称，或点选后用“这个”指代。每条指令都交给本机模型。"
            : "点选一条待办，再让助手改期或归档。示例在本地模拟助手回复。"}
          改期直接生效，归档需要确认。
        </p>
      </header>
      <main className="workspace">
        <section className="panel" aria-label="待办列表">
          <div className="panel-head">
            <h2>今日待办</h2>
            <span className="pill">{todos.length} 项</span>
          </div>
          <div className="todo-list">
            {todos.map((todo) => (
              <MultimodalGroup
                key={todo.id}
                id={`todo.${todo.id}`}
                role="list_item"
                label={todo.title}
                entity={{ type: "todo", id: todo.id }}
                state={{ due: todo.due, archived: todo.archived, selected: selectedId === todo.id }}
              >
                <button
                  type="button"
                  aria-pressed={selectedId === todo.id}
                  onClick={() => setSelectedId(todo.id)}
                  className={`todo-row${selectedId === todo.id ? " is-selected" : ""}${todo.archived ? " is-archived" : ""}`}
                >
                  <span>{todo.title}</span>
                  <span className="todo-meta">
                    <span className={`badge${todo.due !== "今天" ? " is-moved" : ""}`}>{todo.due}</span>
                    {todo.archived && <span className="badge is-archived">已归档</span>}
                  </span>
                </button>
              </MultimodalGroup>
            ))}
          </div>
        </section>
        <section className="panel" data-mm-ignore="true" aria-label="AI 指令与回执">
          <div className="panel-head">
            <h2>交给助手</h2>
            <span className={`pill${selectedId ? " pill-accent" : ""}`}>
              {todos.find((t) => t.id === selectedId)?.title ?? "未选择待办"}
            </span>
          </div>
          {model && (
            <form
              className="prompt"
              onSubmit={(event) => {
                event.preventDefault()
                if (draft.trim()) {
                  void run(draft.trim())
                  setDraft("")
                }
              }}
            >
              <input
                aria-label="给待办助手的指令"
                placeholder="把写周报改到周五"
                maxLength={240}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
              {view.busy && requestRef.current && !draft.trim() ? (
                <button type="button" className="cmd-btn" onClick={stop}>
                  停止
                </button>
              ) : (
                <button type="submit" className="send" disabled={!draft.trim()}>
                  发送
                </button>
              )}
            </form>
          )}
          <div className="quick-actions">
            <button type="button" className="cmd-btn" onClick={() => void run("改到周五")}>
              改到周五
            </button>
            <button type="button" className="cmd-btn" onClick={() => void run("改到周六")}>
              改到周六
            </button>
            <button type="button" className="cmd-btn is-danger" onClick={() => void run("归档这项")}>
              归档这项
            </button>
          </div>
          {pending && (
            <div className="confirm-card" role="region" aria-label="高风险操作确认">
              <p>
                确认归档「<strong>{pending.target.label ?? pending.target.id}</strong>」吗？
              </p>
              <div className="confirm-actions">
                <button type="button" className="btn-confirm" onClick={() => void confirm(pending.turnId)}>
                  确认归档
                </button>
                <button
                  type="button"
                  className="btn-cancel"
                  onClick={() => cancel(pending.turnId, pending.target.label ?? pending.target.id)}
                >
                  取消
                </button>
              </div>
            </div>
          )}
          <article className={`result-card tone-${summary.tone}`}>
            <div className="panel-head">
              <h3>执行结果</h3>
              <span className={`pill tone-${summary.tone}`}>{summary.label}</span>
            </div>
            {model && view.context && <p className="request-line">“{view.context.utterance}”</p>}
            <p className="result-text" role="status">
              {summary.text}
            </p>
            {target && <p className="muted">本轮目标为「{target.label ?? target.id}」</p>}
            {view.reply && <p className="metrics">模型耗时 {(view.reply.elapsedMs / 1000).toFixed(2)} 秒</p>}
            {(view.context || view.receipt) && (
              <details className="json-details">
                <summary>{model ? "查看模型提议、执行回执和上下文" : "查看本轮上下文与回执（JSON）"}</summary>
                <pre>
                  {JSON.stringify({ ...view.reply, receipt: view.receipt, context: view.context }, null, 2)}
                </pre>
              </details>
            )}
          </article>
        </section>
      </main>
    </div>
  )
}

export function App({ model = configuredModel }: { model?: string } = {}) {
  return (
    <MultimodalProvider language="zh-CN">
      <TodoAiDemo model={model} />
    </MultimodalProvider>
  )
}
