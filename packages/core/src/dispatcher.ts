import { actionMatchesObject } from "./action-registry"
import { confirmationGrantMatchesCommand, needsConfirmation } from "./confirmation"
import {
  cloneSerializableCommandParams,
  createDecisionBinding,
  fingerprintInteractionStateKey,
  interactionObjectIdentity,
  stableStringify,
} from "./command"
import { normalizePrimitiveActions } from "./primitive"
import { safeParseRuntimeSchema } from "./schema"
import { validateCommandScope } from "./scope"
import {
  applyVerificationToDispatchResult,
  waitForCommandPostcondition,
} from "./verification"
import type {
  CommandEnvelope,
  ConfirmationGrant,
  DispatchPhaseEvent,
  DispatchResult,
} from "./command"
import type {
  ActionContext,
  ActionExecutionResult,
  ActionPayload,
  InteractionObject,
  InteractionSnapshot,
  RegisteredActionSpec,
  ResolvedInteraction,
  ValidationCode,
  ValidationResult,
} from "./types"

export type PrimitiveExecutor = (
  command: Extract<CommandEnvelope, { kind: "primitive" }>,
  context: {
    target: InteractionObject
    snapshot: InteractionSnapshot
  }
) => ActionExecutionResult | Promise<ActionExecutionResult>

export type DispatchCommandOptions = {
  operations?: import("./operations").OperationLedger
  candidate?: ResolvedInteraction
  utterance?: string
  confirmation?: ConfirmationGrant
  /** @internal A trusted local UI can capture the schema output when a grant is required. */
  onConfirmationParams?: (params: Readonly<Record<string, unknown>>) => void
  /** If present, the schema must still yield exactly the parameters shown for approval. */
  confirmedParams?: Readonly<Record<string, unknown>>
  executePrimitive?: PrimitiveExecutor
  getSnapshot?: () => InteractionSnapshot
  conflictLock?: CommandConflictLock
  signal?: AbortSignal
  onPhase?: (event: DispatchPhaseEvent) => void
  policyAdapter?: PolicyAdapter
  allowIrrelevantAnchorStateDrift?: boolean
}

export type PolicyAdapterDecision =
  | { ok: true }
  | { ok: false; code?: ValidationCode; reason: string }

export type PolicyAdapter = (input: {
  snapshot: InteractionSnapshot
  command: CommandEnvelope
  candidate?: ResolvedInteraction
  utterance?: string
  signal?: AbortSignal
}) => PolicyAdapterDecision | Promise<PolicyAdapterDecision>

