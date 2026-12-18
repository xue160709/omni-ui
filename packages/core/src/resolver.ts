import type {
  IntentResolver,
  IntentResolverContext,
  InteractionObject,
  InteractionSnapshot,
  PrimitiveAction,
  ResolvedInteraction,
} from "./types"

import { validConfidence } from "./confidence"
import { latestPointerActivation } from "./fusion-context"
import {
  extractOrdinal,
  hasUnsupportedOrdinal,
  isNegativeOrQuestion,
  matchesDeicticExpression,
  matchingDomainActions,
  ordinalMatches,
  preferRenderedEntities,
} from "./references"
export { extractOrdinal } from "./references"

export type ObjectMatch = {
  object: InteractionObject
  confidence: number
  reason: "exact_label" | "exact_alias" | "text_contains" | "ordinal" | "deictic" | "select_option"
}

export function resolveUtterance(
  utterance: string,
  snapshot: InteractionSnapshot
): ResolvedInteraction {
  const result = ruleResolver.resolve({ utterance, snapshot }) as ResolvedInteraction
  return result
}

export const ruleResolver: IntentResolver = {
  id: "rule",
  kind: "rule",
  resolve: resolveWithRules,
}

// 中文：按顺序调用多个 resolver，优先返回高置信度结果；如果某个 resolver 要求澄清，则立即交回用户。
// English: Runs resolvers in order, preferring high-confidence results; clarification requests short-circuit back to the user.
export async function resolveWithResolvers(
  context: IntentResolverContext,
  resolvers: IntentResolver[],
  minimumConfidence = 0.8
): Promise<ResolvedInteraction> {
  if (isNegativeOrQuestion(context.utterance)) {
    return { status: "unsupported", utterance: context.utterance, confidence: 0, reason: "未收到明确的执行指令" }
  }
  let bestClarification: ResolvedInteraction | undefined

  for (const resolver of resolvers) {
    if (context.signal?.aborted) {
      return {
        status: "unsupported",
        utterance: context.utterance,
        confidence: 0,
        reason: "Resolver request was aborted.",
        resolverId: resolver.id,
      }
    }

    const rawResult = await resolver.resolve(context)
    if (context.signal?.aborted) {
      return {
        status: "unsupported",
        utterance: context.utterance,
        confidence: 0,
        reason: "Resolver result was superseded.",
        resolverId: resolver.id,
      }
    }

    const candidates = Array.isArray(rawResult) ? rawResult : [rawResult]
    const resolved = candidates
      .filter(candidate => candidate.status === "resolved" && validConfidence(candidate.confidence) > 0)
      .sort((a, b) => b.confidence - a.confidence)[0]

    if (resolved && resolved.confidence >= minimumConfidence) {
      return {
        ...resolved,
        utterance: context.utterance,
        resolverId: resolved.resolverId ?? resolver.id,
      }
    }

    const clarification = candidates.find((candidate) => candidate.status === "needs_clarification")
    if (clarification) {
      bestClarification = {
        ...clarification,
        utterance: context.utterance,
        resolverId: clarification.resolverId ?? resolver.id,
      }
    }
  }

  if (bestClarification) return bestClarification

  return {
    status: "not_found",
    utterance: context.utterance,
    confidence: 0,
    reason: "没有 resolver 能识别该表达",
  }
}

