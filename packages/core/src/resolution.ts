import {
  defaultFusionWeights,
  rankInteractionCandidates,
  resolveFusionWeights,
  type FusionRankerOptions,
  type FusionRankerResult,
} from "./fusion"
import type {
  IntentResolver,
  IntentResolverContext,
  InteractionSnapshot,
  ResolvedInteraction,
  ResolverKind,
  ResolverMode,
} from "./types"
import type {
  InteractionDecision,
  InteractionTurn,
  RankedInteractionCandidate,
  SemanticIntentHypothesis,
  TargetReference,
} from "./turn"
import { buildFusionContext, type FusionContext } from "./fusion-context"

export type FusionOutcome =
  | {
      status: "ready"
      decision: InteractionDecision
      candidates: RankedInteractionCandidate[]
    }
  | {
      status: "needs_clarification"
      reason:
        | "target_ambiguous"
        | "action_ambiguous"
        | "missing_slots"
        | "low_confidence"
        | "context_changed"
        | string
      candidates: RankedInteractionCandidate[]
      missingSlots?: string[]
      actionCandidates?: string[]
    }
  | {
      status: "not_found"
      reason: string
      candidates: RankedInteractionCandidate[]
    }

export type ResolutionBundle = {
  turnId: string
  resolutionRevision: number
  anchor: InteractionTurn["anchor"]
  resolverIds: string[]
  hypotheses: SemanticIntentHypothesis[]
  fusion: FusionOutcome
  startedAt: number
  completedAt: number
  fusionSummary: FusionSummary
  legacyResolution?: ResolvedInteraction
}

export type FusionSummary = {
  contextEpoch: number
  eventWindow: {
    start: number
    end: number
    eventIds: string[]
  }
  referenceAt: number
}

export type IntentResolverOutput =
  | {
      kind: "hypotheses"
      resolverId: string
      hypotheses: SemanticIntentHypothesis[]
    }
  | {
      kind: "legacy_resolution"
      resolverId: string
      resolution: ResolvedInteraction
    }

export type IntentResolverV2 = {
  id: string
  kind?: ResolverKind
  resolve(
    context: IntentResolverContext
  ): IntentResolverOutput | Promise<IntentResolverOutput>
}

export function adaptLegacyIntentResolver(resolver: IntentResolver): IntentResolverV2 {
  return {
    id: resolver.id,
    kind: resolver.kind,
    async resolve(context) {
      const voiceAlternatives = getVoiceResolutionAlternatives(context.voiceInput)
      if (voiceAlternatives.length > 1) {
        const hypotheses: SemanticIntentHypothesis[] = []
        let fallbackResolution: ResolvedInteraction | undefined

        for (const alternative of voiceAlternatives) {
          if (context.signal?.aborted) break
          const raw = await resolver.resolve({
            ...context,
            utterance: alternative.text,
            voiceInput: context.voiceInput
              ? {
                  ...context.voiceInput,
                  text: alternative.text,
                  confidence: alternative.confidence ?? context.voiceInput.confidence,
                }
              : undefined,
          })
          const resolutions = (Array.isArray(raw) ? raw : [raw]).map((resolution) =>
            adjustVoiceAlternativeResolution(resolution, context.voiceInput, alternative)
          )

          for (const resolution of resolutions) {
            fallbackResolution = chooseVoiceFallbackResolution(fallbackResolution, resolution)
            hypotheses.push(
              ...resolvedInteractionToHypotheses(
                resolution,
                resolution.resolverId ?? resolver.id,
                context.snapshot,
                inferResolverKind(resolver)
              )
            )
          }
        }

        if (hypotheses.length > 0) {
          return {
            kind: "hypotheses",
            resolverId: resolver.id,
            hypotheses,
          }
        }

        return {
          kind: "legacy_resolution",
          resolverId: fallbackResolution?.resolverId ?? resolver.id,
          resolution:
            fallbackResolution ?? {
              status: "not_found",
              utterance: context.voiceInput?.text ?? context.utterance,
              confidence: 0,
              reason: "No voice alternative resolved.",
              resolverId: resolver.id,
            },
        }
      }

      const raw = await resolver.resolve(
        context.voiceInput
          ? {
              ...context,
              voiceInput: {
                ...context.voiceInput,
                text: context.utterance,
              },
            }
          : context
      )
      if (Array.isArray(raw)) {
        return {
          kind: "hypotheses",
          resolverId: resolver.id,
          hypotheses: raw.flatMap((resolution, index) =>
            resolvedInteractionToHypotheses(
              adjustVoiceAlternativeResolution(resolution, context.voiceInput, {
                text: context.utterance,
                confidence: context.voiceInput?.confidence,
              }),
              resolution.resolverId ?? `${resolver.id}:${index + 1}`,
              context.snapshot,
              inferResolverKind(resolver)
            )
          ),
        }
      }

      const resolution = adjustVoiceAlternativeResolution(raw, context.voiceInput, {
        text: context.utterance,
        confidence: context.voiceInput?.confidence,
      })
      return {
        kind: "legacy_resolution",
        resolverId: resolution.resolverId ?? resolver.id,
        resolution,
      }
    },
  }
}