export async function dispatchCommand(
  snapshot: InteractionSnapshot,
  command: CommandEnvelope,
  options: DispatchCommandOptions = {}
): Promise<DispatchResult> {
  if (options.signal?.aborted) {
    emitPhase(options, { phase: "execution", state: "cancelled", at: Date.now() })
    return createCancelledResult(command)
  }

  emitPhase(options, { phase: "validation", state: "started", at: Date.now() })
  let params = command.params
  const validation = await validateForDispatch(snapshot, command, options, parsed => { params = parsed })
  if (options.signal?.aborted) return createCancelledResult(command)
  if (!validation.ok) {
    emitPhase(options, {
      phase: "validation",
      state: "rejected",
      at: Date.now(),
      validation,
    })
    if (validation.code === "confirmation_required") options.onConfirmationParams?.(params)
    return createRejectedResult(command, validation)
  }
  emitPhase(options, {
    phase: "validation",
    state: "passed",
    at: Date.now(),
    validation,
  })

  const live = validateBeforeExecution(snapshot, command, options)
  if (!live.ok) {
    emitPhase(options, { phase: "validation", state: "rejected", at: Date.now(), validation: live })
    return createRejectedResult(command, live)
  }

  if (command.kind === "primitive") {
    if (!options.executePrimitive) {
      return createRejectedResult(command, {
        ok: false,
        code: "unsupported_primitive",
        reason: "当前运行时没有注册 primitive executor",
      })
    }

    const target = snapshot.visibleObjects.find((object) => object.id === command.targetId)
    if (!target) {
      return createRejectedResult(command, {
        ok: false,
        code: "target_missing",
        reason: "没有找到对应的操作目标",
      })
    }

    try {
      if (options.signal?.aborted) {
        emitPhase(options, { phase: "execution", state: "cancelled", at: Date.now() })
        return createCancelledResult(command)
      }
      emitPhase(options, { phase: "execution", state: "started", at: Date.now() })
      if (options.signal?.aborted) return createCancelledResult(command)
      const execution = await options.executePrimitive(command, { target, snapshot })
      emitPhase(options, {
        phase: "execution",
        state: "completed",
        at: Date.now(),
        execution,
      })
      return normalizeExecutionResult(command, execution)
    } catch (error) {
      emitPhase(options, { phase: "execution", state: "failed", at: Date.now() })
      return {
        ok: false,
        status: "failed",
        commandId: command.commandId,
        turnId: command.turnId,
        targetId: command.targetId,
        primitiveAction: command.primitiveAction,
        error: {
          code: "execution_failed",
          message: error instanceof Error ? error.message : "Primitive execution failed.",
          cause: error,
        },
      }
    }
  }

  const spec = snapshot.actionSpecs[command.actionId]
  const target = snapshot.visibleObjects.find((object) => object.id === command.targetId)
  if (!spec?.execute || !target) {
    return createRejectedResult(command, {
      ok: false,
      code: spec ? "execution_failed" : "missing_action",
      reason: spec ? "No executor is registered for the resolved action." : "当前页面没有注册该操作",
    })
  }
  const execute = spec.execute

  const action = buildCommandActionPayload(command, params)
  const context: ActionContext = {
    actionId: command.actionId,
    target,
    snapshot,
    command,
    turnId: command.turnId,
    signal: options.signal,
    candidate: options.candidate,
    utterance: options.utterance,
  }

  let requestId: string | undefined
  // A pushed terminal receipt can beat the executor (including its catch path).
  const reconcile = (result: DispatchResult): DispatchResult => {
    const op = requestId && options.operations?.get(requestId)
    if (!op) return result
    const base = { commandId: command.commandId, turnId: command.turnId, targetId: command.targetId,
      actionId: command.actionId, requestId }
    if (op.status === "reconciling") return { ...base, ok: true, status: "pending" }
    if (op.version < 0 || op.status === "running" || op.status === "in_flight") return result
    if (op.status === "succeeded") return { ...base, ok: true, status: "committed",
      execution: { status: "changed", effectId: op.effectId } }
    if (op.status === "partial") return { ...base, ok: false, status: "unverified",
      error: { code: "partial_effect", message: "操作仅部分完成，结果尚未完全核实。" } }
    if (op.status === "no_change") return { ...base, ok: true, status: "noop" }
    return { ...base, ok: false, status: op.status === "cancelled" ? "cancelled" : "failed",
      error: { code: "operation_" + op.status, message: op.status === "cancelled" ? "操作已取消。" : "操作执行失败。" } }
  }
  const resource = target.entity ? JSON.stringify([target.entity.type, target.entity.id]) : target.id
  try {
    const runExecution = async () => {
      if (options.signal?.aborted) {
        emitPhase(options, { phase: "execution", state: "cancelled", at: Date.now() })
        return createCancelledResult(command)
      }
      emitPhase(options, { phase: "execution", state: "started", at: Date.now() })
      // Phase observers can synchronously stop the turn. Check again at the actual write boundary.
      if (options.signal?.aborted) return createCancelledResult(command)
      if (options.operations) {
        const operation = options.operations.begin({
          resource, turnId: command.turnId, commandId: command.commandId, actionId: command.actionId,
        })
        if (!operation) return createRejectedResult(command, {
          ok: false, code: "conflict_locked", reason: "该对象的上一次操作仍需核实",
        })
        requestId = operation.requestId
        context.requestId = requestId
        if (options.signal?.aborted || options.operations.get(requestId)?.cancelRequestedAt !== undefined) {
          options.operations.receive(requestId, { version: 0, status: "cancelled" })
          return createCancelledResult(command)
        }
      }
      const execution = await execute(action, context)
      const normalizedExecution = normalizeLegacyExecution(execution)
      emitPhase(options, {
        phase: "execution",
        state: "completed",
        at: Date.now(),
        execution: normalizedExecution,
      })
      const result = normalizeExecutionResult(command, normalizedExecution)
      if (requestId) {
        result.requestId = requestId
        if (normalizedExecution.status === "pending") options.operations?.finish(requestId, normalizedExecution)
      }

      if (
        spec.postcondition &&
        (normalizedExecution.status === "changed" || normalizedExecution.status === "unverified")
      ) {
        emitPhase(options, { phase: "verification", state: "started", at: Date.now() })
        const verification = await waitForCommandPostcondition({
          command,
          before: snapshot,
          getSnapshot: options.getSnapshot ?? (() => snapshot),
          targetBefore: target,
          execution: normalizedExecution,
          postcondition: spec.postcondition,
          timeoutMs: spec.verificationTimeoutMs,
        })
        emitPhase(options, {
          phase: "verification",
          state: verification.ok ? "passed" : "failed",
          at: Date.now(),
          verification,
        })
        if (requestId) {
          if (verification.ok && normalizedExecution.status === "changed") options.operations?.finish(requestId, { status: "changed", effectId: normalizedExecution.effectId })
          else options.operations?.uncertain(requestId)
        }
        return reconcile(applyVerificationToDispatchResult(result, verification))
      }

      if (requestId && normalizedExecution.status !== "pending") options.operations?.finish(requestId, normalizedExecution)
      return reconcile(result)
    }
    if (options.operations?.locked(resource)) return createRejectedResult(command, {
      ok: false, code: "conflict_locked", reason: "该对象的上一次操作仍需核实",
    })
    const conflictKey = resolveConflictKey(spec, context)
    if (conflictKey && options.conflictLock?.isLocked(conflictKey)) {
      return createRejectedResult(command, {
        ok: false,
        code: "conflict_locked",
        reason: "同一目标已有操作正在执行",
      })
    }
    return options.conflictLock
      ? await options.conflictLock.run(conflictKey, runExecution)
      : await runExecution()
  } catch (error) {
    if (requestId) options.operations?.uncertain(requestId)
    emitPhase(options, { phase: "execution", state: "failed", at: Date.now() })
    return reconcile({
      ...(requestId ? { requestId } : {}),
      ok: false,
      status: "failed",
      commandId: command.commandId,
      turnId: command.turnId,
      targetId: command.targetId,
      actionId: command.actionId,
      error: {
        code: "execution_failed",
        message: error instanceof Error ? error.message : "Action execution failed.",
        cause: error,
      },
    })
  }
}

