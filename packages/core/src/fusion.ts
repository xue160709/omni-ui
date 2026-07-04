import { actionMatchesObject } from "./action-registry"
import { normalizePrimitiveAction, normalizePrimitiveActions } from "./primitive"
import { validateCommandScope } from "./scope"
import { temporalDecay, type FusionContext } from "./fusion-context"
import type {
  FusionEvidence,
  InteractionDecision,
  RankedInteractionCandidate,
  SemanticIntentHypothesis,
} from "./turn"
import type { InteractionObject, InteractionSnapshot, PrimitiveAction } from "./types"

export type FusionRankerInput = InteractionSnapshot | FusionContext

export type FusionWeights = {
  hypothesisConfidence: number
  eventWindowBeforeMs: number
  eventWindowAfterMs: number
  explicitId: number
  exactLabel: number
  exactAlias: number
  ordinal: number
  labelContains: number
  aliasContains: number
  guiSelection: number
  semanticFocus: number
  inputFocus: number
  recentGuiTarget: number
  recentGuiTargetHalfLifeMs: number
  recentGuiTargetMaxAgeMs: number
  pointerActivation: number
  pointerActivationHalfLifeMs: number
  modelSuggestedTarget: number
  actionCompatibility: number
  /**
   * 中文：rule-first 模式下，跳过模型 resolver 组前要求“规则融合已就绪”的最低决策假设置信度。
   * English: rule-first mode's minimum decision-hypothesis confidence required to skip the model resolver group once rule fusion is ready.
   */
  ruleFirstShortCircuitMinConfidence: number
  /**
   * 中文：llm-first 模式下，跳过规则 resolver 组前要求“模型融合已就绪”的最低决策假设置信度。
   * English: llm-first mode's minimum decision-hypothesis confidence required to skip the rule resolver group once model fusion is ready.
   */
  llmFirstShortCircuitMinConfidence: number
  /**
   * 中文：rule-first 模式下，判定“模型已给出可信回退”所需的最低假设置信度。
   * English: rule-first mode's minimum hypothesis confidence to treat a model resolver's answer as a trustworthy fallback.
   */
  modelFallbackMinConfidence: number
  /**
   * 中文：模型已给出可信回退时，规则假设的置信度按此系数衰减（而非直接丢弃），仍允许强 GUI 证据让规则候选胜出。
   * English: When the model provides a trustworthy fallback, rule hypotheses are damped by this factor (not dropped), so strong GUI evidence can still let a rule candidate win.
   */
  ruleFallbackDampingFactor: number
  /**
   * 中文：显式引用 + 领域 action 兼容性证据同时命中时，跳过“分数太接近需要澄清”检查所需的最低分数。
   * English: Minimum score required to bypass the "scores too close, needs clarification" check when both explicit-id and action-compatibility evidence hit.
   */
  explicitDomainWinnerMinScore: number
}

export const defaultFusionWeights: FusionWeights = {
  hypothesisConfidence: 0.55,
  eventWindowBeforeMs: 1_500,
  eventWindowAfterMs: 300,
  explicitId: 0.35,
  exactLabel: 0.25,
  exactAlias: 0.22,
  ordinal: 0.24,
  labelContains: 0.14,
  aliasContains: 0.12,
  guiSelection: 0.2,
  semanticFocus: 0.24,
  inputFocus: 0.08,
  recentGuiTarget: 0.18,
  recentGuiTargetHalfLifeMs: 15_000,
  recentGuiTargetMaxAgeMs: 60_000,
  pointerActivation: 0.24,
  pointerActivationHalfLifeMs: 2_500,
  modelSuggestedTarget: 0.08,
  actionCompatibility: 0.15,
  ruleFirstShortCircuitMinConfidence: 0.8,
  llmFirstShortCircuitMinConfidence: 0.7,
  modelFallbackMinConfidence: 0.7,
  ruleFallbackDampingFactor: 0.5,
  explicitDomainWinnerMinScore: 0.999,
}

export type FusionRankerOptions = {
  minAutoExecuteScore?: number
  minClarificationCandidateScore?: number
  minConfidenceMargin?: number
  weights?: Partial<FusionWeights>
  now?: number
  referenceAt?: number
  /** @deprecated Use minAutoExecuteScore. */
  minimumScore?: number
  /** @deprecated Use minConfidenceMargin. */
  margin?: number
}

