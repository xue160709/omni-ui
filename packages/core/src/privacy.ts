import {
  actionSpecToManifestAction,
  createLlmManifestContext,
  type LlmInteractionManifest,
} from "./manifest"
import { redactObjectState, redactJsonValue, redactText } from "./redaction"
import type {
  InteractionEvent,
  InteractionObject,
  InteractionSnapshot,
  PageObject,
  RegisteredActionSpec,
} from "./types"

export { isSensitiveFieldName, looksSensitive, redactInteractionState, redactText } from "./redaction"

export type ModelSnapshotProjectionOptions = {
  maxObjects?: number
  includeRecentEvents?: boolean
  includePrimitiveActions?: boolean
  allowedActionIds?: string[]
  enforceModelCallable?: boolean
}

type ModelSnapshot = Omit<InteractionSnapshot, "manifest"> & { manifest?: LlmInteractionManifest }

export function projectSnapshotForModel(
  snapshot: InteractionSnapshot,
  options: ModelSnapshotProjectionOptions = {}
): ModelSnapshot {
  const enforceModelCallable = options.enforceModelCallable ?? true
  const isActionAllowed = (id: string) => {
    const spec = snapshot.actionSpecs[id]
    if (spec?.modelCallable === false || (enforceModelCallable && spec?.modelCallable !== true)) return false
    if (options.allowedActionIds === undefined) return true
    return Boolean(spec) && options.allowedActionIds.some(item =>
      item === id || (item.endsWith("*") && id.startsWith(item.slice(0, -1)))
    )
  }
  // Keep only declarative fields. A completion callback must never receive execution hooks.
  const actionSpecs: Record<string, RegisteredActionSpec> = Object.fromEntries(
    Object.entries(snapshot.actionSpecs)
      .filter(([id, spec]) => spec.id === id && isActionAllowed(id))
      .map(([id, spec]) => [id, {
        ...actionSpecToManifestAction(spec),
        modelCallable: spec.modelCallable,
        voiceCallable: spec.voiceCallable,
      }])
  )
  const actionIds = new Set(Object.keys(actionSpecs))
  const sortedObjects = sortObjectsForModel(snapshot)
  const maxObjects = Math.max(0, options.maxObjects ?? sortedObjects.length)
  const visibleObjects = sortedObjects.slice(0, maxObjects).map(object =>
    redactInteractionObjectForModel(object, actionIds, options)
  )
  const visibleIds = new Set(visibleObjects.map(object => object.id))
  const manifest = snapshot.manifest && createLlmManifestContext({
    ...snapshot.manifest,
    objects: snapshot.manifest.objects?.filter(object => visibleIds.has(object.id)),
  }, isActionAllowed)

  return {
    snapshotId: snapshot.snapshotId,
    stateVersion: snapshot.stateVersion,
    contextHash: snapshot.contextHash,
    contextEpoch: snapshot.contextEpoch,
    focusRevision: snapshot.focusRevision,
    eventSequence: snapshot.eventSequence,
    focus: snapshot.focus,
    unifiedFocus: snapshot.unifiedFocus,
    actionSpecs,
    manifest,
    page: snapshot.page && {
      ...redactInteractionObjectForModel(snapshot.page, actionIds, options),
      type: "page",
      title: redactText(snapshot.page.title),
      route: redactText(snapshot.page.route),
    },
    contextStack: snapshot.contextStack.map(context => ({ ...context, title: redactText(context.title) })),
    session: snapshot.session && {
      id: redactText(snapshot.session.id),
      language: redactText(snapshot.session.language),
      device: redactText(snapshot.session.device),
    },
    recentEvents: options.includeRecentEvents
      ? snapshot.recentEvents.map(redactInteractionEvent)
      : [],
    visibleObjects,
  }
}

export function redactInteractionObjectForModel(
  object: InteractionObject,
  allowedActionIds: Set<string> = new Set(object.actions ?? []),
  options: { includePrimitiveActions?: boolean } = {}
): InteractionObject {
  const page = object.type === "page" ? object as PageObject : undefined
  return {
    id: object.id,
    type: object.type,
    role: object.role,
    source: object.source,
    parent: object.parent,
    children: object.children,
    primaryControl: object.primaryControl,
    entity: object.entity && { type: object.entity.type, id: object.entity.id },
    executeScope: object.executeScope,
    indexBy: object.indexBy,
    ...(page && { title: redactText(page.title), route: redactText(page.route) }),
    label: redactText(object.label),
    aliases: object.aliases?.map(alias => redactText(alias)),
    options: object.options?.map(option => ({ label: redactText(option.label), value: redactText(option.value) })),
    state: redactObjectState(object),
    actions: object.actions?.filter(actionId => allowedActionIds.has(actionId)),
    primitiveActions: options.includePrimitiveActions ? object.primitiveActions : undefined,
  }
}

export function redactInteractionEvent(event: InteractionEvent): InteractionEvent {
  return {
    ...event,
    text: redactText(event.text),
    targetHint: redactText(event.targetHint),
    value: redactJsonValue(event.value, "value"),
  }
}

function sortObjectsForModel(snapshot: InteractionSnapshot): InteractionObject[] {
  const selected = new Set(snapshot.unifiedFocus.selectedObjectIds)
  const recent = new Map(
    snapshot.unifiedFocus.recentTargets.map((target, index) => [target.objectId, index])
  )
  const semantic = snapshot.unifiedFocus.semanticFocus?.objectId
  const input = snapshot.unifiedFocus.inputFocus?.objectId
  const activeContext = snapshot.unifiedFocus.activeContext?.id

  return [...snapshot.visibleObjects].sort((a, b) => score(b) - score(a))

  function score(object: InteractionObject): number {
    let value = 0
    if (object.id === activeContext || object.parent === activeContext) value += 100
    if (selected.has(object.id)) value += 80
    if (object.id === semantic) value += 70
    if (object.id === input) value += 50
    if (recent.has(object.id)) value += 40 - (recent.get(object.id) ?? 0)
    if (object.type === "page") value += 10
    return value
  }
}
