import {
  needsConfirmation,
  fitContext,
  parseSelector,
  type ContextBudget,
  type Selector,
  actionMatchesObject,
  conflictsWithOrdinal,
  deepFreeze,
  extractOrdinal,
  findBlockingModal,
  hasSelectionReference,
  hasSetReference,
  hasUnsupportedOrdinal,
  looksSensitive,
  isRuntimeSchema,
  ordinalMatches,
  preferRenderedEntities,
  splitReorderDestination,
  redactJsonValue,
  redactText,
  validateCommandScope,
  validateResolvedInteractionPolicy,
  type DispatchResult,
  type DispatchStatus,
  type ExecuteScope,
  type InteractionObject,
  type InteractionObjectType,
  type InteractionSnapshot,
  type InteractionSubmitResult,
  type ModelActionPolicy,
  type OperationLedger,
  type OperationRecord,
  type OperationStatus,
  type RegisteredActionSpec,
  type ResolvedInteraction,
  type RiskLevel,
} from "@xue160709/omni-ui-core/advanced"

export type AiBridgeJsonPrimitive = string | number | boolean | null
export type AiBridgeJsonValue = AiBridgeJsonPrimitive | AiBridgeJsonValue[] | { [key: string]: AiBridgeJsonValue }
export type AiBridgeJsonObject = { [key: string]: AiBridgeJsonValue }

export type AiBridgeBeginInput = { text: string }
export type AiBridgeProposal = { action: string; target: string; params?: AiBridgeJsonObject }
export type AiBridgeSelectorProposal = {
  action: string; selector: Exclude<Selector, { kind: "all" }>; params?: AiBridgeJsonObject
}
export type AiBridgeReceiptStatus =
  | Exclude<DispatchStatus, "confirmation_required">
  | "needs_confirmation"
  | "needs_clarification"

export type AiBridgeTargetSummary = {
  id: string
  role?: string
  label?: string
}

export type AiBridgeReceipt = {
  ok: boolean
  status: AiBridgeReceiptStatus
  turnId: string
  action?: string
  target?: AiBridgeTargetSummary
  code?: string
  reason?: string
  message?: string
  requestId?: string
  operationId?: string
  effectId?: string
  operationStatus?: OperationStatus
  expiresAt?: number
  candidates?: AiBridgeTargetSummary[]
}

export type AiBridgeContextTarget = {
  id: string
  type: InteractionObjectType
  role: string
  label?: string
  aliases?: string[]
  state?: Record<string, AiBridgeJsonValue>
  actions: string[]
}

export type AiBridgeContextAction = {
  id: string
  title?: string
  description?: string
  executeScope: ExecuteScope
  risk?: RiskLevel
  requiresConfirmation: boolean
  paramsHint?: AiBridgeJsonValue
}

export type AiBridgeContextFocus = {
  activeTargetId?: string
  semanticTargetId?: string
  inputTargetId?: string
  selectedTargetIds: string[]
  recentTargetIds: string[]
}

export type AiBridgeContextPage = {
  id: string
  title?: string
  state?: Record<string, AiBridgeJsonValue>
}

export type AiBridgeContext = {
  turnId: string
  utterance: string
  page?: AiBridgeContextPage
  activeModalId?: string
  focus: AiBridgeContextFocus
  targets: AiBridgeContextTarget[]
  actions: AiBridgeContextAction[]
  omittedTargetCount: number
  /** Only the count of eligible selections, never a truncated list posing as the whole set. */
  selectedCount: number
  omittedActionCount?: number
}

export type AiBridgePendingConfirmation = {
  turnId: string
  action: string
  actionTitle?: string
  target: AiBridgeTargetSummary
  paramsSummary?: Record<string, AiBridgeJsonValue>
  risk?: RiskLevel
  expiresAt: number
}

export type AiBridgeOptions = {
  /** Further restrict modelCallable actions. A trailing * matches a prefix. */
  allowedActionIds?: readonly string[]
  /** If set, only actions explicitly declaring one of these risk levels are eligible. */
  allowedRiskLevels?: readonly RiskLevel[]
  /** Additional levels. Medium and high risk always require confirmation. */
  requireConfirmationForRisk?: readonly RiskLevel[]
  /** Allowlisted target.state keys to expose; target.state is omitted by default. */
  stateKeys?: readonly string[]
  /** Allowlisted page.state keys to expose; page.state is omitted by default. */
  pageStateKeys?: readonly string[]
  /** Serializable descriptions keyed by action ID. Enforcement uses the local paramsSchema. */
  paramHints?: Readonly<Record<string, unknown>>
  /** Compact UTF-8/optional tokenizer budget for the complete serialized model context. */
  budget?: ContextBudget
  /** Host-provided per-action search terms for narrowing a large action table. Never grants an action. */
  actionTerms?: Readonly<Record<string, readonly string[]>>
  /** Default: up to three relevant targets. Explicit limits retain focus-first ordering. */
  maxObjects?: number
  /** Explicitly authorize non-private schema defaults for the local confirmation UI. */
  confirmationKeys?: Readonly<Record<string, readonly string[]>>
  /** Bound the lifetime of pending approvals. The runtime may set a shorter deadline. */
  confirmationTtlMs?: number
  onReceipt?: (receipt: AiBridgeReceipt) => void
  onOperationSettled?: (receipt: AiBridgeReceipt, record: Readonly<OperationRecord>) => void
}

type RawFocus = {
  semanticId?: string
  inputId?: string
  selectedIds: string[]
  recentIds: string[]
}

type StatusSpec = { ok: boolean; status: AiBridgeReceiptStatus; code?: string; reason?: string }