export type FusionRankerResult =
  | {
      status: "ready"
      decision: InteractionDecision
      candidates: RankedInteractionCandidate[]
    }
  | {
      status: "needs_clarification"
      candidates: RankedInteractionCandidate[]
      reason: string
    }
  | {
      status: "not_found"
      candidates: RankedInteractionCandidate[]
      reason: string
    }

export function rankInteractionCandidates(
  input: FusionRankerInput,
  hypotheses: SemanticIntentHypothesis[],
  options: FusionRankerOptions = {}
): FusionRankerResult {
  const snapshot = getFusionSnapshot(input)
  const now = getFusionNow(input, options)
  const candidates = hypotheses.flatMap((hypothesis) =>
    createCandidatesForHypothesis(input, hypothesis, options)
  )
  const hypothesisConfidence = new Map(
    hypotheses.map((hypothesis) => [hypothesis.id, hypothesis.confidence])
  )
  const deduped = dedupeCandidates(candidates, hypothesisConfidence)
  const accepted = deduped
    .filter((candidate) => !candidate.rejected)
    .sort(
      (a, b) =>
        b.score - a.score ||
        (hypothesisConfidence.get(b.hypothesisId) ?? 0) -
          (hypothesisConfidence.get(a.hypothesisId) ?? 0)
    )

  if (accepted.length === 0) {
    const actionAmbiguous = deduped.some(
      (candidate) => candidate.rejected?.code === "missing_action"
    )
    return {
      status: actionAmbiguous ? "needs_clarification" : "not_found",
      candidates: deduped,
      reason: actionAmbiguous ? "action_ambiguous" : "没有通过硬性校验的候选目标",
    }
  }

  const minAutoExecuteScore = options.minAutoExecuteScore ?? options.minimumScore ?? 0.82
  const minClarificationCandidateScore = options.minClarificationCandidateScore ?? 0.45
  const minConfidenceMargin = options.minConfidenceMargin ?? options.margin ?? 0.12
  const [top, second] = accepted

  if (top.score < minClarificationCandidateScore) {
    return {
      status: "not_found",
      candidates: deduped,
      reason: "候选置信度不足",
    }
  }

  if (top.score < minAutoExecuteScore) {
    return {
      status: "needs_clarification",
      candidates: deduped,
      reason: "候选置信度不足",
    }
  }

  if (
    second &&
    top.score - second.score < minConfidenceMargin &&
    !isPerfectExplicitDomainWinner(top, second, resolveFusionWeights(options))
  ) {
    return {
      status: "needs_clarification",
      candidates: accepted.slice(0, 5),
      reason: "存在多个相近候选，需要澄清",
    }
  }

  return {
    status: "ready",
    candidates: deduped,
    decision: {
      candidateId: top.id,
      hypothesisId: top.hypothesisId,
      targetId: top.targetId,
      actionId: top.actionId,
      primitiveAction: top.primitiveAction,
      params: top.params,
      score: top.score,
      confidenceMargin: second ? top.score - second.score : top.score,
      evidence: top.evidence,
      contextEpoch: snapshot.contextEpoch,
      decidedAt: now,
    },
  }
}

// 中文：显式引用 + 领域 action 兼容性两条证据同时命中，且分数已顶格，通常意味着这是一个被 manifest/规则明确声明过的
// 领域目标（如导航路由），而非碰巧同名的裸 DOM 按钮回退项。这类目标不应该因为和一个弱回退候选分数接近就被打回澄清。
// English: When both explicit-id and action-compatibility evidence hit and the score is already capped, the winner
// is almost certainly a domain target explicitly declared via manifest/rules (e.g. a navigation route), not a
// same-labeled raw DOM fallback button. Such a target should not be forced into clarification just because a weak
// fallback candidate happens to sit close in score.
function isPerfectExplicitDomainWinner(
  top: RankedInteractionCandidate,
  second: RankedInteractionCandidate,
  weights: FusionWeights
): boolean {
  return (
    top.score >= weights.explicitDomainWinnerMinScore &&
    top.score > second.score &&
    Boolean(top.actionId) &&
    !top.primitiveAction &&
    top.evidence.some((item) => item.type === "explicit_id") &&
    top.evidence.some((item) => item.type === "action_compatibility")
  )
}