// 中文：内置规则解析流程：先猜意图，再解析序号/文本目标，最后为目标挑选动作。
// English: Built-in resolution flow: infer intent, resolve ordinal/text target, then choose an action for that target.
function resolveWithRules({
  utterance,
  snapshot,
  recentEvents,
}: IntentResolverContext): ResolvedInteraction {
  const text = utterance.trim()
  if (isNegativeOrQuestion(text) || hasUnsupportedOrdinal(text) ||
      /(?:然后|接着|并且|并|再)(?:删除|移除|清空|取消完成|完成|提交|打开|关闭)/.test(text)) {
    return { status: "unsupported", utterance, confidence: 0, reason: "未收到明确的执行指令" }
  }
  const intent = inferIntent(text)
  const dialog = resolveDialogIntent(text, intent, snapshot)
  if (dialog) return dialog

  const ordinal = extractOrdinal(text)
  const targetsByOrdinal = ordinal ? findObjectsByOrdinal(snapshot, ordinal) : []
  const targetText = ordinal ? "" : extractTargetText(text, intent)
  const deictic = isDeicticReference(text, targetText)

  const selectTargets = intent !== "select" ? [] : ordinal
    ? snapshot.visibleObjects.filter(object => object.primitiveActions?.includes("selectByIndex"))
    : findSelectableControlsByOption(snapshot, targetText)

  const targetMatches = targetsByOrdinal.length
    ? targetsByOrdinal.map(object => createObjectMatch(object, 0.88, "ordinal"))
    : selectTargets.length
      ? selectTargets.map(object => createObjectMatch(object, 0.84, "select_option"))
      : deictic
        ? findDeicticMatches(snapshot, intent, text, recentEvents)
        : findObjectsBySpokenText(snapshot, targetText)

  const matches = targetMatches.length || deictic || ordinal
    ? targetMatches
    : findObjectsBySpokenText(snapshot, text)

  if (!matches.length) {
    return {
      status: "not_found",
      utterance,
      intent,
      confidence: 0,
      reason: "没有找到可见对象",
    }
  }

  if (matches.some(({ object }) => matchingDomainActions(object, intent).length > 1)) {
    return { status: "needs_clarification", utterance, intent, confidence: 0, reason: "多个业务操作匹配同一指令，请明确操作" }
  }

  const actionableMatches = matches
    .map((match) => ({
      match,
      action: chooseAction(match.object, intent, { ordinal, targetText }),
    }))
    .filter((candidate): candidate is {
      match: ObjectMatch
      action: NonNullable<ReturnType<typeof chooseAction>>
    } => Boolean(candidate.action))

  if (!actionableMatches.length) {
    return {
      status: "not_found",
      utterance,
      intent,
      targetId: matches[0]?.object.id,
      confidence: 0.3,
      reason: "目标对象当前没有可执行动作",
    }
  }

  if (actionableMatches.length > 1) {
    const firstAction = actionableMatches[0].action
    const sharedAction = actionableMatches.every(({ action }) =>
      action.actionId === firstAction.actionId && action.primitiveAction === firstAction.primitiveAction
    )
    return {
      ...(sharedAction ? firstAction : {}),
      status: "needs_clarification",
      utterance,
      intent,
      confidence: actionableMatches[0]?.match.confidence ?? 0.6,
      reason: "存在多个匹配目标，请进一步说明",
      targetCandidates: actionableMatches.slice(0, 5).map(({ match }) => ({
        id: match.object.id,
        confidence: match.confidence,
        reason: match.reason,
      })),
      resolverId: "rule",
    }
  }

  const { match, action } = actionableMatches[0]

  return {
    status: "resolved",
    utterance,
    intent,
    targetId: match.object.id,
    ...action,
    confidence: match.confidence,
    reason: match.reason,
    resolverId: "rule",
  }
}

// 中文：通过中文动词快速推断用户意图，作为无配置规则时的本地兜底。
// English: Infers intent from Chinese verbs as a local fallback when no configured rules match.
export function inferIntent(text: string): string {
  if (/^(?:请|帮我)?(?:确认(?:执行|操作|删除|提交)?|确定|好的|好)[。！!，,\s]*$/.test(text)) return "confirm"
  // An initial command verb takes precedence over words embedded in the target's name.
  const command = text.trim().replace(/^(?:请|麻烦|帮我|给我|你|我想)+/, "")
  if (/^(点击|点一下|点|按一下|按)/.test(command)) return "click"
  if (/^(打开|开启)/.test(command)) return "open"
  if (/^(关闭|关掉)/.test(command) && command !== "关闭弹窗") return "close"
  if (/^(添加|新增|创建)/.test(command)) return "add"
  if (/^(删除|移除|删掉)/.test(command)) return "delete"
  if (/^(完成|勾选)/.test(command)) return "complete"
  if (/取消完成|取消勾选|(?:标记为?|标成|改成|改为|设置[成为]|设为|置为|恢复为?)未完成/.test(text)) return "uncomplete"
  if (/^(?:选择|切到|切换|只看|显示)/.test(text)) return "select"
  if (/^(?:请|帮我)?(?:取消(?:操作)?|算了|关闭弹窗)[。！!，,\s]*$/.test(text)) return "cancel"
  if (/删除|移除|删掉/.test(text)) return "delete"
  if (/完成|勾选|标记完成/.test(text)) return "complete"
  if (/关闭|关掉/.test(text)) return "close"
  if (/打开|开启|开/.test(text)) return "open"
  if (/^(回到|返回|去|进入|前往|跳转|导航到)/.test(text)) return "navigate"
  if (/添加|新增|创建/.test(text)) return "add"
  if (/调高|增大|加/.test(text)) return "increase"
  if (/调低|减小|降低/.test(text)) return "decrease"
  return "click"
}

export function findObjectByOrdinal(
  snapshot: InteractionSnapshot,
  ordinal: number
): InteractionObject | undefined {
  const matches = findObjectsByOrdinal(snapshot, ordinal)
  return matches.length === 1 ? matches[0] : undefined
}