const ALLOWED_PROPOSAL_KEYS = new Set(["action", "target", "selector", "params"])
const FORBIDDEN_PARAM_KEYS = new Set([
  "expectedversion",
  "expectedstateversion",
  "expectedrevision",
  "expectedsnapshotid",
  "baseversion",
  "basestateversion",
  "stateversion",
  "localversion",
  "snapshotversion",
  "snapshotid",
  "contexthash",
  "contextepoch",
  "focusrevision",
  "rowversion",
  "entityversion",
  "optimisticversion",
  "anchor",
  "provenance",
  "decisionbinding",
  "commandid",
  "turnid",
  "requestid",
  "confirmed",
  "confirmation",
  "confirmedactionid",
  "forceconfirmation",
  "authorize",
  "authorized",
  "grant",
  "grantid",
  "modelgenerated",
  "resolverid",
  "resolverids",
])
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"])
const ACTIVE_OP_STATUSES = new Set<OperationStatus>(["in_flight", "running", "reconciling"])
const INPUT_ROLES = new Set(["textbox", "searchbox", "textarea", "password"])
const LIST_ROW_ROLES = new Set(["list_item", "listitem", "row"])
const ZH_DEICTIC_RE =
  /(?:(?:这个|那个)(?!\s*(?:星期|礼拜|周[一二三四五六日天末]|周(?!报)|季度|月(?!报)|年(?!报)|早上|上午|中午|下午|晚上|时候|时间|小时|分钟|工作日))|这项|那项|该项|此项|这一项|那一项|这条|那条|这一条|那一条|这行|那行|当前|它)/
const EN_DEMONSTRATIVE_RE =
  /\b(?:this|that)\b(?!\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|week|weekend|month|quarter|year|morning|afternoon|evening|night|time|hour|minute|day)\b)/i
const EN_IT_RE = /(?<![A-Za-z0-9_\u4e00-\u9fff])(?:it|It)(?![A-Za-z0-9_\u4e00-\u9fff])/
const PURE_ORDINAL_RE = /^第\s*[0-9零〇一二两三四五六七八九十百千万亿]+(?:个|项|条|行)?$/
const ZH_VALUE_PREP_RE =
  /(?:修改|更改|调整|设置|更新|变更|移动|挪动|推迟|延期|延迟|顺延|标记|改|设|调|移|挪|换|置)(?:成为?|为|到|至)/g
const ZH_SPLIT_VERB_RE =
  /(?:修改|更改|调整|设置|更新|变更|移动|挪动|推迟|延期|延迟|顺延|改|设|调|移|挪)([^到至成为]+?)(到|至|成为?)/g
const EN_VALUE_PREP_RE =
  /\b(?:move|change|set|update|reschedule|postpone|delay|defer|rename|mark|assign|switch)\b([\s\S]*)\b(to|into|as)\b/i
const MAX_JSON_DEPTH = 32

const hasDeicticPointer = (text: string): boolean =>
  ZH_DEICTIC_RE.test(text) || EN_DEMONSTRATIVE_RE.test(text) || EN_IT_RE.test(text)

// “处理这个” names the focus. “处理上周讨论的那一条” instead describes
// a record, which may have no connection to the current focus.
const hasDescriptiveReference = (text: string): boolean =>
  !hasSelectionReference(text) && !/当前的|刚选的|\bcurrent\b/i.test(text) &&
  /[^\s的]的\s*[那这](?:一)?(?:个|条|项|行|张|份|封|本)|\b(?:that|the|this)\s+one\s+(?:I|we|from|about|with|that|which)\b/iu.test(text)

const OPERATION_STATUS_MAP: Record<OperationStatus, StatusSpec> = {
  succeeded: { ok: true, status: "committed" },
  no_change: { ok: true, status: "noop", reason: "操作未产生状态变更。" },
  in_flight: { ok: false, status: "pending", reason: "操作正在异步执行中。" },
  running: { ok: false, status: "pending", reason: "操作正在异步执行中。" },
  reconciling: { ok: false, status: "pending", reason: "操作结果正在核实中。" },
  cancelled: { ok: false, status: "cancelled", code: "cancelled", reason: "异步操作已取消。" },
  failed: { ok: false, status: "failed", code: "execution_failed", reason: "异步操作执行失败。" },
  partial: {
    ok: false,
    status: "unverified",
    code: "partial_effect",
    reason: "操作仅部分完成，结果尚未完全核实。",
  },
}

const DISPATCH_STATUS_MAP: Record<DispatchStatus, StatusSpec> = {
  committed: { ok: true, status: "committed" },
  noop: { ok: true, status: "noop", reason: "操作未产生变化。" },
  pending: { ok: false, status: "pending", reason: "操作已提交，正在异步执行中。" },
  unverified: { ok: false, status: "unverified", code: "unverified", reason: "操作已触发，但结果尚未核实。" },
  cancelled: { ok: false, status: "cancelled", code: "cancelled", reason: "操作已取消。" },
  failed: { ok: false, status: "failed", code: "execution_failed", reason: "操作执行失败。" },
  rejected: { ok: false, status: "rejected", code: "rejected", reason: "操作被拒绝。" },
  confirmation_required: {
    ok: false,
    status: "needs_confirmation",
    code: "confirmation_required",
    reason: "该操作需要确认。",
  },
}

function compact<T extends Record<string, unknown>>(record: T): T {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(record)) if (v !== undefined) out[k] = v
  return out as T
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export type BuiltTurnContext = ReturnType<typeof buildTurnContext>

function matchesActionPattern(ids: readonly string[] | undefined, id: string): boolean {
  return ids === undefined || ids.some((p) => p === id || (p.endsWith("*") && id.startsWith(p.slice(0, -1))))
}

function isRiskAllowed(risk: RiskLevel | undefined, allowed: readonly RiskLevel[] | undefined): boolean {
  return allowed === undefined || (risk !== undefined && allowed.includes(risk))
}

function requiredConfirmationRisks(options: AiBridgeOptions): Set<RiskLevel> {
  return new Set<RiskLevel>(["medium", "high", ...(options.requireConfirmationForRisk ?? [])])
}

export function isActiveOperationStatus(status: OperationStatus): boolean {
  return ACTIVE_OP_STATUSES.has(status)
}

function requiresBridgeConfirmation(spec: RegisteredActionSpec | undefined, options: AiBridgeOptions): boolean {
  return Boolean(
    spec &&
      ((needsConfirmation(spec)) ||
        requiredConfirmationRisks(options).has(spec.risk ?? "medium"))
  )
}