function createCandidatesForHypothesis(
  input: FusionRankerInput,
  hypothesis: SemanticIntentHypothesis,
  options: FusionRankerOptions = {}
): RankedInteractionCandidate[] {
  const snapshot = getFusionSnapshot(input)
  const targets = resolveHypothesisTargets(input, hypothesis, options)

  return targets.map((target, index) => {
    const weights = resolveFusionWeights(options)
    const action = resolveCandidateAction(snapshot, target, hypothesis)
    const actionId = action.actionId
    const primitiveAction = action.primitiveAction
    const evidence = scoreEvidence(input, target, hypothesis, index, options)
    const score = clamp01(
      hypothesis.confidence * weights.hypothesisConfidence +
        evidence.reduce((sum, item) => sum + item.score, 0)
    )
    const rejected = hardReject(snapshot, target, actionId, primitiveAction)

    return {
      id: `${hypothesis.id}:${target.id}:${actionId ?? primitiveAction ?? "none"}`,
      hypothesisId: hypothesis.id,
      targetId: target.id,
      actionId,
      primitiveAction,
      params: hypothesis.slots,
      score,
      evidence,
      rejected,
    }
  })
}

function resolveCandidateAction(
  snapshot: InteractionSnapshot,
  target: InteractionObject,
  hypothesis: SemanticIntentHypothesis
): { actionId?: string; primitiveAction?: PrimitiveAction } {
  const actionHint = hypothesis.actionHint
  if (actionHint) {
    const normalizedPrimitiveHint = normalizePrimitiveAction(actionHint)
    if (snapshot.actionSpecs[actionHint]) return { actionId: actionHint }
    if (normalizePrimitiveActions(target.primitiveActions)?.includes(normalizedPrimitiveHint)) {
      return { primitiveAction: normalizedPrimitiveHint }
    }
    return { primitiveAction: normalizedPrimitiveHint }
  }

  const eligibleDomainActions = (target.actions ?? [])
    .map((actionId) => snapshot.actionSpecs[actionId])
    .filter((spec): spec is NonNullable<typeof spec> => Boolean(spec))
    .filter((spec) => actionMatchesObject(spec, target))
    .filter((spec) => spec.implicitSelection?.enabled === true)
    .filter((spec) => (spec.risk ?? "medium") === "low")
    .filter((spec) => {
      const modality = hypothesis.source === "llm" ? "assistant" : "voice"
      return !spec.implicitSelection?.modalities || spec.implicitSelection.modalities.includes(modality)
    })

  if (eligibleDomainActions.length === 1) {
    return { actionId: eligibleDomainActions[0].id }
  }

  return {}
}