function findObjectsByOrdinal(snapshot: InteractionSnapshot, ordinal: number): InteractionObject[] {
  const rows = snapshot.visibleObjects.filter(object => ["list_item", "row"].includes(object.role))
  if (rows.length) return ordinalMatches(rows, ordinal)
  const items = snapshot.visibleObjects.filter(object => object.type === "composite" && object.role !== "dialog")
  return ordinalMatches(items.length ? items : snapshot.visibleObjects.filter(object =>
    ["tab", "option", "menuitem", "command_item"].includes(object.role)
  ), ordinal)
}

export function findObjectBySpokenText(
  snapshot: InteractionSnapshot,
  text: string
): InteractionObject | undefined {
  const matches = findObjectsBySpokenText(snapshot, text)
  return matches.length === 1 ? matches[0]?.object : undefined
}

export function findObjectsBySpokenText(
  snapshot: InteractionSnapshot,
  text: string
): ObjectMatch[] {
  const query = normalizeSpeech(text)
  if (!query) return []

  const objects = snapshot.visibleObjects.filter((object) => object.type !== "page")

  // 中文：先做精确命中，再做包含关系命中，减少短词误匹配。
  // English: Exact matches run before containment matches to reduce false positives from short phrases.
  const exact = objects
    .map((object) => {
      const names = getSpokenNames(object)
      const index = names.findIndex((name) => normalizeSpeech(name) === query)
      if (index < 0) return undefined
      return createObjectMatch(object, 0.78, index === 0 ? "exact_label" : "exact_alias")
    })
    .filter((match): match is ObjectMatch => Boolean(match))

  if (exact.length) return preferRenderedMatches(exact)

  const partial = objects
    .map((object) => {
      const matched = getSpokenNames(object).some((name) => {
        const normalized = normalizeSpeech(name)
        return Boolean(normalized) && (normalized.includes(query) || query.includes(normalized))
      })
      return matched ? createObjectMatch(object, 0.52, "text_contains") : undefined
    })
    .filter((match): match is ObjectMatch => Boolean(match))
  return preferRenderedMatches(partial)
}

function preferRenderedMatches(matches: ObjectMatch[]): ObjectMatch[] {
  const objects = new Set(preferRenderedEntities(matches.map(match => match.object)))
  return matches.filter(match => objects.has(match.object))
}

function findSelectableControlsByOption(
  snapshot: InteractionSnapshot,
  text: string
): InteractionObject[] {
  const query = normalizeSpeech(text)
  if (!query) return []

  return snapshot.visibleObjects.filter((object) => {
    if (!object.primitiveActions?.includes("selectByLabel")) return false
    const options = object.state?.options
    if (!Array.isArray(options)) return false

    return options.some((option) => {
      if (!option || typeof option !== "object") return false
      const optionRecord = option as Record<string, unknown>
      return [optionRecord.label, optionRecord.value]
        .filter((value): value is string => typeof value === "string")
        .some((value) => {
          const normalized = normalizeSpeech(value)
          return Boolean(normalized) && (normalized.includes(query) || query.includes(normalized))
        })
    })
  })
}

function resolveDialogIntent(
  text: string,
  intent: string,
  snapshot: InteractionSnapshot
): ResolvedInteraction | undefined {
  if (intent !== "cancel" && intent !== "confirm") return undefined

  // 中文：弹窗上下文采用 modal_first 策略，“确认/取消”优先落到最上层弹窗内的按钮。
  // English: Dialog context uses a modal-first policy so "confirm/cancel" targets the topmost dialog button.
  const modalContext = [...snapshot.contextStack].reverse().find((context) => context.type === "modal")
  if (!modalContext) return undefined

  const dialog = snapshot.visibleObjects.find((object) => object.id === modalContext.id)
  const childIds = new Set(dialog?.children ?? [])
  const targets = snapshot.visibleObjects.filter((object) => {
    if (!childIds.has(object.id)) return false
    const names = getSpokenNames(object).map(normalizeSpeech)
    if (intent === "cancel") return names.some((name) => /取消|关闭/.test(name))
    return names.some((name) => /^(?:确认(?:执行|操作|删除|提交)?|确定|好的|好)$/.test(name))
  })

  if (targets.length !== 1) {
    return { status: targets.length ? "needs_clarification" : "not_found", utterance: text, intent,
      confidence: 0, reason: "当前弹窗没有唯一匹配的操作" }
  }
  const [target] = targets
  if (matchingDomainActions(target, intent).length > 1) {
    return { status: "needs_clarification", utterance: text, intent, confidence: 0, reason: "弹窗中有多个匹配操作" }
  }
  const action = chooseAction(target, intent)
  return {
    status: "resolved",
    utterance: text,
    intent,
    targetId: target.id,
    ...(action ?? { primitiveAction: "press" }),
    confidence: 0.93,
    reason: `modal_first:${modalContext.id}`,
    resolverId: "rule",
  }
}

