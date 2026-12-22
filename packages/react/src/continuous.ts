import * as React from "react"
import {
  needsConfirmation, TaskSession, taskControl, createSnapshotAnchor, buildFusionContext, type TaskOptions, type TaskPlan, type TaskIntent,
  type InteractionSnapshot, type DispatchResult, type TaskDraft, type VoiceInput,
  type FieldSnapshot, type ActionExecutionResult, type OperationLedger, type OperationRecord,
} from "@xue160709/omni-ui-core/advanced"
import { stampResolutionProvenance } from "./runtime-dispatch"
import { isStaleVoice, useInteractionApi } from "./runtime"

export type TaskInterpretation = TaskIntent | { kind: "reply"; text: string; detour?: boolean }
export interface ContinuousOptions extends TaskOptions {
  operations?: OperationLedger
  interpret: (text: string, session: TaskSession, snapshot: InteractionSnapshot, voice?: VoiceInput) => TaskInterpretation | undefined
  question: (draft: TaskDraft) => string
  describe: (plan: TaskPlan) => string
  /** Only trusted local mappings. Model suggestions must use the assistant policy path. */
  resolve: (plan: TaskPlan, snapshot: InteractionSnapshot) => {
    actionId: string; targetId: string; params: Record<string, unknown>
  } | undefined
  receipt?: (plan: TaskPlan, result?: ActionExecutionResult) => FieldSnapshot | undefined
  stopPlayback?: () => void
  onSettled?: (record: Readonly<OperationRecord>, effectRecorded: boolean) => void
}

type Attempt = { plan: TaskPlan; sessionId?: string; prompt?: string; running?: boolean; expiresAt?: number }

