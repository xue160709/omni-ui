import { validConfidence } from "./confidence"
import { pruneUnifiedFocus, reduceFocusEvent, type FocusTarget, type UnifiedFocus } from "./focus"
import type { InteractionEvent, InteractionSnapshot } from "./types"
import type { VoiceAlternative, VoiceInput, VoiceToken } from "./turn"
import type { SnapshotAnchor } from "./command"

export type FusionContext = {
  turnId: string
  resolutionRevision: number
  anchor: SnapshotAnchor
  contextEpoch: number
  now: number
  snapshot: InteractionSnapshot
  focus: UnifiedFocus
  utterance: {
    text: string
    modality?: "voice" | "text"
    startedAt?: number
    endedAt?: number
    finalAt: number
    confidence?: number
    nBest?: VoiceAlternative[]
    tokens?: VoiceToken[]
  }
  events: InteractionEvent[]
}

export type FusionTimingOptions = {
  beforeMs?: number
  afterMs?: number
}

export function temporalDecay(
  eventAt: number,
  referenceAt: number,
  halfLifeMs: number
): number {
  const delta = Math.abs(referenceAt - eventAt)
  if (halfLifeMs <= 0) return delta === 0 ? 1 : 0
  return Math.pow(0.5, delta / halfLifeMs)
}

export function latestPointerActivation(
  events: readonly InteractionEvent[],
  contextEpoch: number,
  targetId?: string
): InteractionEvent | undefined {
  let latest: InteractionEvent | undefined
  for (const event of events) {
    if (event.type !== "gui.pointer.activated" || !event.target ||
        (targetId !== undefined && event.target !== targetId) ||
        (event.contextEpoch !== undefined && event.contextEpoch !== contextEpoch) ||
        !Number.isFinite(event.timestamp) || !validConfidence(event.confidence ?? 1)) continue
    if (!latest || event.timestamp > latest.timestamp ||
        (event.timestamp === latest.timestamp && (event.sequence ?? 0) > (latest.sequence ?? 0))) {
      latest = event
    }
  }
  return latest
}

export function focusAtUtterance(
  snapshot: InteractionSnapshot,
  referenceAt: number,
  afterMs: number,
  maxRecentAgeMs: number,
  eventsInWindow: readonly InteractionEvent[] = []
): UnifiedFocus {
  const focus = pruneUnifiedFocus(snapshot.unifiedFocus, snapshot.visibleObjects, referenceAt)
  const eligible = (target: FocusTarget) =>
    validConfidence(target.confidence) > 0 && Number.isFinite(target.timestamp) &&
    target.timestamp <= referenceAt + afterMs
  const projected: UnifiedFocus = {
    ...focus,
    selectedObjectIds: focus.selectedAt !== undefined && focus.selectedAt > referenceAt + afterMs
      ? [] : focus.selectedObjectIds,
    inputFocus: focus.inputFocus && eligible(focus.inputFocus) ? focus.inputFocus : undefined,
    semanticFocus: focus.semanticFocus && eligible(focus.semanticFocus) ? focus.semanticFocus : undefined,
    recentTargets: focus.recentTargets.filter(target =>
      eligible(target) && referenceAt - target.timestamp <= maxRecentAgeMs
    ),
  }

  // A later click can arrive first. Reconstruct the earlier pointer for this utterance only.
  // The live focus, revision and selection must continue to describe the current screen.
  if (focus.semanticFocus && focus.semanticFocus.timestamp > referenceAt + afterMs) {
    const pointer = latestPointerActivation(eventsInWindow, snapshot.contextEpoch)
    if (pointer && pointer.timestamp >= (projected.recentTargets[0]?.timestamp ?? -Infinity)) {
      const previous = snapshot.unifiedFocus.recentTargets.find(target => target.eventId === pointer.id)
      const target = previous ?? reduceFocusEvent(projected, pointer, snapshot, { now: referenceAt }).semanticFocus
      if (target && eligible(target) && (target.expiresAt === undefined || target.expiresAt > referenceAt) &&
          snapshot.visibleObjects.some(object => object.id === target.objectId)) {
        projected.semanticFocus = target
      }
    }
  }
  return projected
}

export function buildFusionContext(input: {
  turnId: string
  resolutionRevision: number
  anchor: SnapshotAnchor
  snapshot: InteractionSnapshot
  input: VoiceInput | { kind: "text"; text: string; receivedAt: number }
  now?: number
  timing?: FusionTimingOptions & { maxRecentAgeMs?: number }
}): FusionContext {
  const finalAt = input.input.receivedAt
  const endedAt = "endedAt" in input.input ? input.input.endedAt : undefined
  const referenceAt = endedAt ?? finalAt
  const events = selectFusionEvents(input.snapshot.recentEvents, {
    startedAt: "startedAt" in input.input ? input.input.startedAt : undefined,
    finalAt: referenceAt,
    contextEpoch: input.snapshot.contextEpoch,
    ...input.timing,
  })
  const focus = focusAtUtterance(
    input.snapshot, referenceAt, input.timing?.afterMs ?? 300, input.timing?.maxRecentAgeMs ?? 60_000, events
  )

  return {
    turnId: input.turnId,
    resolutionRevision: input.resolutionRevision,
    anchor: input.anchor,
    contextEpoch: input.snapshot.contextEpoch,
    now: input.now ?? Date.now(),
    snapshot: input.snapshot,
    focus,
    utterance: {
      text: input.input.text,
      modality: input.input.kind === "text" ? "text" : "voice",
      startedAt: "startedAt" in input.input ? input.input.startedAt : undefined,
      endedAt,
      finalAt,
      confidence: "confidence" in input.input ? input.input.confidence : undefined,
      nBest: "nBest" in input.input ? input.input.nBest : undefined,
      tokens: "tokens" in input.input ? input.input.tokens : undefined,
    },
    events,
  }
}

export function selectFusionEvents(
  events: InteractionEvent[],
  options: {
    startedAt?: number
    finalAt: number
    contextEpoch?: number
    beforeMs?: number
    afterMs?: number
  }
): InteractionEvent[] {
  const windowStart = (options.startedAt ?? options.finalAt) - (options.beforeMs ?? 1500)
  const windowEnd = options.finalAt + (options.afterMs ?? 300)
  return events.filter((event) =>
    (options.contextEpoch === undefined || event.contextEpoch === undefined ||
      event.contextEpoch === options.contextEpoch) &&
    (event.type !== "gui.pointer.activated" || validConfidence(event.confidence ?? 1) > 0) &&
    event.timestamp >= windowStart && event.timestamp <= windowEnd
  )
}