type ValidationOptions = Pick<DispatchCommandOptions,
  "candidate" | "utterance" | "confirmation" | "confirmedParams" | "allowIrrelevantAnchorStateDrift" | "policyAdapter" | "signal">

export function validateCommand(
  snapshot: InteractionSnapshot,
  command: CommandEnvelope,
  options: ValidationOptions = {}
): Promise<ValidationResult> {
  return validateForDispatch(snapshot, command, options)
}

function validateForDispatch(
  snapshot: InteractionSnapshot,
  command: CommandEnvelope,
  options: ValidationOptions,
  onParsed?: (params: Record<string, unknown>) => void
): Promise<ValidationResult> {
  if (options.signal?.aborted)
    return Promise.resolve({ ok: false, code: "turn_inactive", reason: "操作已取消" })
  const spec = command.kind === "domain" ? snapshot.actionSpecs[command.actionId] : undefined
  const deadline = options.confirmation && needsConfirmation(spec)
    ? Math.min(command.createdAt + (spec?.confirmation?.expiresInMs ?? 30_000), options.confirmation.expiresAt ?? Infinity)
    : undefined
  if ((!spec?.authorize && !options.policyAdapter) || (!options.signal && deadline === undefined))
    return checkPolicies(snapshot, command, options, onParsed)
  return awaitPolicies(options.signal, deadline, signal =>
    checkPolicies(snapshot, command, { ...options, signal }, onParsed))
}

