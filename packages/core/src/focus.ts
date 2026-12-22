import { validConfidence } from "./confidence"
import type {
  ContextObject,
  FocusInfo,
  InteractionEvent,
  InteractionObject,
  InteractionSnapshot,
} from "./types"

export type FocusTarget = {
  objectId: string
  /** Identifies the initiating event across semantic, recent and raw event views. */
  eventId?: string
  source: FocusInfo["source"]
  confidence: number
  timestamp: number
  expiresAt?: number
}

export type UnifiedFocus = {
  activeContext?: {
    type: "page" | "modal" | "container" | "task"
    id: string
  }
  inputWatermark?: { epoch?: number; timestamp: number; sequence?: number }
  inputFocus?: FocusTarget
  semanticFocus?: FocusTarget
  selectedObjectIds: string[]
  selectedAt?: number
  recentTargets: FocusTarget[]
  revision: number
}

export type FocusOptions = {
  eventId?: string
  source?: FocusTarget["source"]
  confidence?: number
  timestamp?: number
  ttlMs?: number
}

export type FocusReducerOptions = {
  semanticTtlMs?: number
  recentLimit?: number
  now?: number
}

export function createUnifiedFocus(input: Partial<UnifiedFocus> = {}): UnifiedFocus {
  return {
    activeContext: input.activeContext,
    inputWatermark: input.inputWatermark,
    inputFocus: input.inputFocus,
    semanticFocus: input.semanticFocus,
    selectedObjectIds: input.selectedObjectIds ?? [],
    selectedAt: input.selectedAt,
    recentTargets: input.recentTargets ?? [],
    revision: input.revision ?? 0,
  }
}

export function createFocusTarget(
  objectId: string,
  options: FocusOptions = {}
): FocusTarget {
  const timestamp = options.timestamp ?? Date.now()
  return {
    objectId,
    eventId: options.eventId,
    source: options.source ?? "programmatic",
    confidence: validConfidence(options.confidence ?? 1),
    timestamp,
    expiresAt: options.ttlMs !== undefined ? timestamp + options.ttlMs : undefined,
  }
}

export function setSemanticFocus(
  focus: UnifiedFocus,
  objectId: string,
  options: FocusOptions = {}
): UnifiedFocus {
  const target = createFocusTarget(objectId, {
    ...options,
    ttlMs: options.ttlMs ?? 15_000,
  })

  return withRevisionIfChanged(focus, {
    ...focus,
    semanticFocus: target,
    recentTargets: pushRecentTarget(focus.recentTargets, target),
  })
}

export function setInputFocus(
  focus: UnifiedFocus,
  objectId: string | undefined,
  options: FocusOptions = {}
): UnifiedFocus {
  const next = objectId
    ? {
        ...focus,
        inputFocus: createFocusTarget(objectId, {
          ...options,
          source: options.source ?? "gui",
        }),
      }
    : {
        ...focus,
        inputFocus: undefined,
      }

  return withRevisionIfChanged(focus, next)
}

export function setSelectedObjects(
  focus: UnifiedFocus,
  selectedObjectIds: string[],
  selectedAt?: number
): UnifiedFocus {
  return withRevisionIfChanged(focus, {
    ...focus,
    selectedObjectIds: Array.from(new Set(selectedObjectIds)),
    selectedAt,
  })
}

export function setActiveContext(
  focus: UnifiedFocus,
  context: UnifiedFocus["activeContext"]
): UnifiedFocus {
  return withRevisionIfChanged(focus, {
    ...focus,
    activeContext: context,
  })
}

export function deriveActiveContext(
  contextStack: ContextObject[]
): UnifiedFocus["activeContext"] {
  const modal = [...contextStack].reverse().find((context) => context.type === "modal")
  const active = modal ?? contextStack[contextStack.length - 1]
  return active ? { type: active.type, id: active.id } : undefined
}

