import {
  buildActionPayload,
  transitionTurn,
  type InteractionDecision,
  type InteractionSnapshot,
  type RankedInteractionCandidate,
  type ResolvedInteraction,
  type ResolutionBundle,
  type InteractionTurn,
} from "@xue160709/omni-ui-core/advanced"
import { resolutionFromTurnDecision, stripActionType } from "./runtime-dispatch"

export function resolveClarificationAnswer(
  answer: string,
  activeTurn: InteractionTurn | undefined,
  snapshot: InteractionSnapshot
): RankedInteractionCandidate | undefined {
  if (activeTurn?.status !== "needs_clarification") return undefined
  const request = activeTurn.clarification
  if (!request || request.missingSlots?.length || request.resolutionRevision !== activeTurn.resolutionRevision ||
      request.contextEpoch !== snapshot.contextEpoch || activeTurn.anchor.contextHash !== snapshot.contextHash ||
      (request.expiresAt !== undefined && request.expiresAt <= Date.now())) return undefined
  const candidates = clarificationCandidatesFromTurn(activeTurn)
  if (!candidates.length) return undefined

  const selected =
    candidates[parseClarificationOrdinal(answer) - 1] ??
    findClarificationCandidateByLabel(answer, candidates, snapshot)
  if (!selected || selected.rejected) return undefined

  const target = snapshot.visibleObjects.find((object) => object.id === selected.targetId)
  if (!target) return undefined
  if (!selected.actionId && !selected.primitiveAction) return undefined
  const hypothesis = activeTurn.hypotheses.find(
    (item) => item.id === selected.hypothesisId
  )

  if (!hypothesis || hypothesis.missingSlots?.length) return undefined
  return selected
}

export function turnFromClarification(
  turn: InteractionTurn,
  selected: RankedInteractionCandidate,
  snapshot: InteractionSnapshot,
  clarifiedBy: "text" | "voice"
): InteractionTurn {
  const decision = freezeDecisionParams(turn, {
    candidateId: selected.id,
    hypothesisId: selected.hypothesisId,
    targetId: selected.targetId,
    actionId: selected.actionId,
    primitiveAction: selected.primitiveAction,
    params: selected.params,
    score: selected.score,
    confidenceMargin: selected.score,
    evidence: selected.evidence,
    contextEpoch: turn.contextEpoch,
    decidedAt: Date.now(),
    clarifiedBy,
  }, snapshot)
  return transitionTurn(turn, {
    type: "clarification.answered",
    status: "ready",
    resolutionRevision: turn.resolutionRevision + 1,
    candidates: [selected],
    decision,
  })
}

function clarificationCandidatesFromTurn(
  turn: InteractionTurn
): RankedInteractionCandidate[] {
  const candidates =
    turn.clarification?.candidates && turn.clarification.candidates.length > 0
      ? turn.clarification.candidates
      : turn.candidates
  const candidateIds = turn.clarification?.candidateIds
  if (!candidateIds?.length) return candidates

  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]))
  return candidateIds
    .map((candidateId) => byId.get(candidateId))
    .filter((candidate): candidate is RankedInteractionCandidate => Boolean(candidate))
}

export function turnFromResolutionBundle(
  resolvingTurn: InteractionTurn,
  bundle: ResolutionBundle,
  snapshot: InteractionSnapshot
): InteractionTurn {
  const resolutionRevision = resolvingTurn.resolutionRevision + 1

  if (bundle.fusion.status === "ready") {
    const decision = freezeDecisionParams(
      { ...resolvingTurn, hypotheses: bundle.hypotheses }, bundle.fusion.decision, snapshot
    )
    return transitionTurn(resolvingTurn, {
      type: "resolution.completed",
      status: "ready",
      resolutionRevision,
      hypotheses: bundle.hypotheses,
      candidates: bundle.fusion.candidates,
      decision,
    })
  }

  if (bundle.fusion.status === "needs_clarification") {
    return transitionTurn(resolvingTurn, {
      type: "clarification.requested",
      status: "needs_clarification",
      resolutionRevision,
      hypotheses: bundle.hypotheses,
      candidates: bundle.fusion.candidates,
      clarification: {
        id: `clarification_${resolvingTurn.id}_${resolutionRevision}`,
        turnId: resolvingTurn.id,
        resolutionRevision,
        contextEpoch: resolvingTurn.contextEpoch,
        prompt: bundle.fusion.reason ?? "需要进一步澄清",
        candidateIds: bundle.fusion.candidates.slice(0, 5).map((candidate) => candidate.id),
        candidates: bundle.fusion.candidates.slice(0, 5),
        missingSlots: bundle.fusion.missingSlots,
        createdAt: bundle.completedAt,
      },
    })
  }

  return transitionTurn(resolvingTurn, {
    type: "resolution.failed",
    status: "rejected",
    resolutionRevision,
    hypotheses: bundle.hypotheses,
    candidates: bundle.fusion.candidates,
    error: {
      code: bundle.fusion.status,
      message: bundle.fusion.reason ?? "No interaction target was resolved.",
    },
  })
}