// This race is only for side-effect-free validation. Never race a submitted
// execution against cancellation or report an unknown write as cancelled.
async function awaitPolicies(
  parent: AbortSignal | undefined, deadline: number | undefined,
  check: (signal: AbortSignal) => Promise<ValidationResult>,
): Promise<ValidationResult> {
  if (parent?.aborted) return { ok: false, code: "turn_inactive", reason: "操作已取消" }
  const controller = new AbortController()
  let stop!: () => void
  const interrupted = new Promise<ValidationResult>(resolve => {
    stop = () => {
      resolve(parent?.aborted
        ? { ok: false, code: "turn_inactive", reason: "操作已取消" }
        : { ok: false, code: "confirmation_expired", reason: "确认已过期，请重新确认" })
      controller.abort()
    }
  })
  parent?.addEventListener("abort", stop, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    if (deadline === undefined || !Number.isFinite(deadline)) return
    const remaining = deadline - Date.now()
    if (remaining <= 0) stop()
    else timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647))
  }
  try {
    schedule()
    if (controller.signal.aborted) return interrupted
    return await Promise.race([interrupted, check(controller.signal)])
  } finally {
    clearTimeout(timer)
    parent?.removeEventListener("abort", stop)
  }
}

async function checkPolicies(
  snapshot: InteractionSnapshot,
  command: CommandEnvelope,
  options: ValidationOptions,
  onParsed?: (params: Record<string, unknown>) => void
): Promise<ValidationResult> {
  const validation = await validateCommandContent(snapshot, command, options, onParsed)
  if (!validation.ok || !options.policyAdapter || options.signal?.aborted) return validation
  try {
    const policy = await options.policyAdapter({
      snapshot, command, candidate: options.candidate, utterance: options.utterance, signal: options.signal,
    })
    return policy.ok === true
      ? { ok: true }
      : { ok: false, code: policy.code ?? "policy_denied", reason: policy.reason }
  } catch {
    return { ok: false, code: "policy_denied", reason: "未能核实当前策略" }
  }
}