export function reduceFocusEvent(
  focus: UnifiedFocus,
  event: InteractionEvent,
  snapshot: Pick<InteractionSnapshot, "visibleObjects" | "contextStack"> & { contextEpoch?: number },
  options: FocusReducerOptions = {}
): UnifiedFocus {
  if (!Number.isFinite(event.timestamp) || (event.contextEpoch !== undefined &&
      snapshot.contextEpoch !== undefined && event.contextEpoch !== snapshot.contextEpoch)) return focus
  const now = options.now ?? event.timestamp
  let next = pruneUnifiedFocus(focus, snapshot.visibleObjects, now)

  const evidence = {
    eventId: event.id,
    source: focusSourceFromEventModality(event.modality),
    timestamp: event.timestamp,
    confidence: validConfidence(event.confidence ?? 1),
  }

  if ((event.type === "gui.pointer.activated" || event.type === "action.committed") &&
      event.target && evidence.confidence > 0 &&
      (!next.semanticFocus || event.timestamp >= next.semanticFocus.timestamp)) {
    const targetId = event.type === "action.committed" ? event.target
      : resolveSemanticPointerTarget(snapshot.visibleObjects, event.target)?.id
    if (targetId && !snapshot.visibleObjects.some(object => object.id === targetId && object.type === "page")) {
      next = setSemanticFocus(next, targetId, { ...evidence, ttlMs: options.semanticTtlMs ?? 15_000 })
    }
  }

  if (event.type === "gui.focus.changed" || event.type === "gui.focus.cleared") {
    // A blur also advances the clock, even when no input is currently focused.
    const epoch = snapshot.contextEpoch ?? event.contextEpoch
    const last = next.inputWatermark
    if (last && last.epoch === epoch &&
        (event.timestamp < last.timestamp || (event.timestamp === last.timestamp &&
          last.sequence !== undefined && (event.sequence ?? -1) <= last.sequence))) return next
    if ((!last || last.epoch === epoch) && next.inputFocus && event.timestamp < next.inputFocus.timestamp) return next
    next = { ...next, inputWatermark: { epoch, timestamp: event.timestamp, sequence: event.sequence } }
    const target = event.type === "gui.focus.changed" && evidence.confidence > 0
      ? snapshot.visibleObjects.find(object => object.id === event.target) : undefined
    next = setInputFocus(next, target && isInputFocusObject(target) ? target.id : undefined, evidence)
  }

  if (event.type === "gui.selection.changed" && evidence.confidence > 0 &&
      (next.selectedAt === undefined || event.timestamp >= next.selectedAt)) {
    next = setSelectedObjects(next, event.target ? [event.target] : [], event.timestamp)
  }

  const activeContext = deriveActiveContext(snapshot.contextStack)
  if (!next.activeContext && activeContext?.type === "page") {
    return {
      ...next,
      activeContext,
    }
  }
  return setActiveContext(next, activeContext)
}

function isInputFocusObject(object: InteractionObject): boolean {
  return ["textbox", "searchbox", "combobox", "select", "slider", "radio", "checkbox"].includes(object.role)
}

function resolveSemanticPointerTarget(
  objects: InteractionObject[],
  targetId: string
): InteractionObject | undefined {
  const target = objects.find((object) => object.id === targetId)
  if (!target) return undefined
  if (target.type !== "raw") return target

  const parent = findSemanticParent(objects, target)
  if (parent) return parent

  return objects.find((object) =>
    object.type !== "raw" &&
    object.type !== "page" &&
    (object.primaryControl === target.id || object.children?.includes(target.id))
  )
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

export function pruneUnifiedFocus(
  focus: UnifiedFocus,
  visibleObjects: InteractionObject[],
  now = Date.now()
): UnifiedFocus {
  const visibleIds = new Set(visibleObjects.map((object) => object.id))
  const isAlive = (target?: FocusTarget) =>
    Boolean(target && visibleIds.has(target.objectId) && (target.expiresAt === undefined || target.expiresAt > now))

  const next = {
    ...focus,
    inputFocus: isAlive(focus.inputFocus) ? focus.inputFocus : undefined,
    semanticFocus: isAlive(focus.semanticFocus) ? focus.semanticFocus : undefined,
    selectedObjectIds: focus.selectedObjectIds.filter((id) => visibleIds.has(id)),
    recentTargets: focus.recentTargets.filter(isAlive).slice(0, 8),
  }

  return withRevisionIfChanged(focus, next)
}

function focusSourceFromEventModality(
  modality: InteractionEvent["modality"]
): FocusTarget["source"] {
  if (modality === "text") return "keyboard"
  if (modality === "touch") return "gui"
  if (modality === "remote") return "programmatic"
  return modality
}

export function projectLegacyFocus(focus: UnifiedFocus): FocusInfo | undefined {
  const target = focus.inputFocus ?? focus.semanticFocus
  if (!target) return undefined
  return {
    objectId: target.objectId,
    source: target.source === "programmatic" ? "programmatic" : target.source,
    confidence: target.confidence,
  }
}

function pushRecentTarget(recentTargets: FocusTarget[], target: FocusTarget): FocusTarget[] {
  const filtered = recentTargets.filter((item) => item.objectId !== target.objectId)
  return [target, ...filtered].slice(0, 8)
}

function withRevisionIfChanged(previous: UnifiedFocus, next: UnifiedFocus): UnifiedFocus {
  if (focusEquivalent(previous, next)) {
    // Refresh timing and confidence on a repeat activation without invalidating a bound decision.
    return previous.inputFocus === next.inputFocus && previous.semanticFocus === next.semanticFocus &&
      previous.selectedAt === next.selectedAt
      ? previous
      : next
  }
  return {
    ...next,
    revision: previous.revision + 1,
  }
}

function focusEquivalent(a: UnifiedFocus, b: UnifiedFocus): boolean {
  return (
    a.activeContext?.id === b.activeContext?.id &&
    a.activeContext?.type === b.activeContext?.type &&
    a.inputFocus?.objectId === b.inputFocus?.objectId &&
    a.inputFocus?.source === b.inputFocus?.source &&
    a.semanticFocus?.objectId === b.semanticFocus?.objectId &&
    a.semanticFocus?.source === b.semanticFocus?.source &&
    a.selectedObjectIds.join("\0") === b.selectedObjectIds.join("\0") &&
    a.recentTargets.map((target) => `${target.objectId}:${target.source}`).join("\0") ===
      b.recentTargets.map((target) => `${target.objectId}:${target.source}`).join("\0")
  )
}
