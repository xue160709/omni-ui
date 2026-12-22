import { interactionId, type InteractionStorage } from "./operations"

export type TaskValue = string | number | boolean
export interface TaskField {
  entityId: string
  field: string
}
export interface TaskChange extends TaskField { value: TaskValue }
export interface FieldSnapshot { value: TaskValue; version: string | number }
export type TaskRelation = "new" | "answer" | "revise" | "repeat" | "continue" | "resume" | "undo" | "redo"
export interface TaskDraft extends TaskField {
  value?: TaskValue
  /** Frozen candidate ids for ordinal answers. */
  choices?: string[]
}
export interface DialogueTask {
  id: string
  revision: number
  status: "active" | "suspended" | "completed" | "abandoned"
  draft: TaskDraft
  relation: TaskRelation
  turnId: string
  parentTurnId?: string
  confirmationRequired?: boolean
  expected?: FieldSnapshot
  updatedAt: number
}
export interface TaskEffect {
  id: string
  change: TaskChange
  before: FieldSnapshot
  after: FieldSnapshot
}
export interface TaskPlan {
  taskId: string
  revision: number
  turnId: string
  relation: TaskRelation
  change: TaskChange
  expected: FieldSnapshot
  effectId?: string
}
export type TaskIntent =
  | { kind: "new" | "answer" | "revise" | "repeat" | "continue"; draft: Partial<TaskDraft>; confirm?: boolean }
  | { kind: "suspend" | "detour" | "resume" | "cancel" | "undo" | "redo"; index?: number }
export interface TaskOptions {
  scope: string
  read: (field: TaskField) => FieldSnapshot | undefined
  /** Optional, only for application-approved, non-sensitive drafts and effects. */
  storage?: InteractionStorage
  validate?: (draft: TaskDraft) => boolean
  onStorageError?: (error: unknown) => void
  now?: () => number
  contextMs?: number
  /** Keep compound snapshots in sync with a verified reversal's fresh field version. */
  rebaseEffect?: (effect: TaskEffect, field: TaskField, prior: FieldSnapshot, actual: FieldSnapshot) => TaskEffect
}
export type TaskStep =
  | { kind: "dispatch"; plan: TaskPlan; confirm: boolean }
  | { kind: "question"; draft: TaskDraft }
  | { kind: "message"; text: string }

const message = (text: string): TaskStep => ({ kind: "message", text })
const same = (a: TaskField, b: TaskField) => a.entityId === b.entityId && a.field === b.field
const matches = (actual: FieldSnapshot | undefined, expected: FieldSnapshot) =>
  actual && actual.version === expected.version && actual.value === expected.value

export function taskControl(input: string): TaskIntent | undefined {
  const text = input.trim().replace(/[。！!]+$/, "")
  if (/^(等一下|等一等|先等等|先停一下|暂停|暂停一下|pause)$/i.test(text)) return { kind: "suspend" }
  if (/^(停|停止|停止执行|算了|取消|不要了|别执行了|不用了|取消操作|stop|cancel)$/i.test(text)) return { kind: "cancel" }
  if (/^(?:算了[，,]?)?(?:把)?(?:前一个|上一项|上一个|上一步)(?:也)?(?:恢复|撤销|还原)$/.test(text)) return { kind: "undo" }
  if (/^(撤销|撤回|还原|恢复到之前的样子|恢复上一步|undo)(上一步|上一个|刚才的|刚才那个|最后一个|最后一步|前一个|这一步|操作)?$/i.test(text)) return { kind: "undo" }
  if (/^(重做|重新执行上一步|恢复撤销|redo)$/i.test(text)) return { kind: "redo" }
  const resume = /^(?:恢复任务|继续(?:刚才的|之前的|上次的|操作)?|resume)(?:第([一二三四五六七八九]|\d+)个)?$/i.exec(text)
  if (resume) return { kind: "resume", index: resume[1] ? (Number(resume[1]) || "零一二三四五六七八九".indexOf(resume[1])) - 1 : undefined }
}