async function validateCommandContent(
  snapshot: InteractionSnapshot,
  command: CommandEnvelope,
  options: ValidationOptions,
  onParsed?: (params: Record<string, unknown>) => void
): Promise<ValidationResult> {
  if (!command.anchor) return { ok: false, code: "missing_anchor", reason: "缺少原始 Snapshot anchor" }
  if (!bindingIsCurrent(command)) {
    return { ok: false, code: "invalid_binding", reason: "命令内容与原始决定不一致" }
  }
  const target = snapshot.visibleObjects.find((object) => object.id === command.targetId)
  if (!target) {
    return {
      ok: false,
      code: "target_missing",
      reason: "没有找到对应的操作目标",
    }
  }

  if (command.anchor.objectIdentities &&
      command.anchor.objectIdentities[target.id] !== interactionObjectIdentity(target)) {
    return { ok: false, code: "state_changed", reason: "原目标已被其他对象替换" }
  }
  const enabledValidation = validateTargetEnabled(target)
  if (!enabledValidation.ok) return enabledValidation

  if (command.kind === "primitive") {
    const anchorValidation = validateCommandAnchor(snapshot, command)
    if (!anchorValidation.ok) return anchorValidation

    if (command.source.modelGenerated) {
      return {
        ok: false,
        code: "policy_denied",
        reason: "模型默认不能触发 primitive 操作",
      }
    }

    if (!normalizePrimitiveActions(target.primitiveActions)?.includes(command.primitiveAction)) {
      return {
        ok: false,
        code: "capability_missing",
        reason: "当前目标不支持该 primitive 操作",
      }
    }
    return validateCommandScope(snapshot, target)
  }

  const spec = snapshot.actionSpecs[command.actionId]
  if (!spec) {
    return {
      ok: false,
      code: "missing_action",
      reason: "当前页面没有注册该操作",
    }
  }

  const anchorValidation = validateCommandAnchor(
    snapshot,
    command,
    getDomainAnchorValidationOptions(spec, options)
  )
  if (!anchorValidation.ok) return anchorValidation

  if (command.source.modelGenerated && spec.modelCallable !== true) {
    return {
      ok: false,
      code: "policy_denied",
      reason: "该操作未显式允许模型调用",
    }
  }

  if (command.source.modality === "voice" && spec.voiceCallable === false) {
    return {
      ok: false,
      code: "policy_denied",
      reason: "该操作未显式允许语音调用",
    }
  }

  if (!actionMatchesObject(spec, target)) {
    return {
      ok: false,
      code: "action_target_mismatch",
      reason: "该操作不能附着到当前目标",
    }
  }

  if (!target.actions?.includes(command.actionId)) {
    return {
      ok: false,
      code: "capability_missing",
      reason: "当前目标没有暴露该操作能力",
    }
  }

  const scopeValidation = validateCommandScope(snapshot, target, spec)
  if (!scopeValidation.ok) return scopeValidation

  if (spec.availableWhen) {
    const available = spec.availableWhen({
      actionId: spec.id,
      target,
      snapshot,
      candidate: options.candidate,
      utterance: options.utterance,
    })

    if (!available) {
      return {
        ok: false,
        code: "unavailable",
        reason: "当前目标不支持该操作",
      }
    }
  }

  let params = command.params
  if (spec.paramsSchema) {
    const parsed = safeParseRuntimeSchema(spec.paramsSchema, command.params)
    if (!parsed.success) {
      return {
        ok: false,
        code: "invalid_params",
        reason: "操作参数不符合 schema",
      }
    }
    try {
      // Both instant and confirmed actions receive the same JSON representation.
      params = cloneSerializableCommandParams(parsed.data)
    } catch {
      return { ok: false, code: "invalid_params", reason: "操作参数无法序列化。" }
    }
  }
  if (options.confirmedParams) {
    try {
      // Neither a mutable schema result nor the caller's preview can replace the checked payload during authorization.
      if (stableStringify(params) !== stableStringify(options.confirmedParams)) {
        return { ok: false, code: "confirmation_mismatch", reason: "操作参数已变化，请重新确认。" }
      }
    } catch {
      return { ok: false, code: "invalid_params", reason: "无法核对确认参数。" }
    }
  }
  onParsed?.(params)

  const requiresConfirmation = needsConfirmation(spec)
  if (requiresConfirmation) {
    if (command.anchor.focusRevision !== snapshot.focusRevision) {
      return {
        ok: false,
        code: "focus_changed",
        reason: "焦点或选择已变化，请重新确认操作目标",
      }
    }
    if (spec.risk === "high" && options.confirmation?.confirmedBy === "voice") {
      return { ok: false, code: "policy_denied", reason: "高风险操作需要通过文字或按钮确认。" }
    }
    const confirmationValidation = validateConfirmationGrant(options.confirmation, command, spec.confirmation?.expiresInMs)
    if (!confirmationValidation.ok) return confirmationValidation
  }

  if (spec.authorize) {
    if (options.signal?.aborted) return { ok: false, code: "turn_inactive", reason: "操作已取消" }
    let authorization: boolean | ValidationResult
    try {
      authorization = await spec.authorize({
        actionId: spec.id,
        command,
        turnId: command.turnId,
        target,
        snapshot,
        signal: options.signal,
        candidate: options.candidate,
        utterance: options.utterance,
      })
    } catch {
      return { ok: false, code: "authorization_denied", reason: "未能核实操作权限" }
    }

    if (authorization !== true && !(authorization && typeof authorization === "object" &&
        typeof authorization.ok === "boolean")) {
      return {
        ok: false,
        code: "authorization_denied",
        reason: "当前策略不允许执行该操作",
      }
    }

    if (authorization && typeof authorization === "object" && "ok" in authorization) {
      return authorization
    }
  }

  return { ok: true }
}

