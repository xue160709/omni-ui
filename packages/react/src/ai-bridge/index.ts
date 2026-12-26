import {
  cloneSerializableCommandParams,
  createSnapshotAnchor,
  deepFreeze,
  extractOrdinal,
  interactionId,
  isNegativeOrQuestion,
  splitReorderDestination,
  redactText,
  type InteractionSnapshot,
  type InteractionSubmitResult,
  type InteractionTurnStatus,
  type OperationLedger,
  type ResolvedInteraction,
  type SnapshotAnchor,
} from "@xue160709/omni-ui-core/advanced"
import * as React from "react"
import {
  buildTurnContext,
  createReceipt,
  detectProposalAmbiguity,
  isActiveOperationStatus,
  checkPolicy,
  receiptFromDispatchResult,
  receiptFromOperationRecord,
  receiptFromSubmitResult,
  summarizeTarget,
  toPlainRedactedRecord,
  validateProposalCandidate,
  type AiBridgeBeginInput,
  type AiBridgeContext,
  type AiBridgeOptions,
  type AiBridgePendingConfirmation,
  type AiBridgeReceipt,
  type AiBridgeReceiptStatus,
  type AiBridgeTargetSummary,
  type BuiltTurnContext,
} from "./internal"
import { useInteractionApi, useActiveInteractionTurn } from "../runtime"

export type {
  AiBridgeBeginInput,
  AiBridgeContext,
  AiBridgeOptions,
  AiBridgePendingConfirmation,
  AiBridgeProposal,
  AiBridgeSelectorProposal,
  AiBridgeReceipt,
  AiBridgeReceiptStatus,
  AiBridgeTargetSummary,
} from "./internal"

export type AiBridgeTurn = {
  readonly turnId: string
  readonly context: Readonly<AiBridgeContext>
  /** Accept a single untrusted action proposal. This consumes the turn even if validation fails. */
  propose: (candidate: unknown) => Promise<AiBridgeReceipt>
  cancel: (reason?: string) => void
}

export type AiBridgeApi = {
  /** Capture input, focus and the current scope before invoking a host-managed assistant. */
  begin: (input: AiBridgeBeginInput) => AiBridgeTurn
  pendingConfirmation: AiBridgePendingConfirmation | null
  /** Invoke only from the trusted confirmation UI for the displayed turn. */
  confirm: (turnId: string) => Promise<AiBridgeReceipt>
  cancel: (turnId?: string, reason?: string) => void
  /** Look up an operation started by this instance in its current provider. */
  getReceipt: (requestId: string) => AiBridgeReceipt | undefined
}

type TurnPhase = "open" | "proposing" | "awaiting_confirmation" | "confirming"
type TurnEnd = "completed" | "cancelled" | "superseded" | "expired"
type TurnToken = { readonly turnId: string; ended?: TurnEnd }
type ActiveTurn = {
  readonly token: TurnToken
  readonly turnId: string
  readonly utterance: string
  readonly anchor: SnapshotAnchor
  readonly ledger: OperationLedger | undefined
  phase: TurnPhase
  built?: BuiltTurnContext
  baselineResolution?: ResolvedInteraction
  previousTurnId?: string
  previousTurnRevision?: number
  resolution?: ResolvedInteraction
  pending?: AiBridgePendingConfirmation
  confirmedParams?: Readonly<Record<string, unknown>>
  pendingCreatedAt?: number
  pendingBinding?: { commandId: string; canonical: string }
  requestedApproval?: boolean
  boundView?: { voiceRevision: number | undefined; focusRevision: number; stateVersion: number }
  action?: string
  target?: AiBridgeTargetSummary
}
type OwnedOp = { readonly target?: AiBridgeTargetSummary; watching: boolean; receipt?: AiBridgeReceipt }

const DEFAULT_TTL_MS = 30_000
const MAX_OWNED_OPS = 100
const EXPIRED_REASON = "confirmation expired"
const SUPERSEDED_REASON = "superseded by a new bridge turn"
const CANCELLABLE_STATUSES = new Set<InteractionTurnStatus>([
  "created",
  "listening",
  "resolving",
  "needs_clarification",
  "awaiting_confirmation",
  "ready",
  "validating",
])
const ENDED_META: Record<TurnEnd, [AiBridgeReceiptStatus, string, string]> = {
  superseded: ["rejected", "turn_superseded", "该轮交互已被新轮次取代。"],
  cancelled: ["cancelled", "turn_cancelled", "该轮交互已取消。"],
  expired: ["rejected", "confirmation_expired", "确认已过期，请重新发起操作。"],
  completed: ["rejected", "turn_replayed", "该轮交互已处理，禁止重复提议或重放。"],
}

