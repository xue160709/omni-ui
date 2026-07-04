import {
  legacyResolvedInteractionFromBundle,
  resolveInteractionTurn,
  transitionTurn,
  type IntentResolverV2,
  type InteractionSnapshot,
  type InteractionTurn,
  type ResolvedInteraction,
  type VoiceInput,
} from "@xue160709/omni-ui-core/advanced"

export async function resolvePartialVoicePreview(
  input: VoiceInput,
  turn: InteractionTurn,
  snapshot: InteractionSnapshot,
  options: {
    resolvers: IntentResolverV2[]
    signal?: AbortSignal
  }
): Promise<ResolvedInteraction> {
  const bundle = await resolveInteractionTurn({
    turn,
    snapshot,
    contextEpoch: snapshot.contextEpoch,
    resolvers: options.resolvers,
    mode: "rule-only",
    signal: options.signal,
  })
  const resolution = legacyResolvedInteractionFromBundle(
    turn,
    bundle.fusion,
    bundle.hypotheses
  )
  return {
    ...resolution,
    resolverId: bundle.resolverIds[0] ?? resolution.resolverId,
    provenance: {
      turnId: turn.id,
      anchor: turn.anchor,
      source: {
        modality: "voice",
        resolverIds: bundle.resolverIds,
        modelGenerated: false,
      },
      resolvedAt: bundle.completedAt,
    },
  }
}

export function createPartialVoicePreviewTurn(
  createdTurn: InteractionTurn,
  resolution: ResolvedInteraction,
  previousTurn?: InteractionTurn
): InteractionTurn {
  const listening = transitionTurn(createdTurn, {
    type: "voice.partial",
    status: "listening",
    at: createdTurn.updatedAt,
  })

  return {
    ...listening,
    candidates: previewCandidatesFromResolution(resolution),
    decision: undefined,
    clarification: undefined,
    error:
      resolution.status === "resolved" || resolution.status === "needs_clarification"
        ? undefined
        : {
            code: resolution.status,
            message: resolution.reason ?? "Partial voice preview did not resolve.",
          },
    revision: (previousTurn?.revision ?? 0) + 1,
    inputRevision: (previousTurn?.inputRevision ?? 0) + 1,
    transcriptRevisions: [
      ...(previousTurn?.transcriptRevisions ?? []),
      createdTurn.input,
    ].slice(-10) as VoiceInput[],
  }
}

export function createPartialVoiceListeningTurn(
  createdTurn: InteractionTurn,
  previousTurn?: InteractionTurn
): InteractionTurn {
  const listening = transitionTurn(createdTurn, {
    type: "voice.partial",
    status: "listening",
    at: createdTurn.updatedAt,
  })

  return {
    ...listening,
    decision: undefined,
    clarification: undefined,
    error: undefined,
    revision: (previousTurn?.revision ?? 0) + 1,
    inputRevision: (previousTurn?.inputRevision ?? 0) + 1,
    transcriptRevisions: [
      ...(previousTurn?.transcriptRevisions ?? []),
      createdTurn.input,
    ].slice(-10) as VoiceInput[],
  }
}

export function previewCandidatesFromResolution(
  resolution: ResolvedInteraction
): InteractionTurn["candidates"] {
  const candidates = resolution.targetCandidates?.length
    ? resolution.targetCandidates.map((candidate) => ({
        targetId: candidate.id,
        score: candidate.confidence,
      }))
    : resolution.targetId
      ? [{ targetId: resolution.targetId, score: resolution.confidence }]
      : []

  return candidates.map((candidate, index) => ({
    id: `preview_${resolution.provenance?.turnId ?? "turn"}_${index + 1}`,
    hypothesisId: resolution.resolverId ?? "preview",
    targetId: candidate.targetId,
    actionId: resolution.actionId,
    primitiveAction: resolution.primitiveAction,
    params: resolution.params ?? {},
    score: candidate.score,
    evidence: [],
  }))
}

export function decisionFromResolution(resolution: ResolvedInteraction): InteractionTurn["decision"] {
  if (resolution.status !== "resolved" || !resolution.targetId) return undefined
  if (!resolution.actionId && !resolution.primitiveAction) return undefined

  return {
    candidateId: `candidate_${resolution.provenance?.turnId ?? "legacy"}_${resolution.targetId}`,
    hypothesisId: resolution.resolverId ?? "legacy",
    targetId: resolution.targetId,
    actionId: resolution.actionId,
    primitiveAction: resolution.primitiveAction,
    params: resolution.params ?? {},
    score: resolution.confidence,
    confidenceMargin: resolution.confidence,
    evidence: [],
    contextEpoch: resolution.provenance?.anchor.contextEpoch ?? 0,
    decidedAt: resolution.provenance?.resolvedAt ?? Date.now(),
  }
}

export function getPartialVoiceTurnId(
  sessionKey: string,
  sessions: Map<string, string>,
  createId: () => string
): string {
  const existing = sessions.get(sessionKey)
  if (existing) return existing
  const next = createId()
  sessions.set(sessionKey, next)
  return next
}

export function voiceSessionKey(input: VoiceInput): string {
  return input.sessionId ? `session:${input.sessionId}` : `partial:${input.startedAt ?? input.receivedAt}`
}