type VoiceResolutionAlternative = {
  text: string
  confidence?: number
}

function getVoiceResolutionAlternatives(
  input: IntentResolverContext["voiceInput"]
): VoiceResolutionAlternative[] {
  if (!input) return []
  const seen = new Set<string>()
  return [
    { text: input.text, confidence: input.confidence },
    ...(input.nBest ?? []),
  ]
    .map((alternative) => ({
      text: alternative.text.trim(),
      confidence: alternative.confidence,
    }))
    .filter((alternative) => {
      if (!alternative.text || seen.has(alternative.text)) return false
      seen.add(alternative.text)
      return true
    })
}

function adjustVoiceAlternativeResolution(
  resolution: ResolvedInteraction,
  input: IntentResolverContext["voiceInput"],
  alternative: VoiceResolutionAlternative
): ResolvedInteraction {
  if (!input) return resolution
  const confidenceScale = alternative.confidence ?? input.confidence ?? 1
  const reason =
    alternative.text === input.text
      ? resolution.reason
      : [
          resolution.reason,
          `asr_alternative:${alternative.text}`,
        ]
          .filter(Boolean)
          .join(";")

  return {
    ...resolution,
    utterance: input.text,
    confidence: clamp01(resolution.confidence * confidenceScale),
    targetCandidates: resolution.targetCandidates?.map((candidate) => ({
      ...candidate,
      confidence: clamp01(candidate.confidence * confidenceScale),
    })),
    reason,
  }
}

function chooseVoiceFallbackResolution(
  current: ResolvedInteraction | undefined,
  next: ResolvedInteraction
): ResolvedInteraction {
  if (!current) return next
  if (next.status === "resolved" && current.status !== "resolved") return next
  if (next.status === current.status && next.confidence > current.confidence) return next
  return current
}

