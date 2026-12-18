import {
  type TaskPlan, type ContinuousOptions, type TaskValue, type TaskDraft, type TaskField, type FieldSnapshot,
  type InteractionSnapshot, type TaskInterpretation, type TaskSession,
} from "@xue160709/omni-ui-react"

import { entries, membership, rebaseMembership, validMembership } from "./todo-history"

export type EditableField = "completed" | "due" | "priority"
export interface EditableTodo {
  id: string
  title: string
  completed: boolean
  due: string
  priority: string
  revisions?: Partial<Record<EditableField, string>>
}

export const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const
export const dueValues = ["今天", "明天", "本周", ...weekdays] as const
const priorities: Record<string, string> = { 高: "high", 中: "medium", 低: "low" }
const fields = ["due", "priority", "completed"]
const datePattern = dueValues.join("|")
const ordinal = /^第([一二两三四五六七八九十]|[1-9]\d*)(?:个|项|条)?(?:任务|待办)?$/
const shortDate = /^(?:改成|改到|换成|设成|调到)?(今天|明天|周[一二三四五六日]|本周)$/

function valid(draft: TaskDraft) {
  if (draft.field === "membership") return validMembership(draft)
  if (typeof draft.entityId !== "string" || !fields.includes(draft.field)) return false
  if (draft.choices && (!Array.isArray(draft.choices) || !draft.choices.every(id => typeof id === "string"))) return false
  if (draft.value === undefined) return true
  if (draft.field === "completed") return typeof draft.value === "boolean"
  if (draft.field === "due") return dueValues.some(due => due === draft.value)
  return Object.values(priorities).includes(String(draft.value))
}

export function readTodoField(todos: EditableTodo[], field: TaskField): FieldSnapshot | undefined {
  if (field.field === "membership") return membership(todos, field)
  const todo = todos.find(t => t.id === field.entityId)
  if (!todo || !fields.includes(field.field)) return
  const key = field.field as EditableField
  return { value: todo[key], version: todo.revisions?.[key] ?? 0 }
}

function describeValue(field: string, value: TaskValue) {
  if (field === "completed") return value ? "标记为完成" : "恢复为未完成"
  if (field === "priority") return "设为" + ({ high: "高", medium: "中", low: "低" }[String(value)] ?? value) + "优先级"
  return "改到" + value
}

function target(text: string, todos: EditableTodo[], snapshot: InteractionSnapshot, choices?: string[]) {
  const index = ordinal.exec(text)?.[1]
  if (index) {
    const position = Number(index) || "零一二三四五六七八九十".indexOf(index.replace("两", "二"))
    if (choices) return choices[position - 1]
    const visible = snapshot.visibleObjects.filter(o => o.entity?.type === "todo" && o.source !== "registered_object")
    const ids = [...new Set(visible.map(o => o.entity!.id))]
    return ids.length ? ids[position - 1] : todos[position - 1]?.id
  }
  if (/^(这个|这项|它|这条)(任务|待办)?$/.test(text)) {
    const focus = snapshot.unifiedFocus.semanticFocus
    if (!focus || !["gui", "programmatic", "gaze", "gesture"].includes(focus.source) || (focus.expiresAt ?? focus.timestamp + 15000) <= Date.now() || focus.confidence < .6) return
    const entity = snapshot.visibleObjects.find(o => o.id === focus.objectId)?.entity
    if (entity?.type !== "todo") return
    const selected = snapshot.visibleObjects.filter(o => o.entity?.type === "todo" &&
      snapshot.unifiedFocus.selectedObjectIds.includes(o.id))
    if (selected.some(o => o.entity?.id !== entity.id)) return
    return entity.id
  }
  if (!text) return
  const candidates = todos.filter(t => t.title === text || t.title === "写" + text)
  return candidates.length === 1 ? candidates[0].id : undefined
}

