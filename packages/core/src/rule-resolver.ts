import { extractOrdinal, hasUnsupportedOrdinal, isNegativeOrQuestion, ordinalMatches, parseOrdinalNumber, preferRenderedEntities } from "./references"
import type {
  IntentResolver,
  InteractionObject,
  InteractionSnapshot,
  PrimitiveAction,
} from "./types"

// 中文：本地规则 target 描述“从匹配文本里拿哪个槽位，并到 snapshot 的哪类对象里找”。
// English: A local rule target says which matched slot to read and which kind of snapshot object to search.
export type LocalRuleTarget =
  | "route.byLabel"
  | "object.byLabel"
  | "object.byLabelOrIndex"
  | "object.byIndex"
  | "page.current"
  | `entity.${string}.byLabel`
  | `entity.${string}.byIndex`
  | `entity.${string}.byLabelOrIndex`
  | {
      kind: "route"
      slot?: string
    }
  | {
      kind: "object"
      slot?: string
      role?: string
      by?: "label" | "index" | "labelOrIndex"
    }
  | {
      kind: "entity"
      entityType: string
      slot?: string
      by?: "label" | "index" | "labelOrIndex"
    }
  | {
      kind: "page"
    }

export type LocalInteractionRule = {
  id?: string
  intent?: string
  patterns: string[]
  target: LocalRuleTarget
  actionId?: string
  primitiveAction?: PrimitiveAction
  params?: Record<string, string | number | boolean | null>
  confidence?: number
}

export type ConfiguredRuleResolverOptions = {
  id?: string
  rules: LocalInteractionRule[]
}

type PatternMatch = {
  values: Record<string, string>
  text: string
}

// 中文：配置化 resolver 面向应用层常用命令，先做确定性匹配，再交给运行时执行统一校验。
// English: The configured resolver handles app-specific common commands deterministically before runtime validation.
export function createConfiguredRuleResolver(
  options: ConfiguredRuleResolverOptions
): IntentResolver {
  return {
    id: options.id ?? "configured-rule",
    kind: "rule",
    resolve({ utterance, snapshot }) {
      if (isNegativeOrQuestion(utterance)) {
        return { status: "unsupported", utterance, confidence: 0, reason: "未收到明确的执行指令" }
      }
      for (const rule of options.rules) {
        const match = matchRulePatterns(utterance, rule.patterns)
        if (!match) continue

        const targets = resolveRuleTargets(snapshot, rule.target, match)
        if (!targets.length) {
          return {
            status: "not_found",
            utterance,
            intent: rule.intent ?? rule.id,
            confidence: 0,
            reason: `No target matched configured rule${rule.id ? ` ${rule.id}` : ""}.`,
            resolverId: options.id ?? "configured-rule",
          }
        }

        return {
          status: targets.length === 1 ? "resolved" : "needs_clarification",
          utterance,
          intent: rule.intent ?? rule.id,
          targetId: targets.length === 1 ? targets[0].id : undefined,
          targetCandidates: targets.length > 1
            ? targets.map(({ id }) => ({ id, confidence: rule.confidence ?? 0.92 }))
            : undefined,
          actionId: rule.actionId,
          primitiveAction: rule.primitiveAction,
          params: resolveRuleParams(rule.params, match),
          confidence: rule.confidence ?? 0.92,
          reason: rule.id ? `configured_rule:${rule.id}` : "configured_rule",
          resolverId: options.id ?? "configured-rule",
        }
      }

      return {
        status: "not_found",
        utterance,
        confidence: 0,
        reason: "No configured rule matched.",
        resolverId: options.id ?? "configured-rule",
      }
    },
  }
}

function matchRulePatterns(utterance: string, patterns: string[]): PatternMatch | undefined {
  const text = utterance.trim()

  for (const pattern of patterns) {
    const regex = compilePattern(pattern)
    const match = text.match(regex)
    if (!match) continue

    return {
      text,
      values: Object.fromEntries(
        Object.entries(match.groups ?? {}).map(([key, value]) => [key, value.trim()])
      ),
    }
  }

  return undefined
}