export async function resolveInteractionTurn(input: {
  turn: InteractionTurn
  snapshot: InteractionSnapshot
  contextEpoch: number
  resolvers: IntentResolverV2[]
  mode?: ResolverMode
  signal?: AbortSignal
  now?: number
  fusion?: FusionRankerOptions
}): Promise<ResolutionBundle> {
  if (input.signal?.aborted) throw new Error("Resolution was aborted.")
  if (input.turn.contextEpoch !== input.contextEpoch) throw new Error("Turn context epoch changed.")

  const startedAt = input.now ?? Date.now()
  const resolverIds: string[] = []
  const hypotheses: SemanticIntentHypothesis[] = []
  let legacyResolution: ResolvedInteraction | undefined
  const fusionContext = buildFusionContext({
    turnId: input.turn.id,
    resolutionRevision: input.turn.resolutionRevision,
    anchor: input.turn.anchor,
    snapshot: input.snapshot,
    input: input.turn.input,
    now: startedAt,
    timing: {
      beforeMs: input.fusion?.weights?.eventWindowBeforeMs ?? defaultFusionWeights.eventWindowBeforeMs,
      afterMs: input.fusion?.weights?.eventWindowAfterMs ?? defaultFusionWeights.eventWindowAfterMs,
    },
  })

  for (const resolver of orderResolvers(input.resolvers, input.mode)) {
    if (input.signal?.aborted) throw new Error("Resolution was aborted.")
    if (shouldSkipResolver(resolver, input.mode)) continue
    if (shouldShortCircuitResolverGroup(resolver, input.mode, fusionContext, hypotheses, input.fusion)) {
      break
    }

    const output = await resolver.resolve({
      utterance: input.turn.input.text,
      snapshot: input.snapshot,
      turnId: input.turn.id,
      voiceInput: input.turn.input.kind === "text" ? undefined : input.turn.input,
      recentEvents: input.snapshot.recentEvents,
      signal: input.signal,
    })
    resolverIds.push(output.resolverId)
    if (output.kind === "hypotheses") {
      hypotheses.push(...normalizeHypotheses(output.hypotheses, output.resolverId))
    } else {
      legacyResolution = output.resolution
      hypotheses.push(
        ...resolvedInteractionToHypotheses(
          output.resolution,
          output.resolverId,
          input.snapshot,
          inferResolverKind(resolver)
        )
      )
    }
  }

  const modeAdjustedHypotheses = applyResolverModeHypothesisPolicy(
    hypotheses,
    input.mode,
    input.fusion
  )
  const mergedHypotheses = mergeDuplicateHypotheses(modeAdjustedHypotheses)
  const ranked = rankInteractionCandidates(fusionContext, mergedHypotheses, input.fusion)
  const fusion = toFusionOutcome(ranked)
  const completedAt = Date.now()

  return {
    turnId: input.turn.id,
    resolutionRevision: input.turn.resolutionRevision,
    anchor: input.turn.anchor,
    resolverIds,
    hypotheses: mergedHypotheses,
    fusion,
    startedAt,
    completedAt,
    fusionSummary: summarizeFusionContext(fusionContext),
    legacyResolution:
      legacyResolution ?? legacyResolvedInteractionFromBundle(input.turn, fusion, mergedHypotheses),
  }
}

function summarizeFusionContext(context: FusionContext): FusionSummary {
  const eventTimestamps = context.events.map((event) => event.timestamp)
  const referenceAt = context.utterance.endedAt ?? context.utterance.finalAt
  return {
    contextEpoch: context.contextEpoch,
    eventWindow: {
      start: eventTimestamps.length > 0 ? Math.min(...eventTimestamps) : referenceAt,
      end: eventTimestamps.length > 0 ? Math.max(...eventTimestamps) : referenceAt,
      eventIds: context.events.map((event) => event.id),
    },
    referenceAt,
  }
}

export function legacyResolvedInteractionFromBundle(
  turn: InteractionTurn,
  fusion: FusionOutcome,
  hypotheses: SemanticIntentHypothesis[] = turn.hypotheses
): ResolvedInteraction {
  if (fusion.status !== "ready") {
    return {
      status: fusion.status === "needs_clarification" ? "needs_clarification" : "not_found",
      utterance: turn.input.text,
      confidence: 0,
      reason: fusion.reason,
      targetCandidates: fusion.candidates.slice(0, 5).map((candidate) => ({
        id: candidate.targetId,
        confidence: candidate.score,
        reason: candidate.rejected?.reason,
      })),
    }
  }

  return {
    status: "resolved",
    utterance: turn.input.text,
    intent: hypotheses.find((item) => item.id === fusion.decision.hypothesisId)?.intent,
    targetId: fusion.decision.targetId,
    actionId: fusion.decision.actionId,
    primitiveAction: fusion.decision.primitiveAction,
    params: fusion.decision.params,
    confidence: fusion.decision.score,
    reason: "resolution_bundle",
  }
}

function toFusionOutcome(result: FusionRankerResult): FusionOutcome {
  if (result.status === "ready") {
    return {
      status: "ready",
      decision: result.decision,
      candidates: result.candidates,
    }
  }
  return {
    status: result.status,
    reason: result.reason,
    candidates: result.candidates,
  }
}

function normalizeHypotheses(
  hypotheses: SemanticIntentHypothesis[],
  resolverId: string
): SemanticIntentHypothesis[] {
  return hypotheses.map((hypothesis, index) => ({
    ...hypothesis,
    id: hypothesis.id || `${resolverId}:hypothesis:${index + 1}`,
    resolverId: hypothesis.resolverId || resolverId,
    confidence: clamp01(hypothesis.confidence),
  }))
}