/** No executor or approval is persisted. Every returned plan must pass dispatch again. */
export class TaskSession {
  private current?: DialogueTask
  private paused: DialogueTask[] = []
  private past: TaskEffect[] = []
  private future: TaskEffect[] = []
  private waiting = new Map<string, TaskPlan>()
  private received = new Set<string>()
  private key: string
  private now: () => number
  constructor(private readonly options: TaskOptions) {
    if (!options.scope.trim()) throw new Error("Task scope is required")
    this.key = "omni.tasks.v1." + options.scope
    this.now = options.now ?? Date.now
    if (!options.storage || !options.validate) return
    try {
      const saved = JSON.parse(options.storage.getItem(this.key) ?? "null")
      if (!saved || saved.scope !== options.scope) return
      // Treat each row independently. One malformed entry must not hide other drafts.
      const rows = (value: unknown): unknown[] => Array.isArray(value) ? value : []
      const text = (value: unknown) => typeof value === "string" && value.length > 0
      const scalar = (v: unknown) => typeof v === "string" || typeof v === "boolean" || Number.isFinite(v)
      const field = (v?: FieldSnapshot) => v && scalar(v.value) && (text(v.version) || Number.isFinite(v.version))
      const draft = (d?: TaskDraft) => {
        if (!d || typeof d.entityId !== "string" || typeof d.field !== "string" ||
            (d.value !== undefined && !scalar(d.value)) ||
            (d.choices !== undefined && !(Array.isArray(d.choices) && d.choices.every(text)))) return false
        try { return options.validate!(d) } catch (error) { options.onStorageError?.(error); return false }
      }
      const relation = (v: string) => ["new", "answer", "revise", "repeat", "continue", "resume", "undo", "redo"].includes(v)
      const change = (v: TaskChange) => draft(v) && text(v.entityId) && text(v.field) && scalar(v.value)
      for (const pair of rows(saved.waiting)) {
        if (!Array.isArray(pair) || pair.length !== 2) continue
        const [id, plan] = pair
        if (text(id) && text(plan?.taskId) && text(plan.turnId) && relation(plan.relation) &&
            Number.isSafeInteger(plan.revision) && change(plan.change) && field(plan.expected) &&
            draft({ ...plan.change, value: plan.expected.value })) this.waiting.set(id, plan)
      }
      const valid = (value: unknown): value is DialogueTask => {
        const t = value as DialogueTask
        return text(t?.id) && text(t.turnId) && Number.isFinite(t.updatedAt) && relation(t.relation) &&
          Number.isSafeInteger(t.revision) && draft(t.draft) && (!t.expected || !!field(t.expected))
      }
      this.paused = rows(saved.paused).filter(valid).filter(t => t.status === "suspended")
      if (valid(saved.current)) {
        if (saved.current.status === "completed") this.current = saved.current
        else if (saved.current.status === "active" && !this.pendingPlans.some(([, p]) => p.turnId === saved.current.turnId) && !["undo", "redo"].includes(saved.current.relation)) this.paused.unshift({ ...saved.current, status: "suspended" })
      }
      const effect = (value: unknown): value is TaskEffect => {
        const e = value as TaskEffect
        return text(e?.id) && change(e.change) && !!field(e.before) && !!field(e.after) &&
          draft({ ...e.change, value: e.before.value }) && e.change.value === e.after.value
      }
      this.past = rows(saved.past).filter(effect)
      this.future = rows(saved.future).filter(effect)
    } catch (error) { options.onStorageError?.(error) }
  }

  get active() {
    const t = this.current
    if (t && t.status !== "abandoned" && this.now() - t.updatedAt <= (this.options.contextMs ?? 120000)) return t
    return undefined
  }
  get suspended(): readonly DialogueTask[] { return this.paused }
  clearHistory() {
    this.past = []
    this.future = []
    this.dismiss()
  }
  get canUndo() { return this.past.length > 0 }
  get canRedo() { return this.future.length > 0 }
  get pendingPlans() { return Array.from(this.waiting.entries()) }
  track(requestId: string, plan: TaskPlan) {
    this.waiting.set(requestId, plan)
    this.save()
  }
  settle(requestId: string, after?: FieldSnapshot, effectId?: string) {
    const plan = this.waiting.get(requestId)
    if (!plan) return false
    this.waiting.delete(requestId)
    const applied = after && this.commit(plan, after, effectId ?? requestId)
    if (!applied && this.isCurrent(plan)) this.dismiss()
    this.save()
    return !!applied
  }

  dismiss() {
    if (this.current) this.current = { ...this.current, status: "abandoned" }
    this.save()
  }

  private save() {
    if (!this.options.storage || !this.options.validate) return
    try {
      this.options.storage.setItem(this.key, JSON.stringify({ scope: this.options.scope,
        current: this.current, paused: this.paused, waiting: this.pendingPlans, past: this.past, future: this.future }))
    } catch (error) { this.options.onStorageError?.(error) }
  }