// 中文：把“打开{route}”这类模板编译成命名捕获组，便于后续解析 target 和 params。
// English: Compiles templates such as "open {route}" into named capture groups for target and param resolution.
function compilePattern(pattern: string): RegExp {
  let source = "^"
  let cursor = 0
  const placeholder = /\{([a-zA-Z_][\w-]*)\}/g
  let match: RegExpExecArray | null

  while ((match = placeholder.exec(pattern))) {
    source += escapeRegExp(pattern.slice(cursor, match.index))
    source += `(?<${match[1]}>.+?)`
    cursor = match.index + match[0].length
  }

  source += escapeRegExp(pattern.slice(cursor))
  source += "$"
  return new RegExp(source, "i")
}

function resolveRuleTargets(
  snapshot: InteractionSnapshot,
  target: LocalRuleTarget,
  match: PatternMatch
): InteractionObject[] {
  if (typeof target === "string") {
    if (target === "page.current") return snapshot.page ? [snapshot.page] : []
    if (target === "route.byLabel") return resolveRuleTargets(snapshot, { kind: "route" }, match)
    const parsed = target.match(/^(?:object|entity\.(.+))\.by(Label|Index|LabelOrIndex)$/)
    if (!parsed) return []
    const by = parsed[2] === "Index" ? "index" : parsed[2] === "Label" ? "label" : "labelOrIndex"
    return resolveRuleTargets(snapshot, parsed[1]
      ? { kind: "entity", entityType: parsed[1], by }
      : { kind: "object", by }, match)
  }

  if (target.kind === "page") return snapshot.page ? [snapshot.page] : []
  const objects = snapshot.visibleObjects.filter(object => {
    if (object.type === "page") return false
    if (target.kind === "route") return object.role === "route"
    if (target.kind === "entity") return object.entity?.type === target.entityType
    return !target.role || object.role === target.role
  })
  const by = target.kind === "route" ? "label" : target.by ?? "labelOrIndex"
  const value = readSlot(match, target.slot ?? (target.kind === "route" ? "route" : undefined))
  if (by !== "label") {
    if (hasUnsupportedOrdinal(value)) return []
    // A template such as 第{item}个 captures only the numeral. Never read another slot's index.
    const ordinal = extractOrdinal(value) ??
      (by === "index" || match.text.includes("第" + value) ? parseOrdinalNumber(value) : undefined)
    if (ordinal !== undefined) {
      const candidates = target.kind === "object" && !target.role
        ? objects.filter(object => object.role === "list_item" || object.type === "composite")
        : objects
      return ordinalMatches(candidates, ordinal)
    }
    if (by === "index") return []
  }

  const query = normalizeSpeech(value)
  if (!query) return []
  const names = objects.map(object => ({
    object, values: getObjectNames(object).map(normalizeSpeech).filter(Boolean),
  }))
  const exact = names.filter(item => item.values.includes(query))
  const matched = exact.length ? exact : names.filter(item =>
    item.values.some(name => name.includes(query) || query.includes(name))
  )
  return preferRenderedEntities(matched.map(item => item.object))
}

function resolveRuleParams(
  params: LocalInteractionRule["params"],
  match: PatternMatch
): Record<string, unknown> | undefined {
  if (!params) return undefined

  const output: Record<string, unknown> = {}
  Object.entries(params).forEach(([key, value]) => {
    // 中文：以 `$slot` 开头的字符串会从模板捕获值中读取，其他值按常量透传。
    // English: Strings beginning with `$slot` read from captured template values; other values pass through as constants.
    if (typeof value === "string" && value.startsWith("$")) {
      output[key] = match.values[value.slice(1)] ?? ""
      return
    }
    output[key] = value
  })
  return output
}

function readSlot(match: PatternMatch, preferred?: string): string {
  // 中文：按常见槽位名兜底读取，降低简单规则的配置成本。
  // English: Falls back through common slot names so simple rules need less configuration.
  if (preferred && match.values[preferred]) return match.values[preferred]
  return (
    match.values.target ??
    match.values.item ??
    match.values.object ??
    match.values.entity ??
    match.values.route ??
    match.values.name ??
    match.text
  )
}

function getObjectNames(object: InteractionObject): string[] {
  return [object.label, ...(object.aliases ?? [])].filter(Boolean) as string[]
}

function normalizeSpeech(value: string): string {
  return value
    .toLowerCase()
    .replace(/[，。！？、,.!?:：；;\s"'“”‘’]/g, "")
    .replace(/^这个/, "")
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