/** Opt-in structured local actions. All effects go through the provider's ordinary dispatch and confirmation. */
export function useContinuousInteraction(options: ContinuousOptions) {
  const api = useInteractionApi()
  const ledger = options.operations ?? api.operations
  // In-flight callbacks may outlive the page. Never read an unrelated account's state.
  const latest = React.useMemo(() => ({ current: options }), [options.scope, options.storage])
  React.useLayoutEffect(() => { latest.current = options }, [latest, options])
  const session = React.useMemo(() => new TaskSession({
    scope: options.scope, storage: options.storage,
    read: field => latest.current.read(field),
    now: () => latest.current.now?.() ?? Date.now(),
    get contextMs() { return latest.current.contextMs },
    get validate() { return latest.current.validate },
    get rebaseEffect() { return latest.current.rebaseEffect },
    get onStorageError() { return latest.current.onStorageError },
  }), [latest])
  const attempt = React.useRef<Attempt | undefined>(undefined)
  const [revision, refresh] = React.useReducer((n: number) => n + 1, 0)
  const seen = React.useRef(new Set<string>())
  const cancelTurn = api.cancelTurn
  const retire = React.useCallback(() => {
    const current = attempt.current
    attempt.current = undefined
    if (current) cancelTurn(current.plan.turnId, "task interrupted")
  }, [cancelTurn])

  React.useLayoutEffect(() => {
    seen.current.clear()
    return retire
  }, [retire, session])

  const settle = React.useCallback(() => {
    if (!ledger) return
    const unfinished = new Set(ledger.pending().map(op => op.requestId))
    for (const [id, plan] of session.pendingPlans) {
      const op = ledger.get(id) ?? ledger.settledReceipt(id)
      if (!op || op.turnId !== plan.turnId || unfinished.has(id)) continue
      const actual = op.status === "succeeded" ? latest.current.read(plan.change) : undefined
      const owned = actual && actual.version === op.fieldVersion && actual.version !== plan.expected.version
      const effect = session.settle(id, owned ? actual : undefined, op.effectId)
      refresh()
      latest.current.onSettled?.(op, effect)
    }
  }, [session, ledger])

  React.useEffect(() => {
    if (!ledger) return
    const off = ledger.subscribe(settle)
    settle()
    return off
  }, [session, settle, ledger])

  const finish = (item: Attempt, result?: DispatchResult, error?: string) => {
    const plan = item.plan
    const current = attempt.current === item
    if (current) attempt.current = undefined
    if (result?.status === "committed") {
      const op = result.requestId ? ledger?.get(result.requestId) : undefined
      const actual = latest.current.receipt?.(plan, result.execution) ?? latest.current.read(plan.change)
      if (op && op.version >= 0 && (!actual || actual.version !== op.fieldVersion || actual.version === plan.expected.version)) {
        if (session.isCurrent(plan)) session.dismiss()
        refresh()
        return "操作已完成，无法核实修改版本，不能撤销。"
      }
      if (actual && session.commit(plan, actual, result.execution?.status === "changed" ? result.execution.effectId : undefined)) {
        refresh()
        return (plan.relation === "undo" ? "已撤销，" : plan.relation === "redo" ? "已重做，" : "已") + latest.current.describe(plan) + "。"
      }
      return "操作已提交，结果尚未核实。"
    }
    if (result?.error?.code === "partial_effect") {
      if (session.isCurrent(plan)) session.dismiss()
      refresh()
      return result.error.message
    }
    if (result?.status === "pending" || result?.status === "unverified" ||
        (result?.requestId && ledger?.get(result.requestId)?.status === "reconciling")) {
      if (result.requestId && ledger) {
        session.track(result.requestId, plan)
        settle()
        refresh()
      }
      return "正在核实操作结果，请勿重复提交。"
    }
    if (current && session.isCurrent(plan)) session.dismiss()
    if (current) refresh()
    return result?.status === "noop" ? "无需重复修改。" : error ?? result?.error?.message ?? "本次修改未执行。"
  }

  const interrupt = React.useCallback(() => {
    latest.current.stopPlayback?.()
    retire()
    session.dismiss()
    refresh()
  }, [latest, session, retire])

  const submit = async (input: string | VoiceInput): Promise<string | undefined> => {
    const text = (typeof input === "string" ? input : input.text).trim()
    const voice = typeof input === "string" ? undefined : input
    if (voice) {
      if (isStaleVoice(voice, api.getSnapshot())) return "页面或目标已变化，请重新选择目标。"
      options.stopPlayback?.()
      if (voice.kind === "partial") {
        const current = attempt.current
        const status = current && api.getTurn(current.plan.turnId)?.status
        // Stop only interruptible work. A preview never approves, writes or cancels an issued request.
        if (current && (status === "validating" || status === "ready")) {
          retire()
          session.step({ kind: "suspend" })
          refresh()
        }
        return ""
      }
      if (/^(停|stop)[。！!]?$/i.test(text) && options.stopPlayback) {
        return "已停止播放。如需取消操作，请说“取消操作”。"
      }
      const key = JSON.stringify([voice.sessionId, voice.endedAt ?? voice.receivedAt, text])
      if (seen.current.has(key)) return ""
      seen.current.add(key)
      if (seen.current.size > 100) seen.current.delete([...seen.current][0])
      if ((voice.confidence !== undefined && (!Number.isFinite(voice.confidence) || voice.confidence < .6 || voice.confidence > 1)) ||
          voice.nBest?.some(alt => alt.text !== text && (alt.confidence ?? 0) >= (voice.confidence ?? 1) - .12)) {
        if (attempt.current) {
          const status = api.getTurn(attempt.current.plan.turnId)?.status
          if (status !== "executing" && status !== "verifying") {
            retire()
            session.step({ kind: "suspend" })
            refresh()
          }
        }
        return "没有听清，请重新说明。"
      }
    }
    const pending = attempt.current
    if (pending?.prompt && /^(确认执行|确认|确定|confirm)$/i.test(text)) {
      if (pending.running) return ""
      if (voice) {
        const command = api.getTurn(pending.plan.turnId)?.pendingCommand
        const spec = command?.kind === "domain" ? api.getSnapshot().actionSpecs[command.actionId] : undefined
        if (!spec || spec.risk === "high" || spec.voiceCallable === false || !voice.sessionId || pending.sessionId !== voice.sessionId) {
          return "请用文字或按钮确认这项操作。"
        }
      }
      const plan = pending.plan
      const actual = options.read(plan.change)
      if (!session.isCurrent(plan) || !actual || actual.version !== plan.expected.version ||
          actual.value !== plan.expected.value || (pending.expiresAt ?? 0) <= Date.now()) {
        interrupt()
        return "确认已过期或对象已变化，请重新发起。"
      }
      pending.running = true
      try { return finish(pending, await api.confirmTurn(plan.turnId, { confirmedBy: voice ? "voice" : "text" })) }
      catch (error) { return finish(pending, undefined, String(error)) }
    }
    const snapshot = api.getSnapshot()
    const focus = voice && buildFusionContext({ turnId: "preview", resolutionRevision: 0,
      input: voice, snapshot, anchor: createSnapshotAnchor(snapshot) }).focus
    const intent = taskControl(text) ?? options.interpret(text, session,
      focus ? { ...snapshot, unifiedFocus: focus } : snapshot, voice)
    if (intent?.kind === "cancel" && !pending && session.pendingPlans.length && ledger) {
      const waiting = session.pendingPlans
      if (waiting.length > 1) return "有多项操作正在执行，请指定要停止的操作。"
      const [id] = waiting[0]
      void ledger.cancel(id)
      return "已请求停止，正在核实操作结果。"
    }
    if (!intent && !pending) return undefined
    const previous = pending && api.getTurn(pending.plan.turnId)
    if (pending && (intent?.kind === "suspend" || (intent?.kind === "reply" && intent.detour)) &&
        (previous?.status === "executing" || previous?.status === "verifying")) {
      attempt.current = undefined
      session.step({ kind: "suspend" })
      refresh()
      return "对话已暂停，已提交的操作仍在处理。"
    }
    retire()
    refresh()
    if (!intent) {
      session.dismiss()
      return undefined
    }
    if (intent.kind === "reply") {
      if (intent.detour) session.step({ kind: "detour" })
      else if (pending) session.dismiss()
      return intent.text
    }
    if (intent.kind === "revise" && session.pendingPlans.length && ledger) {
      for (const [id, plan] of session.pendingPlans) {
        if (plan.turnId === session.active?.turnId && ledger.get(id)?.cancelRequestedAt === undefined) void ledger.cancel(id)
      }
    }
    const step = session.step(intent)
    if (intent.kind === "cancel" && previous && ["executing", "verifying"].includes(previous.status)) {
      return "已请求停止，正在核实操作结果。"
    }
    if (step.kind === "message") {
      if (intent.kind === "resume" && session.suspended.length > 1) {
        return step.text + session.suspended.map((t, i) => " " + (i + 1) + ". " + options.question(t.draft)).join("")
      }
      return step.text
    }
    if (step.kind === "question") return options.question(step.draft)
    const plan = step.plan
    const target = options.resolve(plan, snapshot)
    if (!target) { session.dismiss(); return "无法重新定位原对象，请重新选择。" }
    const spec = snapshot.actionSpecs[target.actionId]
    if (!spec || (voice && spec.voiceCallable === false)) { session.dismiss(); return "当前输入不能执行此操作。" }
    const item: Attempt = { plan, sessionId: voice?.sessionId }
    attempt.current = item
    try {
      const resolution = stampResolutionProvenance({
        ...target, utterance: text, status: "resolved", confidence: 1, resolverId: "task.local",
      }, snapshot, { turnId: plan.turnId, modality: voice ? "voice" : "text" })
      const result = await api.dispatchResolution(resolution, {
        forceConfirmation: step.confirm || needsConfirmation(spec),
      })
      if (result.pendingCommand && attempt.current === item) {
        item.prompt = "请确认是否" + latest.current.describe(plan) + "？"
        item.expiresAt = api.getTurn(plan.turnId)?.expiresAt
        refresh()
        return item.prompt
      }
      if (result.validation && !result.validation.ok && result.validation.code === "conflict_locked") {
        if (session.isCurrent(plan)) session.step({ kind: "suspend" })
        if (attempt.current === item) attempt.current = undefined
        refresh()
        return "上一次操作仍在核实，修改已暂存。结果明确后请说“继续”。"
      }
      return finish(item, result.dispatch, result.error)
    } catch (error) { return finish(item, undefined, String(error)) }
  }

  const expiresAt = attempt.current?.expiresAt
  React.useEffect(() => {
    if (!expiresAt) return
    const timer = setTimeout(() => {
      if (attempt.current?.expiresAt === expiresAt && !attempt.current.running) interrupt()
    }, Math.max(0, expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [expiresAt, interrupt, revision])

  return { session, submit, interrupt, prompt: attempt.current?.prompt }
}