export function checkPolicy(
  resolution: ResolvedInteraction,
  snapshot: InteractionSnapshot,
  options: AiBridgeOptions
): { allowed: true; confirmationRequired: boolean } | { allowed: false; code: string; reason: string } {
  const spec = resolution.actionId ? snapshot.actionSpecs[resolution.actionId] : undefined
  if (!spec?.execute || !isRiskAllowed(spec.risk, options.allowedRiskLevels)) {
    return { allowed: false, code: "policy_denied", reason: "当前策略不允许执行该动作。" }
  }
  const policy: ModelActionPolicy = {
    mode: options.allowedActionIds === undefined ? "all" : "allowlist",
    allowDomainActions: true,
    allowPrimitiveActions: false,
    actionIds: options.allowedActionIds ? [...options.allowedActionIds] : undefined,
    requireConfirmationForRisk: [...requiredConfirmationRisks(options)],
  }
  const result = validateResolvedInteractionPolicy(resolution, policy, { snapshot, source: "model" })
  if (!result.ok && result.code !== "confirmation_required") {
    return { allowed: false, code: result.code ?? "policy_denied", reason: result.reason }
  }
  if (Object.keys(resolution.params ?? {}).length && !isRuntimeSchema(spec.paramsSchema)) {
    return { allowed: false, code: "invalid_params", reason: "该动作没有声明参数校验规则。" }
  }
  return { allowed: true, confirmationRequired: !result.ok || requiresBridgeConfirmation(spec, options) }
}

export function validateProposalCandidate(
  candidate: unknown,
  built?: BuiltTurnContext
):
  | { ok: true; proposal: { action: string; target: string; params: AiBridgeJsonObject; selector?: Selector } }
  | { ok: false; code: string; reason: string } {
  if (!isPlainObject(candidate)) {
    return {
      ok: false,
      code: "invalid_proposal",
      reason: "提议必须是纯 JSON 对象（{ action, target, params? }）。",
    }
  }
  const cloned = cloneStrictJson(candidate, "proposal", new WeakSet(), 0, ALLOWED_PROPOSAL_KEYS)
  if (!cloned.ok) return cloned

  const record = cloned.value as Record<string, unknown>
  const { action, params } = record
  let target = record.target
  let selector: Selector | undefined
  if (typeof action !== "string" || !action.length || action !== action.trim()) {
    return { ok: false, code: "invalid_proposal", reason: "提议的 action 必须是非空字符串。" }
  }
  if (Object.hasOwn(record, "selector")) {
    selector = parseSelector(record.selector)
    if (!built || Object.hasOwn(record, "target") || !selector || selector.kind === "all")
      return { ok: false, code: "invalid_selector", reason: "请使用单一目标，集合操作需要宿主单独确认。" }
    target = resolveBridgeTarget(built, action, selector)
    if (!target) return { ok: false, code: "ambiguous_selector", reason: "无法唯一定位，请明确选择目标。" }
  }
  if (typeof target !== "string" || !target.length || target !== target.trim()) {
    return { ok: false, code: "invalid_proposal", reason: "提议的 target 必须是非空字符串。" }
  }
  if (params !== undefined && !isPlainObject(params)) {
    return { ok: false, code: "invalid_params", reason: "提议的 params 必须是纯 JSON 对象。" }
  }
  return { ok: true, proposal: { action, target, selector, params: (params as AiBridgeJsonObject) ?? {} } }
}

function cloneStrictJson(
  value: unknown,
  path: string,
  seen: WeakSet<object>,
  depth: number,
  allowedKeys?: Set<string>
): { ok: true; value: AiBridgeJsonValue } | { ok: false; code: string; reason: string } {
  const errCode = allowedKeys ? "invalid_proposal" : "invalid_params"
  const fail = (reason: string, code = errCode) => ({ ok: false as const, code, reason })
  if (depth > MAX_JSON_DEPTH) return fail(`${path} 嵌套层级过深。`)
  if (value === null || typeof value === "string" || typeof value === "boolean") return { ok: true, value }
  if (typeof value === "number")
    return Number.isFinite(value) ? { ok: true, value } : fail(`${path} 必须是有限数字。`)
  if (!value || typeof value !== "object") return fail(`${path} 仅允许可序列化的 JSON 值。`)

  const isArr = Array.isArray(value)
  if (!isArr && !isPlainObject(value)) return fail(`${path} 仅允许纯 JSON 对象或数组。`)
  if (seen.has(value)) return fail(`${path} 包含循环引用。`)
  if (Object.getOwnPropertySymbols(value).length > 0) return fail(`${path} 不能包含 Symbol 属性。`)
  if (isArr && Object.getOwnPropertyNames(value).length !== value.length + 1)
    return fail(`${path} 包含非法数组属性。`)

  seen.add(value)
  try {
    if (isArr) {
      const out: AiBridgeJsonValue[] = []
      for (let i = 0; i < value.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(value, i)
        if (!desc || desc.get || desc.set || !desc.enumerable) return fail(`${path}[${i}] 包含非法属性。`)
        const item = cloneStrictJson(desc.value, `${path}[${i}]`, seen, depth + 1)
        if (!item.ok) return item
        out.push(item.value)
      }
      return { ok: true, value: out }
    }

    const out: AiBridgeJsonObject = {}
    for (const key of Object.getOwnPropertyNames(value)) {
      const desc = Object.getOwnPropertyDescriptor(value, key)
      if (!desc || desc.get || desc.set || !desc.enumerable) return fail(`${path}.${key} 包含非法属性定义。`)
      if (
        DANGEROUS_KEYS.has(key) ||
        (allowedKeys && !allowedKeys.has(key)) ||
        FORBIDDEN_PARAM_KEYS.has(key.replace(/[_-]/g, "").toLowerCase())
      ) {
        return fail(`${path} 包含未允许的字段：${key}`, "forgery_rejected")
      }
      if (allowedKeys && key === "params" && desc.value === undefined) continue
      const item = cloneStrictJson(desc.value, `${path}.${key}`, seen, depth + 1)
      if (!item.ok) return item
      out[key] = item.value
    }
    return { ok: true, value: out }
  } finally {
    seen.delete(value)
  }
}

export function toPlainRedactedRecord(
  value: Record<string, unknown> | undefined
): Record<string, AiBridgeJsonValue> | undefined {
  if (!value) return undefined
  const redacted = redactJsonValue(value, "$")
  if (!redacted || typeof redacted !== "object" || Array.isArray(redacted)) return undefined
  const record = redacted as Record<string, AiBridgeJsonValue>
  return Object.keys(record).length > 0 ? record : undefined
}