function getDomainAnchorValidationOptions(
  spec: RegisteredActionSpec,
  options: Pick<DispatchCommandOptions, "allowIrrelevantAnchorStateDrift">
): CommandAnchorValidationOptions {
  if (spec.stalePolicy?.mode === "strict") {
    return { allowIrrelevantStateDrift: false }
  }
  if (spec.stalePolicy?.mode === "revalidate") {
    return {
      allowIrrelevantStateDrift: true,
      stateKeys: spec.stalePolicy.stateKeys,
    }
  }
  return { allowIrrelevantStateDrift: options.allowIrrelevantAnchorStateDrift === true }
}

type CommandAnchorValidationOptions = {
  allowIrrelevantStateDrift?: boolean
  stateKeys?: string[]
}

export function validateCommandAnchor(
  snapshot: InteractionSnapshot,
  command: CommandEnvelope,
  options: CommandAnchorValidationOptions = {}
): ValidationResult {
  if (!command.anchor) {
    return {
      ok: false,
      code: "missing_anchor",
      reason: "缺少原始 Snapshot anchor",
    }
  }

  if (command.anchor.contextHash !== snapshot.contextHash) {
    return {
      ok: false,
      code: "context_changed",
      reason: "界面上下文已变化，请重新确认操作目标",
    }
  }

  if (command.anchor.contextEpoch !== snapshot.contextEpoch) {
    return {
      ok: false,
      code: "context_changed",
      reason: "界面上下文已变化，请重新确认操作目标",
    }
  }

  if (command.anchor.stateVersion !== snapshot.stateVersion) {
    if (canAcceptIrrelevantStateDrift(snapshot, command, options)) {
      return { ok: true }
    }
    return {
      ok: false,
      code: "state_changed",
      reason: "界面状态已变化，请重新确认操作目标",
    }
  }

  return { ok: true }
}

function canAcceptIrrelevantStateDrift(
  snapshot: InteractionSnapshot,
  command: CommandEnvelope,
  options: CommandAnchorValidationOptions
): boolean {
  if (
    options.allowIrrelevantStateDrift === true &&
    command.anchor.stateVersion < snapshot.stateVersion &&
    command.anchor.contextHash === snapshot.contextHash &&
    command.anchor.contextEpoch === snapshot.contextEpoch &&
    command.anchor.focusRevision === snapshot.focusRevision
  ) {
    const target = snapshot.visibleObjects.find((object) => object.id === command.targetId)
    return target ? stateKeysMatchAnchor(target, command, options.stateKeys) : false
  }
  return false
}

function stateKeysMatchAnchor(
  target: InteractionObject,
  command: CommandEnvelope,
  stateKeys: string[] | undefined
): boolean {
  if (!stateKeys?.length) return true
  const anchorFingerprints = command.anchor.objectStateFingerprints
  const targetFingerprints = anchorFingerprints?.[target.id]
  if (!anchorFingerprints || !targetFingerprints) return false

  for (const key of stateKeys) {
    const previous =
      targetFingerprints[key] ??
      fingerprintInteractionStateKey({ ...target, state: {} }, key)
    if (previous !== fingerprintInteractionStateKey(target, key)) {
      return false
    }
  }
  return true
}

export function buildCommandActionPayload(
  command: Extract<CommandEnvelope, { kind: "domain" }>,
  params: Record<string, unknown> = command.params as Record<string, unknown>
): ActionPayload {
  return {
    ...params,
    type: command.actionId,
  }
}

export function normalizeLegacyExecution(
  execution: void | ActionExecutionResult
): ActionExecutionResult {
  return execution ?? { status: "unverified", reason: "Legacy executor returned void." }
}

export class CommandConflictLock {
  private readonly activeKeys = new Set<string>()

  isLocked(key: string): boolean {
    return this.activeKeys.has(key)
  }

  async run<T>(key: string | undefined, task: () => Promise<T> | T): Promise<T> {
    if (!key) return task()
    if (this.activeKeys.has(key)) {
      throw new Error(`Command conflict lock is already active for ${key}`)
    }

    this.activeKeys.add(key)
    try {
      return await task()
    } finally {
      this.activeKeys.delete(key)
    }
  }
}

function validateTargetEnabled(target: InteractionObject): ValidationResult {
  if (target.state?.enabled === false || target.state?.disabled === true) {
    return {
      ok: false,
      code: "target_disabled",
      reason: "当前目标不可用",
    }
  }

  return { ok: true }
}