function interpret(todos: EditableTodo[], input: string, session: TaskSession, snapshot: InteractionSnapshot): TaskInterpretation | undefined {
  const text = input.trim().replace(/[。！!]+$/, "").replace(/\s+/g, "").replace(/星期([一二三四五六日])/g, "周$1")
  const active = session.active?.draft.field === "membership" ? undefined : session.active
  const draft = active?.draft
  const ids = todos.map(todo => todo.id)
  const askTarget = (field: string, value?: TaskValue, confirm = false): TaskInterpretation =>
    ({ kind: "new", draft: { field, value, choices: ids }, confirm })
  const namesOnly = /[，,？?]只(?:说|列出|列)(?:名字|名称|标题)$/.test(text)
  const query = /^(?:先)?(?:查一下|查下|看看|看一下|查查)?(今天|明天|周[一二三四五六日]|本周)(?:还有|有)?(?:哪些|什么|啥)?(?:未完成的|没完成的)?(?:任务|待办|安排|日程)(?:还没完成|没完成|未完成)?[？?]?$/.exec(
    namesOnly ? text.split(/[，,？?]/)[0] : text)

  if (query) {
    const list = todos.filter(t => t.due === query[1] && !t.completed)
    const detour = active?.status === "active"
    if (namesOnly && list.length) return { kind: "reply", detour, text: list.map(t => t.title).join("、") }
    return { kind: "reply", detour, text: query[1] + (list.length
      ? "待办有" + list.map(t => "「" + t.title + "」").join("、") + "。" : "没有未完成的待办。") +
      (detour ? "已暂停之前的任务，说“继续”可恢复。" : "") }
  }
  if (/^(?:确认执行|确认|确定)$/.test(text)) return { kind: "reply", text: "没有可确认的修改。" }
  if (/^(?:不要|不用|别|先别|不想|我不想).*(?:完成|修改|删除|改到|改成)/.test(text)) return { kind: "cancel" }

  const correction = /^(?:不对|错了|改错了|不是这个)[，,、]?(?:应该)?(?:是|换成)?/.exec(text)
  const clean = text.slice(correction?.[0].length ?? 0)
  if (/^(?:剩下的|剩下几个|其他的|另外两个)也/.test(clean)) {
    return { kind: "reply", text: "请逐项指定要修改的待办，避免改错范围。" }
  }
  const repeat = /^(.+?)(?:也一样|也这样|也这么做|也照做)$/.exec(clean)
  if (repeat) {
    if (!draft || draft.value === undefined) return { kind: "reply", text: "请先说明要复用的修改。" }
    const id = target(repeat[1], todos, snapshot)
    return { kind: "repeat", draft: { entityId: id ?? "", choices: id ? undefined : ids } }
  }
  if (draft && (correction || !draft.entityId)) {
    const id = target(clean, todos, snapshot, draft.choices)
    if (id && (!draft.choices || draft.choices.includes(id))) {
      return { kind: correction ? "revise" : "answer", draft: { entityId: id }, confirm: !!correction }
    }
    if (ordinal.test(clean)) return { kind: "reply", text: "这个序号没有对应的待办，请重新选择。" }
  }
  const date = shortDate.exec(clean)
  const priority = /^(?:改成|换成|设为|设成)?([高中低])优先级$/.exec(clean)
  if (date || priority) {
    const field = date ? "due" : "priority"
    const value = date?.[1] ?? priorities[priority![1]]
    if (!draft) return askTarget(field, value)
    const kind = draft.value === undefined && active.status === "active" ? "answer" : correction ? "revise" : "continue"
    return { kind, draft: { field, value }, confirm: !!correction && active.status === "active" }
  }
  if (/^(?:再|往后|再往后)(?:推迟|推|延后)?一天$/.test(clean)) {
    const todo = todos.find(t => t.id === draft?.entityId)
    const nextDay = todo?.due === "今天" ? "明天" : todo && /^周[一二三四五六]$/.test(todo.due)
      ? weekdays[weekdays.findIndex(day => day === todo.due) + 1] : undefined
    if (nextDay) return { kind: "continue", draft: { field: "due", value: nextDay } }
    return { kind: "reply", text: "请明确指定今天、明天、星期几或本周。" }
  }
  const prepare = /^(?:准备|先准备|打算)/.exec(clean)
  const command = clean.slice(prepare?.[0].length ?? 0)
  const change = new RegExp("^(?:把|将)?(.+?)(?:的日期|的截止日期|的优先级)?(?:改到|改成|调到|挪到|移到|设为|设置为|改为|标记为)(" +
    datePattern + "|[高中低]优先级|未完成|完成)$").exec(command)
  const complete = /^(完成|取消完成)(.+)$/.exec(command)
  const missing = /^(?:把)?(.+?)(?:改个日期|改期|改到|的日期改成)$/.exec(command) ?? /^修改(.+?)的日期$/.exec(command)
  if (!change && !complete && !missing) {
    if (correction) return { kind: "reply", text: "请说明正确的待办、日期或优先级。" }
    return
  }
  const name = change?.[1] ?? complete?.[2] ?? missing![1]
  const id = target(name, todos, snapshot)
  const raw = change?.[2] ?? complete?.[1]
  const field = raw?.endsWith("优先级") ? "priority" : raw?.endsWith("完成") ? "completed" : "due"
  const value = field === "priority" ? priorities[raw![0]] : field === "completed" ? raw === "完成" : raw
  if (!id) {
    if (/^(?:这个|这项|这条|它)(?:任务|待办)?$/.test(name)) return askTarget(field, value, !!prepare)
    if (ordinal.test(name) || todos.filter(t => t.title === name).length > 1) {
      return { kind: "reply", text: "无法唯一定位这项待办，请指定明确的名称或序号。" }
    }
    return
  }
  return { kind: correction && draft ? "revise" : "new", draft: { entityId: id, field, value },
    confirm: !!prepare || !!correction }
}