  private start(draft: TaskDraft, relation: TaskRelation, turnId: string, parent?: DialogueTask, confirmationRequired = false) {
    this.current = {
      id: parent?.status === "active" || parent?.status === "suspended" ? parent.id : interactionId(),
      revision: (parent?.revision ?? 0) + 1, status: "active", draft, relation, turnId,
      parentTurnId: parent?.turnId, updatedAt: this.now(), confirmationRequired,
      expected: draft.entityId && draft.field ? this.options.read(draft) : undefined,
    }
    this.save()
    return this.current
  }

  step(intent: TaskIntent, turnId = interactionId()): TaskStep {
    const previous = this.active
    switch (intent.kind) {
      case "suspend":
      case "detour": {
        if (previous?.status !== "active") return message(this.paused.length ? "任务已暂停。" : "没有正在进行的任务。")
        if (previous.relation === "undo" || previous.relation === "redo") {
          this.dismiss()
          return message("已停止，历史记录仍可用于撤销或重做。")
        }
        this.paused.unshift({ ...previous, status: "suspended" })
        this.current = undefined
        this.save()
        return message("已暂停，随时可以说“继续刚才的”。")
      }
      case "cancel": {
        if (this.active) this.dismiss()
        else if (this.paused.length === 1) this.paused.pop()
        else if (this.paused.length > 1) return message("有多个暂停的任务，请先选择要继续的任务。")
        this.save()
        return message("已停止后续步骤。已完成的修改可用“撤销”恢复。")
      }
      case "resume": {
        if (!this.paused.length && previous?.status === "completed" && intent.index === undefined) {
          const draft = previous.draft
          return message(draft.value !== undefined && this.options.read(draft)?.value === draft.value
            ? "之前的修改已生效，无需再次执行。" : "之前的操作已结束，对象已变化，请重新指定修改。")
        }
        if (!this.paused.length) return message("没有可继续的任务。")
        if (intent.index === undefined && this.paused.length > 1) return message("有多个暂停的任务，请说“继续第一个”或指定序号。")
        const index = intent.index ?? 0
        const restored = this.paused[index]
        if (!restored) return message("找不到这个暂停的任务。")
        if (previous?.status === "active") return message("请先暂停或取消当前任务。")
        if (restored.draft.entityId && restored.draft.field && !this.options.read(restored.draft)) {
          return message("原对象已不存在，草稿已保留，请重新选择。")
        }
        this.paused.splice(index, 1)
        return this.propose(restored.draft, "resume", turnId, restored, true)
      }
      case "undo":
      case "redo": {
        const undo = intent.kind === "undo"
        const effect = (undo ? this.past : this.future).at(-1)
        if (!effect) return message(undo ? "没有可撤销的修改。" : "没有可重做的修改。")
        const change = { ...effect.change, value: (undo ? effect.before : effect.after).value }
        const expected = undo ? effect.after : effect.before
        if (!matches(this.options.read(change), expected)) return message("对象已变化或不存在，无法安全恢复，未覆盖现有内容。")
        const task = this.start(change, intent.kind, turnId)
        return { kind: "dispatch", plan: { taskId: task.id, revision: task.revision, turnId, change,
          expected, relation: intent.kind, effectId: effect.id }, confirm: false }
      }
    }
    if (!("draft" in intent)) return message("请重新说明要进行的操作。")
    const parent = intent.kind === "new" ? undefined : previous
    if (!parent && intent.kind !== "new") return message("请重新指定要修改的对象和内容。")
    if (intent.kind === "answer" && parent?.status !== "active") return message("该问题已结束，请重新指定任务。")
    const base = parent?.draft
    const draft: TaskDraft = { entityId: "", field: "", ...base, ...intent.draft }
    if (draft.entityId) delete draft.choices
    // Never carry a value into a different field, or an object into an unresolved repeat.
    if (base && draft.field !== base.field && intent.draft.value === undefined) delete draft.value
    if (intent.kind === "repeat" && !intent.draft.entityId) draft.entityId = ""
    if (this.options.validate && !this.options.validate(draft)) return message("无法识别这项修改。")
    return this.propose(draft, intent.kind, turnId, parent, !!intent.confirm)
  }