function resolveHypothesisTargets(
  input: FusionRankerInput,
  hypothesis: SemanticIntentHypothesis,
  options: FusionRankerOptions = {}
): InteractionObject[] {
  const snapshot = getFusionSnapshot(input)
  const focus = getFusionFocus(input)
  const reference = hypothesis.targetReference

  if (reference.kind === "explicit_id") {
    return snapshot.visibleObjects.filter((object) => object.id === reference.objectId)
  }

  if (reference.kind === "focused") {
    if (reference.focus === "selection") {
      const selected = new Set(focus.selectedObjectIds)
      return snapshot.visibleObjects.filter((object) => selected.has(object.id))
    }
    const target =
      reference.focus === "input"
        ? focus.inputFocus
        : focus.semanticFocus
    return snapshot.visibleObjects.filter((object) => object.id === target?.objectId)
  }

  if (reference.kind === "recent") {
    const offset = reference.offset ?? 0
    const referenceAt = getFusionReferenceAt(input, options)
    const weights = resolveFusionWeights(options)
    const target = focus.recentTargets.filter((item) =>
      isRecentFocusTarget(item.timestamp, referenceAt, weights)
    )[offset]
    return snapshot.visibleObjects.filter((object) => object.id === target?.objectId)
  }

  if (reference.kind === "ordinal") {
    const indexed = snapshot.visibleObjects.filter((object) => object.state?.index === reference.index)
    if (indexed.length) return indexed
    const fallback = resolveVisibleOrderOrdinalTarget(snapshot, reference.index, reference.scopeHint)
    return fallback ? [fallback] : []
  }

  if (reference.kind === "deictic") {
    const referenceAt = getFusionReferenceAt(input, options)
    const weights = resolveFusionWeights(options)
    const targetIds = [
      focus.semanticFocus?.objectId,
      ...focus.recentTargets
        .filter((item) => isRecentFocusTarget(item.timestamp, referenceAt, weights))
        .map((item) => item.objectId),
    ].filter((id): id is string => Boolean(id))
    return [...new Set(targetIds)]
      .map((targetId) => snapshot.visibleObjects.find((object) => object.id === targetId))
      .filter((object): object is InteractionObject => Boolean(object))
      .filter((object) => matchesDeicticExpression(object, reference.expression))
  }

  if (reference.kind === "label") {
    const query = normalize(reference.text)
    return snapshot.visibleObjects.filter((object) =>
      [object.label, ...(object.aliases ?? [])]
        .filter((value): value is string => typeof value === "string")
        .some((value) => {
          const name = normalize(value)
          return name === query || name.includes(query) || query.includes(name)
        })
    )
  }

  if (hypothesis.modelTargetIdHint) {
    return snapshot.visibleObjects.filter((object) => object.id === hypothesis.modelTargetIdHint)
  }

  return snapshot.visibleObjects.filter((object) => object.type !== "page")
}

function scoreEvidence(
  input: FusionRankerInput,
  target: InteractionObject,
  hypothesis: SemanticIntentHypothesis,
  index: number,
  options: FusionRankerOptions = {}
): FusionEvidence[] {
  const focus = getFusionFocus(input)
  const events = getFusionEvents(input)
  const referenceAt = getFusionReferenceAt(input, options)
  const weights = resolveFusionWeights(options)
  const evidence: FusionEvidence[] = []
  const reference = hypothesis.targetReference

  if (reference.kind === "explicit_id") evidence.push({ type: "explicit_id", score: weights.explicitId, objectId: target.id })
  if (reference.kind === "label") evidence.push(...scoreLabelEvidence(target, reference.text, weights))
  if (reference.kind === "ordinal") evidence.push({ type: "ordinal", score: weights.ordinal, objectId: target.id })
  if (focus.selectedObjectIds.includes(target.id)) evidence.push({ type: "gui_selection", score: weights.guiSelection, objectId: target.id })
  if (focus.semanticFocus?.objectId === target.id) evidence.push({ type: "semantic_focus", score: weights.semanticFocus, objectId: target.id })
  if (focus.inputFocus?.objectId === target.id) evidence.push({ type: "input_focus", score: weights.inputFocus, objectId: target.id })
  const recentFocus = focus.recentTargets.find((item) =>
    item.objectId === target.id && isRecentFocusTarget(item.timestamp, referenceAt, weights)
  )
  if (recentFocus) {
    evidence.push({
      type: "recent_gui_target",
      score:
        weights.recentGuiTarget *
        temporalDecay(recentFocus.timestamp, referenceAt, weights.recentGuiTargetHalfLifeMs),
      objectId: target.id,
      timestamp: recentFocus.timestamp,
    })
  }
  const pointerEvent = [...events]
    .reverse()
    .find((event) => event.target === target.id && event.type === "gui.pointer.activated")
  if (pointerEvent) {
    evidence.push({
      type: "recent_gui_target",
      score:
        weights.pointerActivation *
        temporalDecay(pointerEvent.timestamp, referenceAt, weights.pointerActivationHalfLifeMs),
      objectId: target.id,
      eventId: pointerEvent.id,
      timestamp: pointerEvent.timestamp,
    })
  }
  if (hypothesis.modelTargetIdHint === target.id) evidence.push({ type: "model_suggested_target", score: weights.modelSuggestedTarget, objectId: target.id })
  const normalizedPrimitiveHint = hypothesis.actionHint
    ? normalizePrimitiveAction(hypothesis.actionHint)
    : undefined
  if (
    target.actions?.includes(hypothesis.actionHint ?? "") ||
    (normalizedPrimitiveHint && normalizePrimitiveActions(target.primitiveActions)?.includes(normalizedPrimitiveHint))
  ) evidence.push({ type: "action_compatibility", score: weights.actionCompatibility, objectId: target.id })

  return evidence
}