function pickAllowedState(
  state: Record<string, unknown> | undefined,
  allowedKeys: readonly string[] | undefined,
  role?: string
): Record<string, AiBridgeJsonValue> | undefined {
  if (!state || !allowedKeys?.length) return undefined
  const picked: Record<string, unknown> = {}
  for (const key of allowedKeys) {
    if (!key || DANGEROUS_KEYS.has(key) || !Object.prototype.hasOwnProperty.call(state, key)) continue
    if (key === "value" && role && INPUT_ROLES.has(role)) continue
    picked[key] = state[key]
  }
  return toPlainRedactedRecord(picked)
}

function resolveFocusAnchor(
  objectId: string | undefined,
  rawById: Map<string, InteractionObject>,
  eligibleIds: Set<string>
): string | undefined {
  let current = objectId ? rawById.get(objectId) : undefined
  if (!current) return undefined
  const visited = new Set<string>()
  while (!eligibleIds.has(current.id) && current.type === "raw" && current.parent && !visited.has(current.id)) {
    visited.add(current.id)
    const parent = rawById.get(current.parent)
    if (!parent || parent.type === "page") break
    current = parent
  }
  return current.id
}

function resolveFocusState(rawFocus: RawFocus, peerIds?: Set<string>) {
  const multiSelected = rawFocus.selectedIds.length > 1
  const unrelatedInput = rawFocus.selectedIds.length === 1 && rawFocus.inputId && peerIds && !peerIds.has(rawFocus.inputId)
  const focusedId = rawFocus.semanticId ?? (unrelatedInput ? undefined : rawFocus.inputId)
  const conflict =
    multiSelected ||
    Boolean(rawFocus.selectedIds.length === 1 && focusedId && focusedId !== rawFocus.selectedIds[0]) ||
    Boolean(
      rawFocus.semanticId &&
        rawFocus.inputId &&
        rawFocus.semanticId !== rawFocus.inputId &&
        peerIds?.has(rawFocus.inputId)
    )
  const effectiveId = conflict
    ? undefined
    : (focusedId ?? (rawFocus.selectedIds.length === 1 ? rawFocus.selectedIds[0] : undefined))
  return { conflict, effectiveId }
}