  private propose(draft: TaskDraft, relation: TaskRelation, turnId: string, parent?: DialogueTask, confirm = false): TaskStep {
    confirm ||= parent?.status === "active" && !!parent.confirmationRequired
    const task = this.start(draft, relation, turnId, parent, confirm)
    if (this.pendingPlans.some(([, p]) => p.change.entityId === draft.entityId || p.taskId === task.id)) {
      this.step({ kind: "suspend" })
      return message("上一次操作仍在核实，修改已暂存。结果明确后请说“继续”。")
    }
    if (!draft.entityId || !draft.field || draft.value === undefined) return { kind: "question", draft }
    if (!task.expected) {
      this.dismiss()
      return message("原对象已不存在，请重新选择。")
    }
    if (relation === "revise" && parent?.status === "completed" && parent.draft.entityId !== draft.entityId) {
      const last = this.past.at(-1)
      this.step({ kind: "suspend" })
      return message(last && same(last.change, parent.draft) && matches(this.options.read(last.change), last.after)
        ? "原对象已修改，新目标已暂存。可先撤销原修改，再说“继续”确认新目标。"
        : "新目标已暂存。请核实原对象的状态，再说“继续”确认新目标。")
    }
    if (task.expected.value === draft.value) {
      this.current = { ...task, status: "completed" }
      this.save()
      return message(relation === "resume" ? "已恢复上下文，之前的修改已生效，无需再次执行。" : "已是这个状态，无需重复修改。")
    }
    const conflict = parent && same(parent.draft, draft) && parent.expected && !matches(task.expected, parent.expected)
    const change = { entityId: draft.entityId, field: draft.field, value: draft.value }
    if (conflict) { task.confirmationRequired = true; this.save() }
    return { kind: "dispatch", confirm: !!(confirm || conflict),
      plan: { taskId: task.id, revision: task.revision, turnId, relation, change, expected: task.expected } }
  }

  isCurrent(plan: TaskPlan) {
    return this.current?.status === "active" && this.current.id === plan.taskId &&
      this.current.turnId === plan.turnId && this.current.revision === plan.revision
  }

  /** Import a verified effect from another authorized entry point (e.g. an assistant action). */
  record(effect: TaskEffect, turnId = interactionId()) {
    if (this.options.validate && (!this.options.validate(effect.change) ||
      !this.options.validate({ ...effect.change, value: effect.before.value }))) return false
    if (this.received.has(turnId) || effect.before.value === effect.after.value ||
        effect.after.value !== effect.change.value || this.past.concat(this.future).some(e => e.id === effect.id)) return false
    const task = this.start(effect.change, "new", turnId)
    return this.commit({ taskId: task.id, revision: task.revision, turnId,
      relation: "new", expected: effect.before, change: effect.change }, effect.after, effect.id)
  }

  /** Only call with a verified business receipt. A late result cannot reclaim the foreground. */
  commit(plan: TaskPlan, after: FieldSnapshot, effectId = interactionId()) {
    if (this.received.has(plan.turnId) || after.value !== plan.change.value) return false
    if (plan.relation === "undo" || plan.relation === "redo") {
      const undo = plan.relation === "undo"
      const source = undo ? this.past : this.future
      const dest = undo ? this.future : this.past
      const index = source.findIndex(e => e.id === plan.effectId)
      if (index < 0) return false
      const [effect] = source.splice(index, 1)
      dest.push(undo ? { ...effect, before: after } : { ...effect, after })
      if (this.options.rebaseEffect) {
        const prior = undo ? effect.before : effect.after
        for (let i = 0; i < source.length; i++) {
          source[i] = this.options.rebaseEffect(source[i], plan.change, prior, after)
        }
      }
      const earlier = [...source].reverse().find(e => same(e.change, plan.change))
      if (earlier) {
        const snapshot = undo ? earlier.after : earlier.before
        if (snapshot.value === after.value && snapshot.version === (undo ? effect.before : effect.after).version) {
          if (undo) earlier.after = after
          else earlier.before = after
        }
      }
    } else {
      if (this.past.concat(this.future).some(e => e.id === effectId)) return false
      this.past.push({ id: effectId, change: plan.change, before: plan.expected, after })
      this.past = this.past.slice(-100)
      this.future = []
    }
    this.received.add(plan.turnId)
    if (this.received.size > 200) this.received.delete([...this.received][0])
    if (this.isCurrent(plan)) this.current = { ...this.current!, expected: after, status: "completed" }
    this.save()
    return true
  }
}