function resolvedInteractionToHypotheses(
  resolution: ResolvedInteraction,
  resolverId: string,
  snapshot?: InteractionSnapshot,
  resolverKind?: ResolverKind
): SemanticIntentHypothesis[] {
  if (resolution.status !== "resolved" && resolution.status !== "needs_clarification") {
    return []
  }

  const references =
    resolution.targetCandidates?.map((candidate) => ({
      targetReference: { kind: "explicit_id", objectId: candidate.id } satisfies TargetReference,
      confidence: candidate.confidence,
      actionHint: inferLegacyActionHint(resolution, candidate.id, snapshot),
    })) ??
    (resolution.targetId
      ? [
          {
            targetReference: {
              kind: "explicit_id",
              objectId: resolution.targetId,
            } satisfies TargetReference,
            confidence: resolution.confidence,
            actionHint: inferLegacyActionHint(resolution, resolution.targetId, snapshot),
          },
        ]
      : [
          {
            targetReference: { kind: "unspecified" } satisfies TargetReference,
            confidence: resolution.confidence,
            actionHint: resolution.actionId ?? resolution.primitiveAction,
          },
        ])

  return references.map((reference, index) => ({
    id: `${resolverId}:legacy:${index + 1}`,
    resolverId,
    source: resolverKind === "model" ? "llm" : "rule",
    intent: resolution.intent ?? resolution.actionId ?? resolution.primitiveAction ?? "unknown",
    actionHint: reference.actionHint,
    targetReference: reference.targetReference,
    slots: resolution.params ?? {},
    confidence: clamp01(reference.confidence),
    reason: resolution.reason,
  }))
}

function mergeDuplicateHypotheses(
  hypotheses: SemanticIntentHypothesis[]
): SemanticIntentHypothesis[] {
  const byKey = new Map<string, SemanticIntentHypothesis>()
  for (const hypothesis of hypotheses) {
    const key = JSON.stringify({
      intent: hypothesis.intent,
      actionHint: hypothesis.actionHint,
      targetReference: hypothesis.targetReference,
      slots: hypothesis.slots,
    })
    const existing = byKey.get(key)
    if (!existing || hypothesis.confidence > existing.confidence) byKey.set(key, hypothesis)
  }
  return [...byKey.values()]
}

function applyResolverModeHypothesisPolicy(
  hypotheses: SemanticIntentHypothesis[],
  mode: ResolverMode = "rule-first",
  fusion?: FusionRankerOptions
): SemanticIntentHypothesis[] {
  if (mode !== "rule-first") return hypotheses
  const weights = resolveFusionWeights(fusion)
  const modelFallbackReady = hypotheses.some(
    (hypothesis) =>
      hypothesis.source === "llm" && hypothesis.confidence >= weights.modelFallbackMinConfidence
  )
  if (!modelFallbackReady) return hypotheses
  // 中文：模型给出可信回退时，规则假设按系数衰减而非直接丢弃，仍允许强 GUI 证据（焦点/选中/最近目标）让规则候选在 fusion 中胜出。
  // English: Once the model gives a trustworthy fallback, rule hypotheses are damped rather than dropped, so strong GUI evidence (focus/selection/recent target) can still let a rule candidate win in fusion.
  return hypotheses.map((hypothesis) =>
    hypothesis.source === "llm"
      ? hypothesis
      : { ...hypothesis, confidence: clamp01(hypothesis.confidence * weights.ruleFallbackDampingFactor) }
  )
}