const isCancellable = (status: InteractionTurnStatus | undefined): boolean =>
  status !== undefined && CANCELLABLE_STATUSES.has(status)
const normalizeTtl = (v: number | undefined): number =>
  v === undefined ? DEFAULT_TTL_MS : typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0

// The provider publishes synchronously. React can still be rendering the previous turn.
function hasNewInput(turn: ActiveTurn, api: ReturnType<typeof useInteractionApi>): boolean {
  const current = api.getActiveTurn()
  return (
    api.lastResolution !== turn.baselineResolution ||
    (current !== undefined && current.id !== turn.previousTurnId) ||
    (turn.previousTurnId !== undefined &&
      turn.previousTurnRevision !== undefined &&
      api.getTurn(turn.previousTurnId)?.revision !== turn.previousTurnRevision)
  )
}

function collectCandidates(
  action: string,
  built: BuiltTurnContext,
  snap: InteractionSnapshot,
  targetId: string
): AiBridgeTargetSummary[] {
  const focused =
    snap.unifiedFocus.semanticFocus?.objectId ?? snap.unifiedFocus.inputFocus?.objectId ?? snap.focus?.objectId
  const seen = new Set<string>()
  const out: AiBridgeTargetSummary[] = []
  for (const id of [...(focused ? [focused] : []), targetId, ...built.exposedTargetsById.keys()]) {
    if (seen.has(id) || !built.exposedTargetsById.get(id)?.actions.includes(action)) continue
    seen.add(id)
    const s = summarizeTarget(built.exposedTargetsById.get(id), id)
    if (s) out.push(s)
    if (out.length >= 5) break
  }
  return out
}