export function buildTurnContext(
  snapshot: InteractionSnapshot,
  utterance: string,
  options: AiBridgeOptions,
  turnId: string
) {
  const rawById = new Map(snapshot.visibleObjects.map((obj) => [obj.id, obj]))
  const eligible: Array<{ index: number; raw: InteractionObject; actions: string[] }> = []
  // Preserve original snapshot presentation order (never focus-reordered).
  snapshot.visibleObjects.forEach((rawObj, index) => {
    if (looksSensitive(rawObj.id) || rawObj.state?.disabled === true || rawObj.state?.enabled === false) return
    const actions: string[] = []
    const seen = (rawObj.actions?.length ?? 0) > 12 ? new Set<string>() : undefined
    for (const actionId of rawObj.actions ?? []) {
      const spec = snapshot.actionSpecs[actionId]
      if (!spec?.execute || spec.id !== actionId || spec.modelCallable !== true || looksSensitive(actionId))
        continue
      if (
        !matchesActionPattern(options.allowedActionIds, actionId) ||
        !isRiskAllowed(spec.risk, options.allowedRiskLevels)
      )
        continue
      if (!actionMatchesObject(spec, rawObj) || !validateCommandScope(snapshot, rawObj, spec).ok) continue
      if (spec.availableWhen) {
        try {
          if (!spec.availableWhen({ actionId: spec.id, target: rawObj, snapshot })) continue
        } catch {
          continue
        }
      }
      if (seen ? seen.has(actionId) : actions.includes(actionId)) continue
      seen?.add(actionId)
      actions.push(actionId)
    }
    if (!actions.length) return

    eligible.push({ index, raw: rawObj, actions })
  })

  const eligibleActionsById = new Map(eligible.map((e) => [e.raw.id, e.actions]))
  const eligibleIds = new Set(eligibleActionsById.keys())
  const mapAnchors = (ids: string[]) =>
    Array.from(
      new Set(
        ids.map((id) => resolveFocusAnchor(id, rawById, eligibleIds)).filter((id): id is string => Boolean(id))
      )
    )
  const rawFocus: RawFocus = {
    semanticId: resolveFocusAnchor(snapshot.unifiedFocus.semanticFocus?.objectId, rawById, eligibleIds),
    inputId: resolveFocusAnchor(
      snapshot.unifiedFocus.inputFocus?.objectId ?? snapshot.focus?.objectId,
      rawById,
      eligibleIds
    ),
    selectedIds: mapAnchors(snapshot.unifiedFocus.selectedObjectIds),
    recentIds: mapAnchors(snapshot.unifiedFocus.recentTargets.map((item) => item.objectId)),
  }

  const limit = options.maxObjects ?? 3
  const maxObjects = Number.isSafeInteger(limit) && limit > 0 ? limit : 0
  const selectedCount = rawFocus.selectedIds.filter(id => eligibleIds.has(id)).length
  const priority = new Set([rawFocus.semanticId, rawFocus.inputId, ...rawFocus.selectedIds])
  const text = redactText(utterance)
  const normalizedText = normalizeForMatch(text)
  const scores = new Map<string,number>()
  function scoreAction(id: string) {
    const cached = scores.get(id)
    if (cached !== undefined) return cached
    const terms = [snapshot.actionSpecs[id]?.title, id, ...(options.actionTerms?.[id] ?? [])]
    const score = terms.reduce((max, term) => {
      const value = term && normalizeForMatch(term)
      return value && normalizedText.includes(value) ? Math.max(max, value.length) : max
    }, 0)
    scores.set(id, score)
    return score
  }
  let candidates = eligible
  let clarificationScore = 0
  const descriptive = hasDescriptiveReference(text)
  if (options.maxObjects === undefined && (eligible.length > limit || descriptive)) {
    const peers = eligible.map(e => e.raw)
    const clause = extractTargetClause(text, peers)
    const labels = peers.length === snapshot.visibleObjects.length ? peers :
      snapshot.visibleObjects.filter(r => eligibleIds.has(r.id) || LIST_ROW_ROLES.has(r.role))
    const names = findBestLabelMatches(labels, normalizeForMatch(clause))
    const ordinal = extractOrdinal(clause)
    const pointers = new Set(names.matches.map(obj => obj.id))
    if (ordinal && !names.matches.length && !hasUnsupportedOrdinal(clause)) {
      // Count disabled/unavailable siblings too. The action-specific check runs again on proposal.
      const ordered = preferRenderedEntities(snapshot.visibleObjects)
      const first = peers[0]
      const sameList = (r: InteractionObject) =>
        r.role === first.role && r.parent === first.parent && r.entity?.type === first.entity?.type
      if (peers.every(sameList)) {
        for (const r of ordinalMatches(ordered.filter(sameList), ordinal)) pointers.add(r.id)
      } else {
        const lists = new Map<string, InteractionObject[]>()
        const types = new Set(peers.map(groupKey))
        for (const row of ordered) {
          const key = groupKey(row)
          if (!types.has(key)) continue
          const list = lists.get(key) ?? []
          list.push(row)
          lists.set(key, list)
        }
        for (const list of lists.values()) for (const row of ordinalMatches(list, ordinal)) pointers.add(row.id)
      }
    }
    if (pointers.size || ordinal) candidates = eligible.filter(e => pointers.has(e.raw.id))
    else if ((selectedCount > 1 && !descriptive) || hasSetReference(text)) candidates = eligible.filter(e => e.raw.type === "container" || e.raw.type === "page")
    else {
      // Find intent across the entire registered action table before capping rows.
      // An unrelated selected row must not hide a unique toolbar command.
      let best = 0
      for (const e of eligible) for (const id of e.actions) best = Math.max(best, scoreAction(id))
      if (best) candidates = eligible.filter(e => e.actions.some(id => scoreAction(id) === best))
      if (descriptive) clarificationScore = best
      else if (candidates.some(e => priority.has(e.raw.id))) candidates = candidates.filter(e => priority.has(e.raw.id))
    }
  }
  const ordered = candidates.length < 2 ? candidates.slice(0, maxObjects) :
    [...candidates.filter(e => priority.has(e.raw.id)), ...candidates.filter(e => !priority.has(e.raw.id))]
      .slice(0, maxObjects)
  const targets = ordered.map(({raw,actions,index}) => ({
    index,
    target: compact<AiBridgeContextTarget>({
      id: raw.id, type: raw.type, role: redactText(raw.role), label: redactText(raw.label),
      aliases: raw.aliases?.length ? raw.aliases.map(alias => redactText(alias)) : undefined,
      state: pickAllowedState(raw.state, options.stateKeys, raw.role),
      actions: clarificationScore ? actions.filter(id => scoreAction(id) === clarificationScore) : actions,
    }),
  }))
  const page = snapshot.page && compact<AiBridgeContextPage>({
    id: redactText(snapshot.page.id),
    title: snapshot.page.title !== undefined ? redactText(snapshot.page.title) : undefined,
    state: pickAllowedState(snapshot.page.state, options.pageStateKeys),
  })
  const modal = findBlockingModal(snapshot)?.id
  const selected = new Set(rawFocus.selectedIds)
  const actionCache = new Map<string, AiBridgeContextAction>()
  function describe(id: string) {
    const cached = actionCache.get(id)
    if (cached) return cached
    const spec = snapshot.actionSpecs[id]
    const result = compact<AiBridgeContextAction>({
      id, title: spec.title ? redactText(spec.title) : undefined,
      description: spec.description ? redactText(spec.description) : undefined,
      executeScope: spec.executeScope, risk: spec.risk, requiresConfirmation: requiresBridgeConfirmation(spec, options),
      paramsHint: options.paramHints?.[id] !== undefined
        ? (redactJsonValue(options.paramHints[id], "$") as AiBridgeJsonValue | undefined) : undefined,
    })
    actionCache.set(id, result)
    return result
  }
  function* projections() {
    // Never strip action consequences to fit. Drop optional metadata, then whole candidates.
    for (let n = targets.length; ; n = n <= 3 ? n - 1 : Math.floor(n / 2)) {
      const subset = targets.slice(0, n).sort((a,b) => a.index - b.index).map(e => e.target)
      const ids = new Set(subset.map(t => t.id))
      const exposeId = (id: string | undefined) => id && ids.has(id) ? id : undefined
      const focusState = resolveFocusState(rawFocus, ids)
      const actions = Array.from(new Set(subset.flatMap(t => t.actions)), describe)
      const omittedByIntent = clarificationScore ?
        new Set(ordered.slice(0,n).flatMap(e => e.actions)).size - actions.length : 0
      const selectedIds = subset.filter(t => selected.has(t.id)).map(t => t.id)
      const base = compact<AiBridgeContext>({
        turnId, utterance: text, page, activeModalId: exposeId(modal),
        focus: compact<AiBridgeContextFocus>({
          activeTargetId: focusState.conflict ? undefined : exposeId(focusState.effectiveId),
          semanticTargetId: exposeId(rawFocus.semanticId), inputTargetId: exposeId(rawFocus.inputId),
          selectedTargetIds: selectedIds.length === rawFocus.selectedIds.length ? selectedIds : [],
          recentTargetIds: rawFocus.recentIds.filter(id => ids.has(id)),
        }),
        targets: subset, actions, selectedCount, omittedTargetCount: eligible.length - n,
        omittedActionCount: omittedByIntent || undefined,
      })
      yield base
      const minimal = { ...base, ...(page ? { page: { id: page.id } } : {}),
        targets: subset.map(({ aliases: _aliases, state: _state, ...rest }) => rest) }
      yield minimal
      if (!n) break
      // Keep each retained action and its full metadata together. A dropped action is not callable.
      const ranked = actions.map(a => ({ action:a, score:scoreAction(a.id) })).sort((a,b) => b.score - a.score)
      for (let k = Math.ceil(actions.length / 2); k > 0 && k < actions.length; k = Math.floor(k / 2)) {
        const kept = ranked.slice(0,k).map(r => r.action)
        const allowed = new Set(kept.map(a => a.id))
        const reduced = minimal.targets.map(t => ({ ...t, actions:t.actions.filter(id => allowed.has(id)) }))
        // Never leave a focus pointer to a target that was removed by this step.
        if (reduced.every(t => t.actions.length)) yield { ...minimal, targets: reduced, actions: kept,
          omittedActionCount: omittedByIntent + actions.length - kept.length }
      }
    }
  }
  const context = fitContext(projections(), options.budget)
  const exposedTargetsById = new Map(context.targets.map(t => [t.id, t]))
  return { context: deepFreeze(context), exposedTargetsById, snapshot, rawFocus, eligibleActionsById }
}