function scoreLabelEvidence(
  target: InteractionObject,
  text: string,
  weights: FusionWeights
): FusionEvidence[] {
  const query = normalize(text)
  const evidence: FusionEvidence[] = []
  const label = typeof target.label === "string" ? normalize(target.label) : ""

  if (label) {
    if (label === query) {
      evidence.push({ type: "exact_label", score: weights.exactLabel, objectId: target.id })
    } else if (label.includes(query) || query.includes(label)) {
      evidence.push({
        type: "text_contains",
        score: weights.labelContains,
        objectId: target.id,
        detail: "label_contains",
      })
    }
  }

  for (const alias of target.aliases ?? []) {
    const normalizedAlias = normalize(alias)
    if (!normalizedAlias) continue
    if (normalizedAlias === query) {
      evidence.push({ type: "exact_alias", score: weights.exactAlias, objectId: target.id })
    } else if (normalizedAlias.includes(query) || query.includes(normalizedAlias)) {
      evidence.push({
        type: "text_contains",
        score: weights.aliasContains,
        objectId: target.id,
        detail: "alias_contains",
      })
    }
  }

  return evidence
}

function resolveVisibleOrderOrdinalTarget(
  snapshot: InteractionSnapshot,
  index: number,
  scopeHint: string | undefined
): InteractionObject | undefined {
  if (index < 1) return undefined
  return snapshot.visibleObjects
    .filter((object) => object.type !== "page")
    .filter((object) => matchesOrdinalScopeHint(object, scopeHint))
    .at(index - 1)
}

function matchesOrdinalScopeHint(
  object: InteractionObject,
  scopeHint: string | undefined
): boolean {
  if (!scopeHint) return true
  const query = normalize(scopeHint)
  if (!query) return true
  return [
    object.role,
    object.type,
    object.entity?.type,
    object.label,
    ...(object.aliases ?? []),
  ]
    .filter((value): value is string => typeof value === "string")
    .some((value) => {
      const normalized = normalize(value)
      return normalized.includes(query) || query.includes(normalized)
    })
}

function isRecentFocusTarget(
  timestamp: number,
  referenceAt: number,
  weights: FusionWeights
): boolean {
  if (referenceAt <= 0) return true
  return referenceAt - timestamp <= weights.recentGuiTargetMaxAgeMs
}

function matchesDeicticExpression(object: InteractionObject, expression: string): boolean {
  const normalized = normalize(expression)
  if (!normalized) return true
  if (/^(这个|这|那个|那|它|this|that|it)$/.test(normalized)) return true

  if (/按钮|按键|button/.test(normalized)) {
    return ["button", "menuitem", "command_item", "tab"].includes(object.role)
  }
  if (/行|项|条|任务|todo|item|row/.test(normalized)) {
    return object.role === "list_item" || object.role === "row" || object.entity?.type === "task"
  }
  if (/输入框|文本框|搜索框|input|field|textbox|search/.test(normalized)) {
    return ["textbox", "searchbox", "combobox"].includes(object.role)
  }
  if (/选项|option/.test(normalized)) {
    return object.role === "option"
  }
  if (/开关|switch/.test(normalized)) {
    return object.role === "switch"
  }
  if (/弹窗|对话框|dialog|modal/.test(normalized)) {
    return object.role === "dialog"
  }

  const entityType = object.entity?.type
  return entityType ? normalized.includes(normalize(entityType)) : true
}