function confirmationMatchesCommand(
  confirmation: ConfirmationGrant | undefined,
  command: CommandEnvelope
): boolean {
  return confirmationGrantMatchesCommand(confirmation, command)
}

function validateConfirmationGrant(
  confirmation: ConfirmationGrant | undefined,
  command: CommandEnvelope,
  expiresInMs = 30_000
): ValidationResult {
  if (!confirmation) {
    return {
      ok: false,
      code: "confirmation_required",
      reason: "该操作需要确认",
    }
  }

  const deadline = command.createdAt + expiresInMs
  if (!Number.isFinite(deadline) || deadline <= Date.now() ||
      (confirmation.expiresAt !== undefined && (!Number.isFinite(confirmation.expiresAt) ||
       confirmation.expiresAt <= Date.now()))) {
    return {
      ok: false,
      code: "confirmation_expired",
      reason: "确认已过期，请重新确认",
    }
  }

  if (!confirmationMatchesCommand(confirmation, command)) {
    return {
      ok: false,
      code: "confirmation_mismatch",
      reason: "确认内容与当前命令不匹配",
    }
  }

  return { ok: true }
}

function bindingIsCurrent(command: CommandEnvelope): boolean {
  try {
    const binding = createDecisionBinding({
      turnId: command.turnId,
      source: command.source,
      createdAt: command.createdAt,
      kind: command.kind,
      targetId: command.targetId,
      actionIdOrPrimitive: command.kind === "domain" ? command.actionId : command.primitiveAction,
      params: command.params,
      anchor: command.anchor,
    })
    return command.decisionBinding?.canonical === binding.canonical &&
      command.decisionBinding.fingerprint === binding.fingerprint
  } catch {
    return false
  }
}

// Authorization and policy adapters can yield to a newer UI. Never refresh an old decision's anchor.
export function validateBeforeExecution(
  snapshot: InteractionSnapshot,
  command: CommandEnvelope,
  options: DispatchCommandOptions
): ValidationResult {
  const current = options.getSnapshot?.() ?? snapshot
  const spec = command.kind === "domain" ? snapshot.actionSpecs[command.actionId] : undefined
  if (needsConfirmation(spec)) {
    const grant = validateConfirmationGrant(options.confirmation, command, spec?.confirmation?.expiresInMs)
    if (!grant.ok) return grant
  }
  const anchor = validateCommandAnchor(current, command, spec ? getDomainAnchorValidationOptions(spec, options) : {})
  if (!anchor.ok) return anchor
  if (current.focusRevision !== command.anchor.focusRevision) {
    return { ok: false, code: "focus_changed", reason: "焦点或选择已变化，请重新确认操作目标" }
  }
  const target = current.visibleObjects.find(object => object.id === command.targetId)
  if (!target) return { ok: false, code: "target_missing", reason: "操作目标已不可见" }
  const before = snapshot.visibleObjects.find(object => object.id === command.targetId)
  if (before?.entity?.type !== target.entity?.type || before?.entity?.id !== target.entity?.id ||
      before?.role !== target.role) {
    return { ok: false, code: "state_changed", reason: "操作目标已变化" }
  }
  const enabled = validateTargetEnabled(target)
  if (!enabled.ok) return enabled
  if (command.kind === "domain") {
    const live = current.actionSpecs[command.actionId]
    if (!spec || !live || live.execute !== spec.execute || live.authorize !== spec.authorize ||
        live.paramsSchema !== spec.paramsSchema || live.executeScope !== spec.executeScope ||
        !actionMatchesObject(live, target) || !target.actions?.includes(command.actionId)) {
      return { ok: false, code: "capability_missing", reason: "目标的可用操作已变化" }
    }
    // A stable executor can outlive a change in permissions while authorization is pending.
    if ((command.source.modelGenerated && live.modelCallable !== true) ||
        (command.source.modality === "voice" && live.voiceCallable === false) ||
        live.risk !== spec.risk ||
        stableStringify(live.stalePolicy ?? null) !== stableStringify(spec.stalePolicy ?? null)) {
      return { ok: false, code: "policy_denied", reason: "操作权限或风险已变化，请重新发起操作。" }
    }
    if (needsConfirmation(live)) {
      if (!options.confirmation) {
        return { ok: false, code: "policy_denied", reason: "该操作现在需要确认，请重新发起操作。" }
      }
      const grant = validateConfirmationGrant(options.confirmation, command, live.confirmation?.expiresInMs)
      if (!grant.ok) return grant
    }
    if (live.availableWhen && !live.availableWhen({
      actionId: live.id, target, snapshot: current, candidate: options.candidate, utterance: options.utterance,
    })) {
      return { ok: false, code: "unavailable", reason: "当前目标已不支持该操作" }
    }
    return validateCommandScope(current, target, live)
  } else if (!normalizePrimitiveActions(target.primitiveActions)?.includes(command.primitiveAction)) {
    return { ok: false, code: "capability_missing", reason: "目标的控件操作已变化" }
  }
  return validateCommandScope(current, target, spec)
}