const groupKey = (row: InteractionObject) => JSON.stringify([row.parent, row.role, row.entity?.type])

// A selector is shorthand, not a way to grant access to a row outside this turn's projection.
function resolveBridgeTarget(built: BuiltTurnContext, action: string, selector: Selector): string | undefined {
  const { snapshot, rawFocus, exposedTargetsById } = built
  const spec = snapshot.actionSpecs[action]
  if (!Object.hasOwn(snapshot.actionSpecs, action) || !spec || selector.kind === "all") return
  const peers = preferRenderedEntities(snapshot.visibleObjects.filter(obj =>
    actionMatchesObject(spec, obj) && validateCommandScope(snapshot, obj, spec).ok))
  let id: string | undefined
  if (selector.kind === "selected") {
    const focus = resolveFocusState(rawFocus, new Set(peers.map(p => p.id)))
    if (!focus.conflict) id = focus.effectiveId
  } else if (selector.kind === "ordinal") {
    const clause = extractTargetClause(built.context.utterance, peers)
    if (extractOrdinal(clause) !== selector.index || hasUnsupportedOrdinal(clause)) return
    const matches = ordinalMatches(peers, selector.index)
    if (matches.length === 1) id = matches[0].id
  } else {
    const term = normalizeForMatch(selector.text)
    if (!term || !normalizeForMatch(extractTargetClause(built.context.utterance, peers)).includes(term)) return
    const matches = peers.filter(obj => [obj.label, ...(obj.aliases ?? [])].some(label =>
      label && !looksSensitive(label) && normalizeForMatch(label) === term))
    if (matches.length === 1) id = matches[0].id
  }
  return id && exposedTargetsById.get(id)?.actions.includes(action) ? id : undefined
}

export function summarizeTarget(
  target: Pick<InteractionObject, "id" | "role" | "label"> | AiBridgeContextTarget | undefined,
  fallbackId?: string
): AiBridgeTargetSummary | undefined {
  const id = target?.id ?? fallbackId
  if (!id) return undefined
  return compact<AiBridgeTargetSummary>({
    id,
    role: target?.role,
    label: target?.label ? redactText(target.label) : undefined,
  })
}

export function detectProposalAmbiguity(input: {
  utterance: string
  action: string
  targetId: string
  built: BuiltTurnContext
  spec: RegisteredActionSpec | undefined
}): { ambiguous: false } | { ambiguous: true; reason: string; candidates: AiBridgeTargetSummary[] } {
  const { utterance, action, targetId, built, spec } = input
  const { snapshot, rawFocus, exposedTargetsById, eligibleActionsById: actionMap } = built
  const proposedRaw = snapshot.visibleObjects.find((obj) => obj.id === targetId)
  if (!proposedRaw) return { ambiguous: true, reason: "请重新指定操作目标。", candidates: [] }

  // Count all presented rows, including unavailable and truncated peers, in their original order.
  const omittedCount = built.context.omittedTargetCount
  const presentationPeers = preferRenderedEntities(
    snapshot.visibleObjects.filter(
      (obj) =>
        validateCommandScope(snapshot, obj, spec).ok &&
        ((spec && actionMatchesObject(spec, obj)) ||
          (LIST_ROW_ROLES.has(proposedRaw.role) &&
            obj.role === proposedRaw.role &&
            obj.parent === proposedRaw.parent))
    )
  )
  const allEligiblePeers = presentationPeers.filter((obj) => actionMap.get(obj.id)?.includes(action))
  const exposedPeers = allEligiblePeers.filter((obj) => exposedTargetsById.has(obj.id))
  const peerIds = new Set(presentationPeers.map((obj) => obj.id))
  const focusState = resolveFocusState(rawFocus, peerIds)

  const clarify = (reason: string, objects: InteractionObject[] = exposedPeers) => {
    const candidates = toExposedCandidates(objects, exposedTargetsById)
    return {
      ambiguous: true as const,
      reason,
      candidates: candidates.length ? candidates : toExposedCandidates(exposedPeers, exposedTargetsById),
    }
  }

  // Separate target slot from value slot (e.g. “把标题改到日期” / “改到周五”), then match
  // titles first so ordinal/pronoun tokens inside a real title are not misread as pointers.
  if (splitReorderDestination(utterance) &&
      conflictsWithOrdinal(utterance, proposedRaw, presentationPeers, snapshot.unifiedFocus)) {
    return clarify("请明确要移动的目标和放置位置。")
  }
  const targetClause = extractTargetClause(utterance, presentationPeers)
  const labelMatch = findBestLabelMatches(presentationPeers, normalizeForMatch(targetClause))
  const eligibleLabelMatches = labelMatch.matches.filter((peer) => actionMap.get(peer.id)?.includes(action))
  const residual = stripNormalizedTerms(targetClause, labelMatch.matchedNames)

  // A single proposal cannot cover two separately named rows. Remove the longest
  // match first so “写周报” within “写周报初稿” is not counted as a second target.
  if (labelMatch.maxLen > 0) {
    const named = new Set(labelMatch.matches.map((peer) => peer.id))
    const otherNames = findBestLabelMatches(
      presentationPeers.filter((peer) => !named.has(peer.id)),
      normalizeForMatch(residual)
    ).matches
    if ((named.size > 1 && labelMatch.matchedNames.length > 1) || otherNames.length) {
      return clarify("提到了多个目标，请一次指定一项。", [...labelMatch.matches, ...otherNames])
    }
  }

  if (hasSetReference(residual) && proposedRaw.type !== "page" && proposedRaw.type !== "container")
    return clarify("集合操作需要明确的范围与批量确认。")
  if (!labelMatch.maxLen && hasDescriptiveReference(targetClause))
    return clarify("描述还不能唯一确定目标，请选择或说出名称。")
  const hasSelection = hasSelectionReference(residual)
  const hasDeictic = hasDeicticPointer(residual)
  if (hasSelection) {
    if (focusState.conflict || rawFocus.selectedIds.length !== 1 || rawFocus.selectedIds[0] !== targetId) {
      return clarify("请重新选择要操作的目标。")
    }
  }
  if (hasDeictic) {
    if (focusState.conflict || focusState.effectiveId !== targetId) {
      return clarify("请重新选择要操作的目标。")
    }
  }

  // Resolve remaining ordinals in presentation order, even if focus changed which rows were exposed.
  if (hasUnsupportedOrdinal(residual)) {
    return clarify("序号表达不明确或不受支持，请明确指定要操作的目标。")
  }
  const ordinal = extractOrdinal(residual)
  if (ordinal !== undefined) {
    const matched = ordinalMatches(presentationPeers, ordinal)
    if (matched.length !== 1 || matched[0].id !== targetId) {
      const truncated = omittedCount > 0 && matched.some((obj) => !exposedTargetsById.has(obj.id))
      return clarify(
        truncated
          ? "按序号命中的目标未在当前截断上下文中展示，请澄清。"
          : "按序号无法唯一匹配提议的操作目标，请澄清。",
        matched.length ? matched : exposedPeers
      )
    }
  }

  // Match human-visible names, never unshared business IDs that may also occur in dates or amounts.
  if (labelMatch.maxLen > 0) {
    if (eligibleLabelMatches.length === 0)
      return { ambiguous: true, reason: "指定的对象当前无法执行此操作。", candidates: [] }
    if (labelMatch.matches.length === 1) {
      return eligibleLabelMatches[0].id === targetId
        ? { ambiguous: false }
        : clarify("提议的目标与用户提到的对象名称不一致，请澄清。", [eligibleLabelMatches[0], proposedRaw])
    }
    if (
      eligibleLabelMatches.some((p) => p.id === targetId) &&
      (ordinal !== undefined || (!focusState.conflict && focusState.effectiveId === targetId))
    ) {
      return { ambiguous: false }
    }
    const truncated = eligibleLabelMatches.some((p) => !exposedTargetsById.has(p.id))
    return clarify(
      truncated
        ? "存在多个同名目标（包含因截断未展示的可见项），请明确要操作哪一项。"
        : "存在多个同名目标，请明确要操作哪一项。",
      eligibleLabelMatches
    )
  }
  if (hasSelection || hasDeictic || ordinal !== undefined) return { ambiguous: false }

  // An unrelated row selection must not block a unique page or toolbar action.
  // Keep unavailable siblings in the peer set so they can't redirect an implicit reference.
  if (
    allEligiblePeers.length === 1 &&
    allEligiblePeers[0].id === targetId &&
    ![rawFocus.semanticId, rawFocus.inputId, ...rawFocus.selectedIds].some((id) => id && peerIds.has(id))
  ) {
    return { ambiguous: false }
  }

  // A short command such as “改到周五” may omit “这个” but still refers to the pointed row.
  if (focusState.conflict) return clarify("指向和选中项不一致，请重新选择。")
  if (focusState.effectiveId && focusState.effectiveId !== targetId) {
    return clarify("提议的目标与当前指向不一致，请重新选择。")
  }
  if (!focusState.effectiveId && allEligiblePeers.length !== 1) {
    return clarify("请先明确要操作哪一项。")
  }
  return { ambiguous: false }
}