function hardReject(
  snapshot: InteractionSnapshot,
  target: InteractionObject,
  actionId: string | undefined,
  primitiveAction: PrimitiveAction | undefined
): RankedInteractionCandidate["rejected"] {
  if (target.state?.enabled === false || target.state?.disabled === true) {
    return { code: "target_disabled", reason: "目标不可用" }
  }

  if (actionId) {
    const spec = snapshot.actionSpecs[actionId]
    if (!spec) return { code: "missing_action", reason: "动作未注册" }
    if (!actionMatchesObject(spec, target)) {
      return { code: "action_target_mismatch", reason: "动作与目标不匹配" }
    }
    if (!target.actions?.includes(actionId)) {
      return { code: "capability_missing", reason: "目标未暴露动作能力" }
    }
    const scope = validateCommandScope(snapshot, target, spec)
    if (!scope.ok) return { code: scope.code ?? "scope_denied", reason: scope.reason }
    return undefined
  }

  if (primitiveAction) {
    const normalizedPrimitiveAction = normalizePrimitiveActions([primitiveAction])?.[0]
    if (
      !normalizedPrimitiveAction ||
      !normalizePrimitiveActions(target.primitiveActions)?.includes(normalizedPrimitiveAction)
    ) {
      return { code: "capability_missing", reason: "目标未暴露 primitive 能力" }
    }
    const scope = validateCommandScope(snapshot, target)
    if (!scope.ok) return { code: scope.code ?? "scope_denied", reason: scope.reason }
    return undefined
  }

  return { code: "missing_action", reason: "候选没有可执行动作" }
}

function dedupeCandidates(
  candidates: RankedInteractionCandidate[],
  hypothesisConfidence: Map<string, number>
): RankedInteractionCandidate[] {
  const byKey = new Map<string, RankedInteractionCandidate>()
  for (const candidate of candidates) {
    const key = stableCandidateKey(candidate)
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, candidate)
      continue
    }
    const winner =
      candidate.score > existing.score ||
      (candidate.score === existing.score &&
        (hypothesisConfidence.get(candidate.hypothesisId) ?? 0) >
          (hypothesisConfidence.get(existing.hypothesisId) ?? 0))
        ? candidate
        : existing
    byKey.set(key, {
      ...winner,
      score: Math.max(existing.score, candidate.score),
      evidence: mergeEvidence(existing.evidence, candidate.evidence),
      rejected: existing.rejected && !candidate.rejected ? undefined : existing.rejected,
    })
  }
  return [...byKey.values()]
}

function stableCandidateKey(candidate: RankedInteractionCandidate): string {
  return JSON.stringify({
    targetId: candidate.targetId,
    actionId: candidate.actionId,
    primitiveAction: candidate.primitiveAction,
    params: candidate.params,
  })
}

function mergeEvidence(
  left: RankedInteractionCandidate["evidence"],
  right: RankedInteractionCandidate["evidence"]
): RankedInteractionCandidate["evidence"] {
  const byKey = new Map<string, RankedInteractionCandidate["evidence"][number]>()
  for (const item of [...left, ...right]) {
    byKey.set(`${item.type}:${item.objectId ?? ""}:${item.eventId ?? ""}:${item.detail ?? ""}`, item)
  }
  return [...byKey.values()]
}

function getFusionSnapshot(input: FusionRankerInput): InteractionSnapshot {
  return isFusionContext(input) ? input.snapshot : input
}

function getFusionFocus(input: FusionRankerInput): InteractionSnapshot["unifiedFocus"] {
  return isFusionContext(input) ? input.focus : input.unifiedFocus
}

function getFusionEvents(input: FusionRankerInput): InteractionSnapshot["recentEvents"] {
  return isFusionContext(input) ? input.events : input.recentEvents
}

function getFusionNow(input: FusionRankerInput, options: FusionRankerOptions = {}): number {
  if (isFusionContext(input)) return input.now
  return options.now ?? latestSnapshotEventAt(input)
}

function getFusionReferenceAt(input: FusionRankerInput, options: FusionRankerOptions = {}): number {
  if (isFusionContext(input)) return input.utterance.endedAt ?? input.utterance.finalAt
  return options.referenceAt ?? options.now ?? latestSnapshotEventAt(input)
}

function latestSnapshotEventAt(snapshot: InteractionSnapshot): number {
  return snapshot.recentEvents.reduce(
    (latest, event) => Math.max(latest, event.timestamp),
    0
  )
}

export function resolveFusionWeights(options: FusionRankerOptions = {}): FusionWeights {
  return {
    ...defaultFusionWeights,
    ...options.weights,
  }
}

function isFusionContext(input: FusionRankerInput): input is FusionContext {
  return "snapshot" in input && "utterance" in input && "focus" in input
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[，。！？、,.!?:：；;\s"'“”‘’]/g, "")
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}