/** Connect an application-owned assistant. Send only turn.context outside the trusted UI. */
export function useAiBridge(options: AiBridgeOptions = {}): AiBridgeApi {
  const runtime = useInteractionApi()
  const runtimeTurn = useActiveInteractionTurn()
  const ledger = runtime.operations
  const runtimeRef = React.useRef(runtime)
  runtimeRef.current = runtime
  const optionsRef = React.useRef(options)
  optionsRef.current = options
  const ledgerRef = React.useRef<OperationLedger | undefined>(ledger)
  ledgerRef.current = ledger
  const prevLedgerRef = React.useRef<OperationLedger | undefined>(ledger)
  const [prefix] = React.useState(() => `ai_bridge_${interactionId()}_`)
  const mountedRef = React.useRef(true)
  const activeTurnRef = React.useRef<ActiveTurn | null>(null)
  const ownedOpsRef = React.useRef<Map<string, OwnedOp>>(new Map())
  const [pendingConfirmation, setPendingConfirmation] = React.useState<AiBridgePendingConfirmation | null>(null)

  const emit = React.useCallback((receipt: AiBridgeReceipt): AiBridgeReceipt => {
    try {
      optionsRef.current.onReceipt?.(receipt)
    } catch {
      /* isolate observer error */
    }
    return receipt
  }, [])

  const fail = React.useCallback(
    (
      turnId: string,
      status: AiBridgeReceiptStatus,
      code: string,
      reason: string,
      action?: string,
      target?: AiBridgeTargetSummary
    ) => emit(createReceipt({ ok: false, status, turnId, code, reason, action, target })),
    [emit]
  )

  const failEnded = React.useCallback(
    (turnId: string, ended: TurnEnd | undefined, action?: string, target?: AiBridgeTargetSummary) => {
      if (!ended) return fail(turnId, "rejected", "turn_inactive", "该轮交互不存在或已失效。", action, target)
      const [status, code, reason] = ENDED_META[ended]
      return fail(turnId, status, code, reason, action, target)
    },
    [fail]
  )

  const invalidateActive = React.useCallback((ended: TurnEnd, reason: string) => {
    const active = activeTurnRef.current
    if (!active) return
    active.token.ended = ended
    active.built = undefined
    active.pending = undefined
    activeTurnRef.current = null
    if (active.phase !== "open" && isCancellable(runtimeRef.current.getTurn(active.turnId)?.status)) {
      runtimeRef.current.cancelTurn(active.turnId, reason)
    }
    if (mountedRef.current) {
      setPendingConfirmation((cur) => (cur?.turnId === active.turnId ? null : cur))
      if (active.phase === "awaiting_confirmation" && ended !== "cancelled") {
        failEnded(active.turnId, ended, active.action)
      }
    }
  }, [failEnded])

  const trackOp = React.useCallback(
    (
      opLedger: OperationLedger | undefined,
      requestId: string | undefined,
      target: AiBridgeTargetSummary | undefined,
      receipt: AiBridgeReceipt
    ) => {
      if (!opLedger || !requestId || opLedger !== ledgerRef.current) return
      const op = opLedger.get(requestId)
      const watching = Boolean(op && isActiveOperationStatus(op.status))
      const owned = ownedOpsRef.current
      owned.set(requestId, { target, watching, receipt: watching ? undefined : receipt })
      if (owned.size > MAX_OWNED_OPS) {
        for (const [id, entry] of owned) {
          if (owned.size <= MAX_OWNED_OPS) break
          if (!entry.watching) owned.delete(id)
        }
      }
    },
    []
  )

  const recoverDispatch = React.useCallback((turn: ActiveTurn) => {
    const { turnId, action, target, ledger, pendingBinding } = turn
    const rt = runtimeRef.current.getTurn(turnId)
    // An exception after a write is not evidence of failure. Recover only our
    // own operation or exact dispatch result, never a different pending grant.
    const operation = ledger && ledger === ledgerRef.current && ledger.list().find(row =>
      row.turnId === turnId && row.actionId === action &&
      (!pendingBinding || row.commandId === pendingBinding.commandId))
    if (operation) {
      const receipt = receiptFromOperationRecord(operation, target)
      trackOp(ledger, operation.requestId, target, receipt)
      return emit(receipt)
    }
    const dispatch = rt?.result
    if (dispatch && dispatch.status !== "confirmation_required" && dispatch.turnId === turnId &&
        (!pendingBinding || dispatch.commandId === pendingBinding.commandId)) {
      const receipt = receiptFromDispatchResult({ dispatch, turnId, action, target, ledger })
      trackOp(ledger, dispatch.requestId, target, receipt)
      return emit(receipt)
    }
    if (isCancellable(rt?.status)) {
      runtimeRef.current.cancelTurn(turnId, "dispatch failed")
      return fail(turnId, "failed", "execution_failed", "操作执行失败。", action, target)
    }
    return fail(turnId, "unverified", "unverified", "结果尚未核实，请先核对记录，勿重复执行。", action, target)
  }, [emit, fail, trackOp])

  const checkSettled = React.useCallback(() => {
    const currentLedger = ledgerRef.current
    if (!currentLedger || ownedOpsRef.current.size === 0) return
    for (const [requestId, entry] of ownedOpsRef.current) {
      const op = currentLedger.get(requestId)
      if (!op) {
        entry.watching = false
        continue
      }
      // Contradictory pushes can put a settled request back into reconciliation.
      if (isActiveOperationStatus(op.status)) {
        entry.watching = true
        continue
      }
      if (!entry.watching) continue
      entry.watching = false
      if (entry.receipt?.operationStatus === op.status && entry.receipt.effectId === op.effectId) continue
      const receipt = receiptFromOperationRecord(op, entry.target)
      entry.receipt = receipt
      try {
        optionsRef.current.onOperationSettled?.(receipt, op)
      } catch {
        /* isolate observer error */
      }
      emit(receipt)
    }
  }, [emit])

  React.useLayoutEffect(() => {
    if (prevLedgerRef.current !== ledger) {
      prevLedgerRef.current = ledger
      ownedOpsRef.current.clear()
      invalidateActive("cancelled", "operation ledger changed")
    }
    if (!ledger) return
    const unsub = ledger.subscribe(checkSettled)
    checkSettled()
    return unsub
  }, [ledger, checkSettled, invalidateActive])

  // A provider input or permission change can arrive while the host or authorize() is pending.
  React.useLayoutEffect(() => {
    const active = activeTurnRef.current
    if (!active) return
    if (active.phase === "open") {
      if (hasNewInput(active, runtime)) {
        invalidateActive("superseded", SUPERSEDED_REASON)
      }
      return
    }
    if (
      active.phase === "awaiting_confirmation" &&
      (runtimeTurn?.id !== active.turnId || runtimeTurn.status !== "awaiting_confirmation")
    ) {
      invalidateActive("superseded", SUPERSEDED_REASON)
      return
    }
    if (!active.resolution || !active.action) return
    const snapshot = runtime.getSnapshot()
    const policy = checkPolicy(active.resolution, snapshot, options)
    if (
      !policy.allowed ||
      (active.phase === "proposing" && !active.requestedApproval && policy.confirmationRequired)
    ) {
      invalidateActive("cancelled", "policy_denied")
    }
  })

  React.useLayoutEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      invalidateActive("cancelled", "ai-bridge unmounted")
    }
  }, [invalidateActive])

  React.useEffect(() => {
    if (!pendingConfirmation) return
    const timer = setTimeout(
      () => {
        const active = activeTurnRef.current
        if (active?.turnId === pendingConfirmation.turnId && active.phase === "awaiting_confirmation") {
          invalidateActive("expired", EXPIRED_REASON)
        } else if (mountedRef.current) {
          setPendingConfirmation((cur) => (cur?.turnId === pendingConfirmation.turnId ? null : cur))
        }
      },
      Math.max(0, pendingConfirmation.expiresAt - Date.now())
    )
    return () => clearTimeout(timer)
  }, [pendingConfirmation, invalidateActive])

  const cancel = React.useCallback(
    (turnId?: string, reason = "cancelled") => {
      const active = activeTurnRef.current
      if (!active || (turnId !== undefined && active.turnId !== turnId)) return
      invalidateActive("cancelled", reason)
    },
    [invalidateActive]
  )

  const proposeForTurn = React.useCallback(
    async (token: TurnToken, candidate: unknown): Promise<AiBridgeReceipt> => {
      const { turnId } = token
      if (!mountedRef.current) {
        if (activeTurnRef.current?.token === token) invalidateActive("cancelled", "ai-bridge unmounted")
        return fail(turnId, "cancelled", "unmounted", "组件已卸载，提议未执行。")
      }
      const turn = activeTurnRef.current
      if (!turn || turn.token !== token) return failEnded(turnId, token.ended)
      if (turn.phase !== "open")
        return fail(
          turnId,
          "rejected",
          "turn_replayed",
          "该轮交互已处理过提议，禁止重复提议或重放。",
          turn.action,
          turn.target
        )

      turn.phase = "proposing"
      const built = turn.built
      const finish = (ended: TurnEnd = "completed") => {
        token.ended = ended
        turn.built = undefined
        if (activeTurnRef.current === turn) activeTurnRef.current = null
      }
      const reject = (code: string, reason: string, ended: TurnEnd = "completed") => {
        finish(ended)
        return fail(turnId, "rejected", code, reason, turn.action, turn.target)
      }

      if (!turn.utterance.trim()) return reject("empty_utterance", "指令内容为空，未执行操作。")
      const validated = validateProposalCandidate(candidate, built)
      if (!validated.ok) return reject(validated.code, validated.reason)

      const { action, target, params } = validated.proposal
      if (!built?.exposedTargetsById.get(target)?.actions.includes(action)) {
        return reject("unexposed_action_or_target", "该目标或动作不在本轮允许的范围内。")
      }
      const targetSummary = summarizeTarget(built.exposedTargetsById.get(target), target)
      turn.action = action
      turn.target = targetSummary

      if (isNegativeOrQuestion(turn.utterance))
        return reject("negative_or_question", "未收到明确的执行指令（否定句或疑问句），未执行操作。")
      if (turn.ledger !== ledgerRef.current)
        return reject("context_changed", "操作账本已切换，请重新发起指令。", "cancelled")

      const currentRuntime = runtimeRef.current
      const currentOptions = optionsRef.current
      const snap = currentRuntime.getSnapshot()
      if (snap.contextEpoch !== turn.anchor.contextEpoch || snap.contextHash !== turn.anchor.contextHash) {
        return reject("context_changed", "界面上下文已变化，请重新发起指令。")
      }

      const spec = snap.actionSpecs[action]
      if (validated.proposal.selector || extractOrdinal(turn.utterance) !== undefined || splitReorderDestination(turn.utterance)) {
        const { voiceRevision, focusRevision, stateVersion } = built.snapshot
        turn.boundView = { voiceRevision, focusRevision, stateVersion }
        if (snap.voiceRevision !== voiceRevision || snap.stateVersion !== stateVersion)
          return reject("context_changed", "视图顺序或数据已变化，请重新指认。")
      }
      if (snap.focusRevision !== turn.anchor.focusRevision) {
        finish()
        return emit(
          createReceipt({
            ok: false,
            status: "needs_clarification",
            turnId,
            action,
            target: targetSummary,
            code: "focus_changed",
            reason: "焦点或选择已变化，请重新选择。",
            candidates: collectCandidates(action, built, snap, target),
          })
        )
      }

      const ambiguity = detectProposalAmbiguity({
        utterance: turn.utterance,
        action,
        targetId: target,
        built,
        spec,
      })
      if (ambiguity.ambiguous) {
        finish()
        return emit(
          createReceipt({
            ok: false,
            status: "needs_clarification",
            turnId,
            action,
            target: targetSummary,
            code: "ambiguous",
            reason: ambiguity.reason,
            candidates: ambiguity.candidates,
          })
        )
      }

      const resolution: ResolvedInteraction = {
        status: "resolved",
        utterance: turn.utterance,
        targetId: target,
        actionId: action,
        params,
        confidence: 1,
        resolverId: "ai-bridge",
        provenance: {
          turnId,
          anchor: turn.anchor,
          resolvedAt: Date.now(),
          source: { modality: "assistant", resolverIds: ["ai-bridge"], modelGenerated: true },
        },
      }
      turn.resolution = resolution
      turn.built = undefined

      const policy = checkPolicy(resolution, snap, currentOptions)
      if (!policy.allowed) return reject(policy.code, policy.reason)
      if (hasNewInput(turn, currentRuntime)) {
        finish("superseded")
        return failEnded(turnId, "superseded", action, targetSummary)
      }

      let submitResult: InteractionSubmitResult
      let incompletePreview = false
      let preview: Record<string, unknown> | undefined
      try {
        turn.requestedApproval = policy.confirmationRequired
        submitResult = await currentRuntime.dispatchResolution(resolution, {
          forceConfirmation: turn.requestedApproval,
          onConfirmationParams: (validated, boundKeys) => {
            const approved = deepFreeze(cloneSerializableCommandParams(validated))
            turn.confirmedParams = approved
            // Local keys stay private even if the model guessed their values.
            const keys = new Set(Object.keys(params))
            for (const key of optionsRef.current.confirmationKeys?.[action] ?? []) keys.add(key)
            for (const key of boundKeys) keys.delete(key)
            incompletePreview = Object.keys(approved).some(key => !keys.has(key) && !boundKeys.includes(key))
            preview = Object.fromEntries(Object.entries(approved).filter(([key]) => keys.has(key)))
          },
        })
      } catch {
        finish()
        return recoverDispatch(turn)
      }

      if (submitResult.pendingCommand) {
        const ended = token.ended
        if (!mountedRef.current || activeTurnRef.current !== turn || turn.ledger !== ledgerRef.current) {
          runtimeRef.current.cancelTurn(turnId, !mountedRef.current ? "unmounted" : (ended ?? "cancelled"))
          if (activeTurnRef.current === turn) activeTurnRef.current = null
          if (!mountedRef.current)
            return fail(turnId, "cancelled", "unmounted", "组件已卸载，待确认操作已取消。", action, targetSummary)
          return turn.ledger !== ledgerRef.current
            ? fail(
                turnId,
                "rejected",
                "context_changed",
                "操作账本已切换，待确认操作已取消。",
                action,
                targetSummary
              )
            : failEnded(turnId, ended ?? "cancelled", action, targetSummary)
        }

        const liveSnap = runtimeRef.current.getSnapshot()
        const liveSpec = liveSnap.actionSpecs[action]
        const livePolicy = checkPolicy(resolution, liveSnap, optionsRef.current)
        if (!livePolicy.allowed) {
          runtimeRef.current.cancelTurn(turnId, "policy_denied")
          return reject(livePolicy.code, livePolicy.reason, "cancelled")
        }

        const rt = runtimeRef.current.getTurn(turnId)
        const bounded =
          submitResult.pendingCommand.createdAt +
          Math.min(
            liveSpec?.confirmation?.expiresInMs ?? DEFAULT_TTL_MS,
            normalizeTtl(optionsRef.current.confirmationTtlMs)
          )
        const expiresAt = rt?.expiresAt !== undefined ? Math.min(rt.expiresAt, bounded) : bounded
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
          runtimeRef.current.cancelTurn(turnId, EXPIRED_REASON)
          return reject("confirmation_expired", "确认已过期，请重新发起操作。", "expired")
        }

        if (!turn.confirmedParams) {
          runtimeRef.current.cancelTurn(turnId, "invalid_params")
          return reject("invalid_params", "无法核对确认参数，请重新发起操作。")
        }
        if (incompletePreview) {
          runtimeRef.current.cancelTurn(turnId, "invalid_params")
          return reject("invalid_params", "操作包含未展示的附加参数，请检查确认配置。")
        }
        const paramsSummary = toPlainRedactedRecord(preview)
        const pending: AiBridgePendingConfirmation = deepFreeze({
          turnId,
          action,
          target: targetSummary ?? { id: target },
          expiresAt,
          ...(liveSpec?.title ? { actionTitle: redactText(liveSpec.title) } : {}),
          ...(paramsSummary ? { paramsSummary } : {}),
          ...(liveSpec?.risk ? { risk: liveSpec.risk } : {}),
        })
        turn.phase = "awaiting_confirmation"
        turn.pending = pending
        turn.pendingCreatedAt = submitResult.pendingCommand.createdAt
        turn.pendingBinding = {
          commandId: submitResult.pendingCommand.commandId,
          canonical: submitResult.pendingCommand.decisionBinding.canonical,
        }
        setPendingConfirmation(pending)
        return emit(
          receiptFromSubmitResult({
            result: submitResult,
            turnId,
            action,
            target: targetSummary,
            expiresAt,
            ledger: turn.ledger,
          })
        )
      }

      if (!submitResult.dispatch && isCancellable(runtimeRef.current.getTurn(turnId)?.status))
        runtimeRef.current.cancelTurn(turnId, "validation_rejected")
      if (activeTurnRef.current === turn) finish()
      const receipt = receiptFromSubmitResult({
        result: submitResult,
        turnId,
        action,
        target: targetSummary,
        ledger: turn.ledger,
      })
      trackOp(turn.ledger, submitResult.dispatch?.requestId, targetSummary, receipt)
      return emit(receipt)
    },
    [emit, fail, failEnded, invalidateActive, recoverDispatch, trackOp]
  )

  const begin = React.useCallback(
    (input: AiBridgeBeginInput): AiBridgeTurn => {
      invalidateActive("superseded", SUPERSEDED_REASON)
      const text = typeof input?.text === "string" ? input.text : ""
      const snap = runtimeRef.current.getSnapshot()
      const turnId = `${prefix}${interactionId()}`
      const built = buildTurnContext(snap, text, optionsRef.current, turnId)
      const token: TurnToken = { turnId }
      if (mountedRef.current) {
        const previous = runtimeRef.current.getActiveTurn()
        activeTurnRef.current = {
          token,
          turnId,
          utterance: text,
          anchor: createSnapshotAnchor(snap),
          ledger: ledgerRef.current,
          phase: "open",
          built,
          baselineResolution: runtimeRef.current.lastResolution,
          previousTurnId: previous?.id,
          // An answer to a clarification can reuse its id. A previous write settling is not new input.
          previousTurnRevision: previous?.status === "needs_clarification" ? previous.revision : undefined,
        }
      } else {
        token.ended = "cancelled"
      }
      return Object.freeze({
        turnId,
        context: built.context,
        propose: (c: unknown) => proposeForTurn(token, c),
        cancel: (r?: string) => cancel(turnId, r),
      })
    },
    [cancel, invalidateActive, prefix, proposeForTurn]
  )

  const confirm = React.useCallback(
    async (turnId: string): Promise<AiBridgeReceipt> => {
      if (!mountedRef.current) return fail(turnId, "cancelled", "unmounted", "组件已卸载，无法确认操作。")
      const turn = activeTurnRef.current
      if (!turn || turn.turnId !== turnId) {
        if (turnId.startsWith(prefix)) {
          const rt = runtimeRef.current.getTurn(turnId)
          if (
            rt?.status === "superseded" ||
            (rt?.status === "cancelled" && rt.error?.message === SUPERSEDED_REASON)
          )
            return failEnded(turnId, "superseded")
          if (rt?.status === "expired" || (rt?.status === "cancelled" && rt.error?.message === EXPIRED_REASON))
            return failEnded(turnId, "expired")
          if (rt?.status === "cancelled") return failEnded(turnId, "cancelled")
          if (rt && !isCancellable(rt.status)) return failEnded(turnId, "completed")
        }
        return fail(turnId, "rejected", "turn_inactive", "没有找到待确认的交互轮次。")
      }

      const action = turn.pending?.action ?? turn.action
      const target = turn.pending?.target ?? turn.target
      if (turn.phase === "confirming")
        return fail(turnId, "rejected", "turn_replayed", "该确认已处理，禁止重复确认。", action, target)
      if (turn.phase !== "awaiting_confirmation" || !turn.pending || !turn.resolution)
        return fail(turnId, "rejected", "turn_inactive", "该轮交互当前不处于待确认状态。", action, target)

      const pending = turn.pending
      const abortConfirm = (ended: TurnEnd, code: string, reason: string) => {
        invalidateActive(ended, ended === "expired" ? EXPIRED_REASON : code)
        return fail(turnId, "rejected", code, reason, pending.action, pending.target)
      }
      if (turn.ledger !== ledgerRef.current)
        return abortConfirm("cancelled", "context_changed", "操作账本已切换，请重新发起操作。")

      const currentRuntime = runtimeRef.current
      const currentOptions = optionsRef.current
      const rt = currentRuntime.getTurn(turnId)
      const effectiveExpiresAt = Math.min(
        pending.expiresAt,
        (turn.pendingCreatedAt ?? 0) + normalizeTtl(currentOptions.confirmationTtlMs),
        rt?.expiresAt ?? Infinity
      )
      if (!Number.isFinite(effectiveExpiresAt) || effectiveExpiresAt <= Date.now())
        return abortConfirm("expired", "confirmation_expired", "确认已过期，请重新发起操作。")
      if (!rt || rt.status !== "awaiting_confirmation")
        return abortConfirm("cancelled", "turn_inactive", "该轮交互当前不处于待确认状态。")
      const command = rt.pendingCommand
      if (!command || command.kind !== "domain" || command.actionId !== pending.action ||
          command.targetId !== pending.target.id || command.commandId !== turn.pendingBinding?.commandId ||
          command.decisionBinding.canonical !== turn.pendingBinding.canonical)
        return abortConfirm("cancelled", "command_changed", "待确认内容已变化，请重新发起操作。")

      const snap = currentRuntime.getSnapshot()
      const view = turn.boundView
      if (view && (view.voiceRevision !== snap.voiceRevision || view.focusRevision !== snap.focusRevision ||
          view.stateVersion !== snap.stateVersion))
        return abortConfirm("cancelled", "context_changed", "视图或选区已变化，请重新指认。")
      const policy = checkPolicy(turn.resolution, snap, currentOptions)
      if (!policy.allowed) return abortConfirm("cancelled", policy.code, policy.reason)

      turn.phase = "confirming"
      turn.pending = undefined
      setPendingConfirmation((cur) => (cur?.turnId === turnId ? null : cur))

      try {
        const dispatchResult = await currentRuntime.confirmTurn(turnId, {
          expiresAt: effectiveExpiresAt,
          confirmedParams: turn.confirmedParams,
        })
        if (activeTurnRef.current === turn) {
          turn.token.ended = "completed"
          activeTurnRef.current = null
        }
        const receipt = receiptFromDispatchResult({
          dispatch: dispatchResult,
          turnId,
          action: pending.action,
          target: pending.target,
          ledger: turn.ledger,
        })
        trackOp(turn.ledger, dispatchResult.requestId, pending.target, receipt)
        return emit(receipt)
      } catch {
        if (activeTurnRef.current === turn) {
          turn.token.ended = "completed"
          activeTurnRef.current = null
        }
        return recoverDispatch(turn)
      }
    },
    [emit, fail, failEnded, invalidateActive, prefix, recoverDispatch, trackOp]
  )

  const getReceipt = React.useCallback((requestId: string): AiBridgeReceipt | undefined => {
    const entry = ownedOpsRef.current.get(requestId)
    const currentLedger = ledgerRef.current
    if (!entry || !currentLedger) return undefined
    const record = currentLedger.get(requestId)
    if (record)
      return !entry.watching && entry.receipt?.operationStatus === record.status && entry.receipt.effectId === record.effectId && !isActiveOperationStatus(record.status)
        ? entry.receipt
        : receiptFromOperationRecord(record, entry.target)
    return entry.receipt
  }, [])

  return React.useMemo<AiBridgeApi>(
    () => ({ begin, pendingConfirmation, confirm, cancel, getReceipt }),
    [begin, cancel, confirm, getReceipt, pendingConfirmation]
  )
}