function extractTargetText(text: string, intent: string): string {
  // 中文：只去掉命令动词，保留业务名词，便于后续按 label/alias 找对象。
  // English: Removes command verbs while preserving business nouns for later label/alias matching.
  const commandWords: Record<string, RegExp> = {
    click: /^(点击|点一下|点|按一下|按)/,
    open: /^(打开|开启|开)/,
    close: /^(关闭|关掉|关)/,
    delete: /^(删除|移除|删掉)/,
    complete: /^(把)?(.*?)(标记完成|完成|勾选)$/,
    uncomplete: /^(取消完成|取消勾选)/,
    select: /^(选择|切到|切换到|显示|只看)/,
    navigate: /^(回到|返回到?|返回|去|进入|前往|跳转到?|导航到?)/,
    increase: /^(调高|增大|加大)/,
    decrease: /^(调低|减小|降低)/,
    add: /^(添加|新增|创建)/,
  }

  if (intent === "complete") {
    return (
      extractTargetFromCompletionText(text, [
        /^(?:帮我|请|麻烦)?(?:把|将)?(.+?)(?:标记为?完成|改成完成|改为完成|设为完成|置为完成|完成|勾选)$/,
        /^(?:完成|勾选)(.+)$/,
      ]) ?? text
    )
  }

  if (intent === "uncomplete") {
    return (
      extractTargetFromCompletionText(text, [
        /^(?:帮我|请|麻烦)?(?:把|将)?(.+?)(?:取消完成|取消勾选|(?:标记为?|标成|改成|改为|设置[成为]|设为|置为|恢复为?)未完成)$/,
        /^(?:取消完成|取消勾选|恢复)(.+)$/,
      ]) ?? text.replace(commandWords.uncomplete, "").trim()
    )
  }

  return text.replace(commandWords[intent] ?? /$^/, "").trim()
}

function extractTargetFromCompletionText(text: string, patterns: RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = text.match(pattern)
    const target = cleanupTargetText(match?.[1])
    if (target) return target
  }
  return undefined
}

function cleanupTargetText(value: string | undefined): string | undefined {
  const cleaned = value
    ?.replace(/^(帮我|请|麻烦|把|将|给我)+/, "")
    .replace(/(这个|那个|这项|那项|该项|此项)$/g, "")
    .trim()
  return cleaned || undefined
}

function createObjectMatch(
  object: InteractionObject,
  confidence: number,
  reason: ObjectMatch["reason"]
): ObjectMatch {
  return {
    object,
    confidence,
    reason,
  }
}

function isDeicticReference(text: string, targetText: string): boolean {
  if (!/(这个|那个|它|这项|那项|该项|此项|这里|那里)/.test(text)) return false
  if (/(?:这个|那个|这项|那项)(?:任务|按钮|按键|选项|开关|输入框|文本框|搜索框|弹窗|对话框)(?:标记为?完成|完成|勾选|删除|打开|关闭)?[。！!\s]*$/.test(text)) return true
  if (targetText && targetText !== text && normalizeSpeech(removeDeicticWords(targetText))) return false

  const remainder = normalizeSpeech(text)
    .replace(/^(帮我|请|麻烦|把|将|给我)+/, "")
    .replace(/(完成|标记完成|勾选|取消完成|取消勾选|删除|移除|删掉|点击|点一下|点|按一下|按|打开|开启|关闭|关掉|选择|切到|切换|只看|显示|调高|增大|加大|调低|减小|降低|确认|确定|取消)/g, "")
    .replace(/(这个|那个|它|这项|那项|该项|此项|这里|那里)/g, "")

  return remainder.length === 0
}

function removeDeicticWords(value: string): string {
  return value.replace(/(这个|那个|它|这项|那项|该项|此项|这里|那里)/g, "")
}