function inferLegacyActionHint(
  resolution: ResolvedInteraction,
  targetId: string | undefined,
  snapshot: InteractionSnapshot | undefined
): string | undefined {
  if (resolution.actionId || resolution.primitiveAction) {
    return resolution.actionId ?? resolution.primitiveAction
  }
  if (!targetId || !snapshot || !resolution.intent) return undefined

  const target = snapshot.visibleObjects.find((object) => object.id === targetId)
  if (!target) return undefined
  const actions = target.actions ?? []
  const primitives = target.primitiveActions ?? []
  const domain = (suffixes: string[]) =>
    actions.find((action) =>
      suffixes.some((suffix) =>
        suffix.startsWith(".")
          ? action.endsWith(suffix)
          : action === suffix || action.endsWith(`.${suffix}`)
      )
    )
  const primitive = (candidates: string[]) =>
    primitives.find((action) => candidates.includes(action))

  if (resolution.intent === "complete") {
    return domain([".complete", "complete"]) ?? primitive(["check", "toggle"])
  }
  if (resolution.intent === "delete") {
    return domain([".delete", "delete"])
  }
  if (resolution.intent === "open" || resolution.intent === "navigate") {
    return domain([".open", ".goto", ".navigate", "open", "goto", "navigate"]) ??
      primitive(["press", "open"])
  }
  if (resolution.intent === "select") {
    return domain([".filter", ".select", ".goto", ".navigate", "goto", "navigate"]) ??
      primitive(["press", "selectByLabel", "selectByIndex"])
  }

  return undefined
}

function orderResolvers(
  resolvers: IntentResolverV2[],
  mode: ResolverMode = "rule-first"
): IntentResolverV2[] {
  if (mode === "llm-first") {
    return [...resolvers].sort((left, right) => modelSort(right) - modelSort(left))
  }
  if (mode === "rule-first" || mode === "rule-only") {
    return [...resolvers].sort((left, right) => modelSort(left) - modelSort(right))
  }
  return resolvers
}

function shouldSkipResolver(
  resolver: IntentResolverV2,
  mode: ResolverMode = "rule-first"
): boolean {
  return mode === "rule-only" && inferResolverKind(resolver) === "model"
}

function shouldShortCircuitResolverGroup(
  resolver: IntentResolverV2,
  mode: ResolverMode = "rule-first",
  fusionContext: FusionContext,
  hypotheses: SemanticIntentHypothesis[],
  fusion?: FusionRankerOptions
): boolean {
  if (!hypotheses.length) return false
  const modelResolver = inferResolverKind(resolver) === "model"
  const weights = resolveFusionWeights(fusion)
  if (mode === "rule-first" && modelResolver) {
    return hasReadyFusion(fusionContext, hypotheses, fusion, weights.ruleFirstShortCircuitMinConfidence)
  }
  if (mode === "llm-first" && !modelResolver) {
    return hasReadyFusion(fusionContext, hypotheses, fusion, weights.llmFirstShortCircuitMinConfidence)
  }
  return false
}

function hasReadyFusion(
  fusionContext: FusionContext,
  hypotheses: SemanticIntentHypothesis[],
  fusion?: FusionRankerOptions,
  minimumHypothesisConfidence = 0
): boolean {
  const mergedHypotheses = mergeDuplicateHypotheses(hypotheses)
  const result = rankInteractionCandidates(
    fusionContext,
    mergedHypotheses,
    fusion
  )
  if (result.status !== "ready") return false
  const decisionHypothesis = mergedHypotheses.find(
    (hypothesis) => hypothesis.id === result.decision.hypothesisId
  )
  return (decisionHypothesis?.confidence ?? 0) >= minimumHypothesisConfidence
}

function modelSort(resolver: IntentResolverV2): number {
  return inferResolverKind(resolver) === "model" ? 1 : 0
}

const warnedResolverKindFallbackIds = new Set<string>()

function inferResolverKind(resolver: Pick<IntentResolverV2, "id" | "kind">): ResolverKind {
  if (resolver.kind) return resolver.kind
  if (matchesModelResolverId(resolver.id)) {
    warnResolverKindFallback(resolver.id)
    return "model"
  }
  return "rule"
}

function matchesModelResolverId(id: string): boolean {
  return /llm|model|openai|anthropic|assistant/i.test(id)
}

function warnResolverKindFallback(id: string): void {
  if (warnedResolverKindFallbackIds.has(id)) return
  warnedResolverKindFallbackIds.add(id)
  console.warn(
    `[omni-ui] Resolver "${id}" was inferred as kind "model" from its id. ` +
      `Set resolver.kind explicitly to "rule" or "model".`
  )
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}