function toExposedCandidates(
  objects: InteractionObject[],
  exposedTargetsById: Map<string, AiBridgeContextTarget>
): AiBridgeTargetSummary[] {
  const seen = new Set<string>()
  const result: AiBridgeTargetSummary[] = []
  for (const obj of objects) {
    const exposed = !seen.has(obj.id) ? exposedTargetsById.get(obj.id) : undefined
    if (!exposed) continue
    seen.add(obj.id)
    const summary = summarizeTarget(exposed, obj.id)
    if (summary) result.push(summary)
    if (result.length >= 5) break
  }
  return result
}

function findValueSplit(utterance: string): { head: string; tail: string } | undefined {
  const zhPrep = [...utterance.matchAll(ZH_VALUE_PREP_RE)]
  const lastPrep = zhPrep[zhPrep.length - 1]
  if (lastPrep?.index !== undefined) {
    return {
      head: utterance.slice(0, lastPrep.index),
      tail: utterance.slice(lastPrep.index + lastPrep[0].length),
    }
  }
  const zhSplit = [...utterance.matchAll(ZH_SPLIT_VERB_RE)]
  const lastSplit = zhSplit[zhSplit.length - 1]
  if (lastSplit?.index !== undefined) {
    const end = lastSplit.index + lastSplit[0].length
    return { head: utterance.slice(0, end - lastSplit[2].length), tail: utterance.slice(end) }
  }
  const en = EN_VALUE_PREP_RE.exec(utterance)
  if (en?.index !== undefined) {
    const end = en.index + en[0].length
    return { head: utterance.slice(0, end - en[2].length), tail: utterance.slice(end) }
  }
  return undefined
}

function extractTargetClause(utterance: string, peers: InteractionObject[]): string {
  const move = splitReorderDestination(utterance)
  if (move) return move.position ? move.source : utterance
  const split = findValueSplit(utterance)
  if (!split) return utterance
  // A value may precede a delimited target ("推迟到周五：买牛奶"). Keep both
  // target clauses so a conflicting pointer is clarified, never silently discarded.
  const nextClause = /[：:，,；;、\n]/.exec(split.tail)
  if (nextClause) return split.head + " " + split.tail.slice(nextClause.index + 1)
  const fullNorm = normalizeForMatch(utterance)
  const headNorm = normalizeForMatch(split.head)
  const tailNorm = normalizeForMatch(split.tail)
  for (const peer of peers) {
    for (const raw of [peer.label, ...(peer.aliases ?? [])]) {
      if (!raw || PURE_ORDINAL_RE.test(raw.trim())) continue
      const name = normalizeForMatch(raw)
      if (name && fullNorm.includes(name) && !headNorm.includes(name) && !tailNorm.includes(name))
        return utterance
    }
  }
  return split.head
}

