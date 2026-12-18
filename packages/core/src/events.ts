import type { InteractionEvent } from "./types"
import { redactJsonValue, redactText } from "./redaction"

export type InteractionEventType =
  | "gui.pointer.activated"
  | "gui.focus.changed"
  | "gui.focus.cleared"
  | "gui.selection.changed"
  | "gui.input.changed"
  | "gui.dialog.opened"
  | "gui.dialog.closed"
  | "gui.navigation.changed"
  | "voice.asr.partial"
  | "voice.asr.final"
  | "voice.intent.hypothesized"
  | "voice.clarification.requested"
  | "voice.confirmation.received"
  | "fusion.completed"
  | "turn.created"
  | "turn.superseded"
  | "turn.cancelled"
  | "action.validation.started"
  | "action.validated"
  | "action.rejected"
  | "action.confirmation.required"
  | "action.conflict_locked"
  | "action.execution.started"
  | "action.execution.completed"
  | "action.execution.failed"
  | "action.committed"
  | "action.unverified"
  | "action.pending"
  | "action.noop"
  | "action.verification.started"
  | "action.verification.passed"
  | "action.verification.failed"
  | "action.cancelled"
  | "action.failed"

export type InteractionEventBufferOptions = {
  capacity?: number
  ttlMs?: number
  snapshotLimit?: number
}

export type InteractionEventInput = Omit<
  InteractionEvent,
  "id" | "sequence" | "timestamp" | "snapshotId" | "baseStateVersion"
> &
  Partial<Pick<InteractionEvent, "id" | "timestamp" | "snapshotId" | "baseStateVersion">>

export interface InteractionEventBuffer {
  append(event: InteractionEventInput | InteractionEvent): InteractionEvent
  list(now?: number): InteractionEvent[]
  recent(limit?: number, now?: number): InteractionEvent[]
  clear(): void
  readonly sequence: number
}

export function createInteractionEventBuffer(
  options: InteractionEventBufferOptions = {}
): InteractionEventBuffer {
  return new RingInteractionEventBuffer(options)
}

export function sanitizeEventValue(value: unknown): unknown {
  if (typeof value === "string") {
    return {
      hasValue: value.length > 0,
      length: value.length,
    }
  }

  if (!value || typeof value !== "object") return value

  const input = value as Record<string, unknown>
  if ("value" in input || "text" in input) {
    const raw =
      typeof input.value === "string"
        ? input.value
        : typeof input.text === "string"
          ? input.text
          : ""
    return {
      hasValue: raw.length > 0,
      length: raw.length,
      inputType: typeof input.inputType === "string" ? input.inputType : undefined,
      required: typeof input.required === "boolean" ? input.required : undefined,
      invalid: typeof input.invalid === "boolean" ? input.invalid : undefined,
    }
  }

  // Custom adapters can attach nested metadata too. Do not retain a caller-owned
  // object or allow a nested input payload to bypass the same text minimization.
  return sanitizeNestedEventMetadata(redactJsonValue(value, "$"))
}

function sanitizeNestedEventMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeNestedEventMetadata)
  if (!value || typeof value !== "object") return value
  if ("text" in value || "value" in value) return sanitizeEventValue(value)
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeNestedEventMetadata(item)]))
}

class RingInteractionEventBuffer implements InteractionEventBuffer {
  private readonly capacity: number
  private readonly ttlMs: number
  private events: InteractionEvent[] = []
  private nextSequence = 0

  constructor(options: InteractionEventBufferOptions) {
    this.capacity = Math.max(1, options.capacity ?? 100)
    this.ttlMs = Math.max(0, options.ttlMs ?? 30_000)
  }

  get sequence(): number {
    return this.nextSequence
  }

  append(event: InteractionEventInput | InteractionEvent): InteractionEvent {
    const timestamp = event.timestamp ?? Date.now()
    const supplied = (event as InteractionEvent).sequence
    const sequence = typeof supplied === "number" && Number.isSafeInteger(supplied)
      ? supplied : this.nextSequence + 1

    const normalized: InteractionEvent = {
      id: event.id ?? `event_${sequence}`,
      sequence,
      modality: event.modality,
      type: event.type,
      turnId: event.turnId,
      commandId: event.commandId,
      contextEpoch: event.contextEpoch,
      text: redactText(event.text),
      target: event.target,
      targetHint: redactText(event.targetHint),
      action: event.action,
      modelGenerated: event.modelGenerated,
      resolverIds: event.resolverIds,
      snapshotId: event.snapshotId ?? "unknown",
      baseStateVersion: event.baseStateVersion ?? 0,
      timestamp,
      confidence: event.confidence,
      value: sanitizeEventValue(event.value),
    }

    this.nextSequence = Math.max(this.nextSequence, sequence)
    this.events.push(normalized)
    this.prune(timestamp)

    if (this.events.length > this.capacity) {
      this.events = this.events.slice(this.events.length - this.capacity)
    }
    return normalized
  }

  list(now = Date.now()): InteractionEvent[] {
    this.prune(now)
    return [...this.events].sort(compareEvents)
  }

  recent(limit = this.capacity, now = Date.now()): InteractionEvent[] {
    return limit > 0 ? this.list(now).slice(-limit).reverse() : []
  }

  clear(): void {
    this.events = []
  }

  private prune(now: number): void {
    if (this.ttlMs === 0) return
    const earliest = now - this.ttlMs
    this.events = this.events.filter((event) => event.timestamp >= earliest)
  }
}

function compareEvents(a: InteractionEvent, b: InteractionEvent): number {
  if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp
  return (a.sequence ?? 0) - (b.sequence ?? 0)
}