function resolveConflictKey(
  spec: RegisteredActionSpec,
  context: ActionContext
): string | undefined {
  if (typeof spec.conflictKey === "function") return spec.conflictKey(context)
  if (typeof spec.conflictKey === "string") return spec.conflictKey
  return `${spec.id}:${context.target.id}`
}

function normalizeExecutionResult(
  command: CommandEnvelope,
  execution: ActionExecutionResult
): DispatchResult {
  const base = {
    ok: execution.status !== "rejected",
    commandId: command.commandId,
    turnId: command.turnId,
    targetId: command.targetId,
    actionId: command.kind === "domain" ? command.actionId : undefined,
    primitiveAction: command.kind === "primitive" ? command.primitiveAction : undefined,
    execution,
  }

  if (execution.status === "changed") {
    return {
      ...base,
      ok: true,
      status: "committed",
    }
  }

  if (execution.status === "unverified") {
    return {
      ...base,
      ok: true,
      status: "unverified",
    }
  }

  if (execution.status === "pending") {
    return {
      ...base,
      ok: true,
      status: "pending",
    }
  }

  if (execution.status === "noop") {
    return {
      ...base,
      ok: true,
      status: "noop",
    }
  }

  if (execution.status === "unchanged") {
    return {
      ...base,
      ok: true,
      status: "noop",
    }
  }

  if (execution.status === "failed") {
    return {
      ...base,
      ok: false,
      status: "failed",
      error: {
        code: "execution_failed",
        message: execution.reason ?? "Execution failed.",
        cause: execution.error,
      },
    }
  }

  return {
    ...base,
    ok: false,
    status: "rejected",
    error: {
      code: execution.status === "unsupported" ? "unsupported_primitive" : execution.code ?? "rejected",
      message: execution.reason,
    },
  }
}

function createRejectedResult(command: CommandEnvelope, validation: ValidationResult): DispatchResult {
  const status =
    !validation.ok && validation.code === "confirmation_required"
      ? "confirmation_required"
      : "rejected"

  return {
    ok: false,
    status,
    commandId: command.commandId,
    turnId: command.turnId,
    targetId: command.targetId,
    actionId: command.kind === "domain" ? command.actionId : undefined,
    primitiveAction: command.kind === "primitive" ? command.primitiveAction : undefined,
    validation,
    error: validation.ok
      ? undefined
      : {
          code: validation.code ?? "rejected",
          message: validation.reason,
        },
  }
}

function createCancelledResult(command: CommandEnvelope): DispatchResult {
  return {
    ok: false,
    status: "cancelled",
    commandId: command.commandId,
    turnId: command.turnId,
    targetId: command.targetId,
    actionId: command.kind === "domain" ? command.actionId : undefined,
    primitiveAction: command.kind === "primitive" ? command.primitiveAction : undefined,
    error: {
      code: "dispatch_cancelled",
      message: "Dispatch was cancelled before a committed side effect.",
    },
  }
}

function emitPhase(options: DispatchCommandOptions, event: DispatchPhaseEvent): void {
  options.onPhase?.(event)
}