function stripNormalizedTerms(text: string, terms: string[]): string {
  if (!terms.length) return text
  const chars: string[] = []
  const map: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    for (const ch of normalizeForMatch(text[i])) {
      chars.push(ch)
      map.push(i)
    }
  }
  const norm = chars.join("")
  const mask = new Uint8Array(text.length)
  for (const term of terms) {
    let from = 0
    while (term && (from = norm.indexOf(term, from)) !== -1) {
      for (let k = map[from]; k <= map[from + term.length - 1]; k += 1) mask[k] = 1
      from += term.length
    }
  }
  let out = ""
  for (let i = 0; i < text.length; i += 1) out += mask[i] ? " " : text[i]
  return out
}

function findBestLabelMatches(peers: InteractionObject[], normUtterance: string) {
  let maxLen = 0
  const matches: InteractionObject[] = []
  const names = new Set<string>()
  for (const peer of peers) {
    for (let i = -1; i < (peer.aliases?.length ?? 0); ++i) {
      const raw = i < 0 ? peer.label : peer.aliases![i]
      if (!raw || PURE_ORDINAL_RE.test(raw.trim())) continue
      const name = normalizeForMatch(raw)
      if (!name || name.length < maxLen || !normUtterance.includes(name)) continue
      if (name.length > maxLen) {
        maxLen = name.length
        matches.length = 0
        names.clear()
      }
      if (matches.at(-1) !== peer) matches.push(peer)
      names.add(name)
    }
  }
  return { maxLen, matches, matchedNames: [...names] }
}

function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/[\s，。！？、,.!?:：；;'"`“”‘’()（）【】[\]「」]/g, "")
}

export function createReceipt(input: AiBridgeReceipt): AiBridgeReceipt {
  // Never leak raw exception text on failed receipts (including catch paths in useAiBridge).
  const reason =
    input.status === "failed"
      ? input.operationStatus === "failed"
        ? "异步操作执行失败。"
        : "操作执行失败。"
      : input.reason !== undefined
        ? redactText(input.reason)
        : undefined
  return deepFreeze(
    compact<AiBridgeReceipt>({
      ...input,
      reason,
      message: input.message !== undefined ? redactText(input.message) : undefined,
      candidates: input.candidates?.length ? input.candidates : undefined,
    })
  )
}

export function receiptFromOperationRecord(
  record: Readonly<OperationRecord>,
  target?: AiBridgeTargetSummary
): AiBridgeReceipt {
  return createReceipt({
    ...OPERATION_STATUS_MAP[record.status],
    turnId: record.turnId,
    action: record.actionId,
    target,
    requestId: record.requestId,
    operationId: record.operationId,
    effectId: record.effectId,
    operationStatus: record.status,
  })
}

export function receiptFromDispatchResult(input: {
  dispatch: DispatchResult
  turnId: string
  action?: string
  target?: AiBridgeTargetSummary
  expiresAt?: number
  ledger?: OperationLedger
}): AiBridgeReceipt {
  const { dispatch, turnId, expiresAt, ledger } = input
  const action = input.action ?? dispatch.actionId
  const target = input.target ?? (dispatch.targetId ? { id: dispatch.targetId } : undefined)
  const operation = dispatch.requestId ? ledger?.get(dispatch.requestId) : undefined

  // A server push can settle the request before execute() returns. Never replace a
  // known failure, cancellation or reconciliation with a late local success.
  if (
    operation &&
    (operation.version >= 0 || operation.status === "reconciling" ||
      (dispatch.status === "pending" && !isActiveOperationStatus(operation.status)) ||
      (dispatch.status === "committed" && operation.status !== "succeeded") ||
      (dispatch.status === "noop" && operation.status !== "no_change"))
  ) {
    return receiptFromOperationRecord(operation, target)
  }

  const execution = dispatch.execution
  const validation = dispatch.validation && !dispatch.validation.ok ? dispatch.validation : undefined
  const status: DispatchStatus =
    dispatch.status === "rejected" && validation?.code === "confirmation_required"
      ? "confirmation_required"
      : dispatch.status
  if (validation?.code === "focus_changed") {
    return createReceipt({
      ok: false,
      status: "needs_clarification",
      turnId,
      action,
      target,
      code: "focus_changed",
      reason: "焦点或选择已变化，请重新选择。",
    })
  }
  const mapped = DISPATCH_STATUS_MAP[status]

  return createReceipt({
    ok: mapped.ok,
    status: mapped.status,
    turnId,
    action,
    target,
    code: status === "rejected" ? (validation?.code ?? mapped.code) : mapped.code,
    reason:
      status === "confirmation_required" || status === "rejected"
        ? (validation?.reason ?? mapped.reason)
        : mapped.reason,
    message: status === "committed" && execution?.status === "changed" ? execution.message : undefined,
    effectId:
      (execution?.status === "changed" || execution?.status === "unverified" ? execution.effectId : undefined) ??
      operation?.effectId,
    requestId: dispatch.requestId,
    operationId: (execution?.status === "pending" ? execution.operationId : undefined) ?? operation?.operationId,
    operationStatus: status === "pending" ? (operation?.status ?? "running") : operation?.status,
    expiresAt: status === "confirmation_required" ? expiresAt : undefined,
  })
}

export function receiptFromSubmitResult(input: {
  result: InteractionSubmitResult
  turnId: string
  action?: string
  target?: AiBridgeTargetSummary
  expiresAt?: number
  ledger?: OperationLedger
}): AiBridgeReceipt {
  const { result, turnId, action, expiresAt, ledger } = input
  const target = input.target ?? summarizeTarget(result.target, result.resolution.targetId)
  if (result.dispatch) {
    return receiptFromDispatchResult({
      dispatch: result.dispatch,
      turnId,
      action: action ?? result.resolution.actionId,
      target,
      expiresAt,
      ledger,
    })
  }
  const validation = result.validation && !result.validation.ok ? result.validation : undefined
  return createReceipt({
    ok: false,
    status: validation ? "rejected" : "failed",
    turnId,
    action: action ?? result.resolution.actionId,
    target,
    code: validation?.code ?? (validation ? "rejected" : "execution_failed"),
    reason: validation?.reason ?? "操作未执行。",
  })
}