function findDeicticMatches(
  snapshot: InteractionSnapshot,
  intent: string,
  text: string,
  recentEvents: IntentResolverContext["recentEvents"]
): ObjectMatch[] {
  const focus = snapshot.unifiedFocus
  const expression = text.match(/(?:这个|那个|这项|那项)(?:任务|按钮|按键|选项|开关|输入框|文本框|搜索框|弹窗|对话框)/)?.[0]
  if (expression) {
    const pointer = latestPointerActivation(recentEvents ?? [], snapshot.contextEpoch)
    const raw = snapshot.visibleObjects.find(object => object.type === "raw" && object.id === pointer?.target)
    if (raw && matchesDeicticExpression(raw, expression)) {
      const quality = validConfidence(pointer?.confidence ?? 1)
      return quality ? [createObjectMatch(raw, 0.86 * quality, "deictic")] : []
    }
  }
  const current = focus.selectedObjectIds.map(objectId => ({ objectId, confidence: 1 }))
  if (focus.semanticFocus) current.push(focus.semanticFocus)
  const cues = current.length ? current : [...focus.recentTargets, ...(focus.inputFocus ? [focus.inputFocus] : [])]
  const matches = new Map<string, ObjectMatch>()
  for (const cue of cues) {
    const object = resolveFocusableBusinessObject(snapshot.visibleObjects, cue.objectId, intent)
    if (!object || (expression && !matchesDeicticExpression(object, expression))) continue
    // The legacy adapter converts a match to an explicit ID, so preserve pointing uncertainty here.
    const confidence = 0.86 * validConfidence(cue.confidence)
    if (confidence > (matches.get(object.id)?.confidence ?? 0)) {
      matches.set(object.id, createObjectMatch(object, confidence, "deictic"))
    }
  }
  return [...matches.values()]
}

function resolveFocusableBusinessObject(
  objects: InteractionObject[],
  objectId: string,
  intent: string
): InteractionObject | undefined {
  const object = objects.find((candidate) => candidate.id === objectId)
  if (!object) return undefined
  if (object.type !== "raw" || isEditIntent(intent)) return object

  const parent = findSemanticParent(objects, object)
  if (parent) return parent

  return objects.find((candidate) =>
    candidate.type !== "raw" &&
    candidate.type !== "page" &&
    (candidate.primaryControl === object.id || candidate.children?.includes(object.id))
  ) ?? object
}

function findSemanticParent(
  objects: InteractionObject[],
  object: InteractionObject
): InteractionObject | undefined {
  const seen = new Set<string>()
  let current = object

  while (current.parent && !seen.has(current.parent)) {
    seen.add(current.parent)
    const parent = objects.find((candidate) => candidate.id === current.parent)
    if (!parent) return undefined
    if (parent.type !== "raw" && parent.type !== "page") return parent
    current = parent
  }

  return undefined
}

function isEditIntent(intent: string): boolean {
  return ["select", "increase", "decrease"].includes(intent)
}

function chooseAction(
  object: InteractionObject,
  intent: string,
  options: { ordinal?: number; targetText?: string } = {}
): { actionId?: string; primitiveAction?: PrimitiveAction; params?: Record<string, unknown> } | undefined {
  const actions = matchingDomainActions(object, intent)
  if (actions.length > 1) return undefined
  if (actions.length === 1) return { actionId: actions[0] }

  const supported = new Set<PrimitiveAction>(object.primitiveActions)
  if (intent === "select") {
    if (options.ordinal && supported.has("selectByIndex")) {
      return { primitiveAction: "selectByIndex", params: { index: options.ordinal } }
    }
    if (options.targetText && supported.has("selectByLabel")) {
      return { primitiveAction: "selectByLabel", params: { label: options.targetText } }
    }
  }

  // Prefer setting the requested state over toggling an already-correct control.
  const primitiveAction = primitivePreferences.get(intent)?.find(action => supported.has(action))
  return primitiveAction ? { primitiveAction } : undefined
}

const primitivePreferences = new Map<string, PrimitiveAction[]>([
  ["complete", ["check", "toggle"]],
  ["uncomplete", ["uncheck", "toggle"]],
  ["open", ["check", "open", "toggle", "press"]],
  ["close", ["uncheck", "close", "toggle", "press"]],
  ["select", ["press"]],
  ["navigate", ["press", "open"]],
  ["confirm", ["press"]],
  ["cancel", ["close", "press"]],
  ["increase", ["increase"]],
  ["decrease", ["decrease"]],
  ["click", ["press", "confirm", "select", "focus"]],
])

function getSpokenNames(object: InteractionObject): string[] {
  return [object.label, ...(object.aliases ?? [])].filter(Boolean) as string[]
}

function normalizeSpeech(value: string): string {
  // 中文：语音文本归一化会去掉常见标点和指示词，让“点这个提交”能命中“提交”。
  // English: Speech normalization removes common punctuation and deixis so phrases like "click this submit" match "submit".
  return value
    .toLowerCase()
    .replace(/[，。！？、,.!?:：；;\s"'“”‘’]/g, "")
    .replace(/^这个/, "")
}