export function todoContinuity(getTodos: () => EditableTodo[], useModel = false, prepare?: (plan: TaskPlan) => string): ContinuousOptions {
  const title = (id: string) => getTodos().find(t => t.id === id)?.title ?? "原待办"
  return {
    scope: "demo-todo.local",
    storage: window.sessionStorage,
    validate: valid,
    rebaseEffect: rebaseMembership,
    read: field => readTodoField(getTodos(), field),
    interpret: (text, session, snapshot) => {
      const parsed = interpret(getTodos(), text, session, snapshot)
      // Preserve the existing configured model path for a standalone priority request.
      if (useModel && parsed?.kind === "new" && parsed.draft.field === "priority" &&
          !parsed.confirm && !session.active && parsed.draft.entityId) return
      return parsed
    },
    question: draft => draft.entityId && draft.value !== undefined ?
      "将「" + title(draft.entityId) + "」" + describeValue(draft.field, draft.value) :
      draft.entityId ? "「" + title(draft.entityId) + "」要改到哪天？可选今天、明天、星期几或本周。" :
      "要修改哪项待办？" + (draft.choices ?? []).map((id, i) => (i + 1) + ". " + title(id)).join("，"),
    describe: plan => {
      if (plan.change.field !== "membership") return "将「" + title(plan.change.entityId) + "」" + describeValue(plan.change.field, plan.change.value)
      const restoring = plan.change.value !== "[]"
      const rows = entries(restoring ? plan.change.value : plan.expected.value)
      return (restoring ? "恢复" : "移除") + rows.map(e => "「" + e.row.title + "」").join("、")
    },
    resolve: (plan, snapshot) => {
      const { change, expected } = plan
      if (change.field === "membership") {
        if (!snapshot.page || !prepare || !["undo", "redo"].includes(plan.relation)) return
        return { targetId: snapshot.page.id, actionId: "todo.history", params: { token: prepare(plan) } }
      }
      if (!valid(change)) return
      const target = snapshot.visibleObjects.find(o => o.entity?.type === "todo" &&
        o.entity.id === change.entityId && o.actions?.includes("todo.update"))
      if (!target) return
      return { targetId: target.id, actionId: "todo.update",
        params: { [change.field]: change.value, expectedVersion: expected.version } }
    },
    receipt: (_, result) => result?.status === "changed" ? result.data as FieldSnapshot : undefined,
  }
}