export function freezeDecisionParams(
  turn: InteractionTurn,
  decision: InteractionDecision,
  snapshot: InteractionSnapshot
): InteractionDecision {
  if (!decision.actionId) return decision

  const winner = turn.hypotheses.find(item => item.id === decision.hypothesisId)
  const candidate: ResolvedInteraction = {
    status: "resolved",
    resolverId: winner?.resolverId,
    intent: winner?.intent,
    utterance: turn.input.text,
    targetId: decision.targetId,
    actionId: decision.actionId,
    primitiveAction: decision.primitiveAction,
    params: decision.params,
    confidence: decision.score,
    reason: "turn_decision",
    provenance: {
      turnId: turn.id,
      anchor: turn.anchor,
      source: {
        modality: decision.clarifiedBy === "voice" ? "voice" : turn.source,
        resolverIds: turn.hypotheses.map(item => item.resolverId),
        modelGenerated: winner?.source === "llm",
      },
      resolvedAt: decision.decidedAt,
    },
  }

  return {
    ...decision,
    params: stripActionType(
      buildActionPayload(snapshot, {
        actionId: decision.actionId,
        targetId: decision.targetId,
        baseStateVersion: turn.anchor.stateVersion,
        candidate,
        utterance: turn.input.text,
      })
    ),
  }
}

export function legacyResolutionFromTurnBundle(
  turn: InteractionTurn,
  bundle: ResolutionBundle
): ResolvedInteraction {
  const resolved = resolutionFromTurnDecision(turn)
  if (resolved) return resolved

  if (turn.status === "needs_clarification") {
    return {
      status: "needs_clarification",
      utterance: turn.input.text,
      intent: turn.hypotheses[0]?.intent,
      confidence: turn.candidates[0]?.score ?? 0,
      reason: turn.clarification?.prompt ?? "需要进一步澄清",
      targetCandidates: turn.candidates.slice(0, 5).map((candidate) => ({
        id: candidate.targetId,
        confidence: candidate.score,
        reason: candidate.rejected?.reason,
      })),
      resolverId: bundle.resolverIds[0] ?? "resolution_bundle",
      provenance: {
        turnId: turn.id,
        anchor: turn.anchor,
        source: {
          modality: turn.source,
          resolverIds: bundle.resolverIds,
          modelGenerated: turn.hypotheses.some((hypothesis) => hypothesis.source === "llm"),
        },
        resolvedAt: bundle.completedAt,
      },
    }
  }

  return {
    status: "not_found",
    utterance: turn.input.text,
    intent: turn.hypotheses[0]?.intent,
    confidence: 0,
    reason: turn.error?.message ?? "No interaction target was resolved.",
    targetCandidates: turn.candidates.slice(0, 5).map((candidate) => ({
      id: candidate.targetId,
      confidence: candidate.score,
      reason: candidate.rejected?.reason,
    })),
    resolverId: bundle.resolverIds[0] ?? "resolution_bundle",
  }
}

function parseClarificationOrdinal(answer: string): number {
  const text = answer.trim().replace(/[。！!，,]+$/, "")
  const digit = text.match(/^(?:选(?:择)?|是|就选)?\s*第?\s*(\d+)\s*(?:个|项|条|行)?$/)
  if (digit) return Number(digit[1])
  const words: Record<string, number> = {
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
  }
  const word = text.match(/^(?:选(?:择)?|是|就选)?\s*第?\s*([一二两三四五])\s*(?:个|项|条|行)?$/)
  return word ? words[word[1]] ?? 0 : 0
}

function findClarificationCandidateByLabel(
  answer: string,
  candidates: RankedInteractionCandidate[],
  snapshot: InteractionSnapshot
): RankedInteractionCandidate | undefined {
  const query = normalizeClarificationText(answer)
  if (!query) return undefined
  const matches = candidates.filter((candidate) => {
    const object = snapshot.visibleObjects.find((item) => item.id === candidate.targetId)
    if (!object) return false
    return [object.label, ...(object.aliases ?? [])]
      .filter((value): value is string => typeof value === "string")
      .some((value) => {
        const label = normalizeClarificationText(value)
        return label === query
      })
  })
  return matches.length === 1 ? matches[0] : undefined
}

function normalizeClarificationText(value: string): string {
  return value.toLowerCase().replace(/[，。！？、,.!?:：；;\s"'“”‘’]/g, "")
}
