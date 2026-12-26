import { measureContext, type ContextBudget } from "./selection"
import { needsConfirmation } from "./confirmation"
import { attachDomainActions } from "./action-registry"
import { createUnifiedFocus, deriveActiveContext, projectLegacyFocus, type UnifiedFocus } from "./focus"
import {
  createManifestObjects,
  type AppInteractionManifest,
  type LlmInteractionManifest,
} from "./manifest"
import { normalizePrimitiveActions } from "./primitive"
import { projectSnapshotForModel } from "./privacy"
import type {
  ContextObject,
  EntityRef,
  ExecuteScope,
  FocusInfo,
  InteractionEvent,
  InteractionObject,
  InteractionSnapshot,
  InteractionObjectType,
  InteractionState,
  PageObject,
  PrimitiveActionId,
  RiskLevel,
  RegisteredActionSpec,
} from "./types"

// 中文：snapshot id 只需要在当前 runtime 生命周期内递增，便于调试和模型上下文引用。
// English: Snapshot ids only need to increment within the current runtime lifetime for debugging and model context references.
let snapshotCounter = 0

export type CreateSnapshotInput = {
  stateVersion: number
  contextEpoch?: number
  manifest?: AppInteractionManifest
  page?: PageObject
  contextStack?: ContextObject[]
  visibleObjects: InteractionObject[]
  focus?: FocusInfo
  unifiedFocus?: UnifiedFocus
  focusRevision?: number
  eventSequence?: number
  contextHash?: string
  recentEvents?: InteractionEvent[]
  actionSpecs?: Record<string, RegisteredActionSpec>
  session?: InteractionSnapshot["session"]
}

export type LlmSnapshotContextOptions = {
  budget?: ContextBudget
  actionTerms?: Readonly<Record<string, readonly string[]>>
  /** Original count for a prefiltered provider input. It cannot lower the observed count. */
  sourceObjectCount?: number
  utterance?: string
  maxObjects?: number
  includeRecentEvents?: boolean
  allowedActionIds?: string[]
  enforceModelCallable?: boolean
  includePrimitiveActions?: boolean
}

export type LlmSnapshotContextObject = {
  id: string
  type: InteractionObjectType
  role: string
  label?: string
  aliases?: string[]
  title?: string
  route?: string
  parent?: string
  children?: string[]
  primaryControl?: string
  entity?: EntityRef
  state?: InteractionState
  actions?: string[]
  primitiveActions?: PrimitiveActionId[]
  options?: InteractionObject["options"]
}

export type LlmSnapshotContextAction = {
  id: string
  namespace?: string
  attachTo?: RegisteredActionSpec["attachTo"]
  executeScope: ExecuteScope
  risk?: RiskLevel
  requiresConfirmation?: boolean
}

export type LlmSnapshotContext = {
  snapshotId: string
  stateVersion: number
  contextEpoch: number
  session?: InteractionSnapshot["session"]
  contextStack: ContextObject[]
  page?: LlmSnapshotContextObject
  focus?: FocusInfo
  recentEvents?: InteractionEvent[]
  visibleObjects: LlmSnapshotContextObject[]
  objectCount: number
  omittedObjectCount: number
  actions: LlmSnapshotContextAction[]
  manifest?: LlmInteractionManifest
}

// 中文：创建完整交互快照：合并页面、manifest 对象、运行时对象，并附加当前可用业务 action。
// English: Creates the full interaction snapshot by merging page, manifest objects, runtime objects, and available domain actions.
export function createInteractionSnapshot(input: CreateSnapshotInput): InteractionSnapshot {
  const snapshotId = `snapshot_${++snapshotCounter}`
  const actionSpecs = input.actionSpecs ?? {}
  const contextStack =
    input.contextStack ??
    (input.page
      ? [
          {
            type: "page" as const,
            id: input.page.id,
            title: input.page.title,
          },
        ]
      : [])
  const unifiedFocus =
    input.unifiedFocus ??
    createUnifiedFocus({
      activeContext: deriveActiveContext(contextStack),
      inputFocus: input.focus
        ? {
            objectId: input.focus.objectId,
            source:
              input.focus.source === "voice" || input.focus.source === "gui"
                ? input.focus.source
                : "programmatic",
            confidence: input.focus.confidence ?? 1,
            timestamp: Date.now(),
          }
        : undefined,
      revision: input.focusRevision ?? 0,
    })
  const recentEvents = input.recentEvents ?? []
  const focusRevision = input.focusRevision ?? unifiedFocus.revision
  const eventSequence =
    input.eventSequence ??
    recentEvents.reduce((max, event) => Math.max(max, event.sequence ?? 0), 0)
  const base = {
    snapshotId,
    stateVersion: input.stateVersion,
    contextEpoch: input.contextEpoch ?? 0,
    contextHash:
      input.contextHash ??
      createSnapshotContextHash({
        contextStack,
        pageId: input.page?.id,
        activeContextId: unifiedFocus.activeContext?.id,
      }),
    focusRevision,
    eventSequence,
    session: input.session,
    contextStack,
    page: input.page,
    manifest: input.manifest,
    focus: input.focus ?? projectLegacyFocus(unifiedFocus),
    unifiedFocus,
    recentEvents,
    actionSpecs,
  }

  const manifestObjects = createManifestObjects(input.manifest)
  const objects = dedupeObjects(
    input.page
      ? [
          input.page,
          ...manifestObjects.filter((object) => object.id !== input.page?.id),
          ...input.visibleObjects.filter((object) => object.id !== input.page?.id),
        ]
      : [...manifestObjects, ...input.visibleObjects]
  ).map(normalizeObjectPrimitiveActions)

  return {
    ...base,
    visibleObjects: attachDomainActions(objects, actionSpecs, {
      ...base,
    }),
  }
}

export function compactSnapshotForIntent(snapshot: InteractionSnapshot): InteractionSnapshot {
  // 中文：本地/LLM 意图解析只需要对象身份、标签、状态和动作，不需要完整页面元数据。
  // English: Intent resolution needs object identity, labels, state, and actions rather than full page metadata.
  return {
    ...snapshot,
    visibleObjects: snapshot.visibleObjects.map((object) => ({
      id: object.id,
      type: object.type,
      role: object.role,
      label: object.label,
      aliases: object.aliases,
      parent: object.parent,
      entity: object.entity,
      state: object.state,
      actions: object.actions,
      primitiveActions: object.actions?.length ? undefined : object.primitiveActions,
      options: object.options,
    })),
  }
}

export function createLlmSnapshotContext(
  snapshot: InteractionSnapshot,
  options: LlmSnapshotContextOptions = {}
): LlmSnapshotContext {
  // 中文：限制对象数量可以让 prompt 稳定可控，同时显式告诉模型还有多少对象被省略。
  // English: Limiting object count keeps prompts bounded while explicitly reporting how many objects were omitted.
  const maxObjects = options.maxObjects ?? 3
  const priorityActions = new Set<string>()
  const text = options.utterance?.toLowerCase() ?? ""
  let longest = 0
  for (const [id, terms] of Object.entries(options.actionTerms ?? {})) {
    if (!snapshot.actionSpecs[id]?.modelCallable) continue
    for (const label of terms) {
      const term = label.toLowerCase().trim()
      if (!term || term.length < longest || !text.includes(term)) continue
      if (term.length > longest) priorityActions.clear()
      longest = term.length
      priorityActions.add(id)
    }
  }
  const projected = projectSnapshotForModel(snapshot, {
    maxObjects,
    priorityActions,
    utterance: options.utterance,
    includeRecentEvents: options.includeRecentEvents,
    includePrimitiveActions: options.includePrimitiveActions,
    allowedActionIds: options.allowedActionIds,
    enforceModelCallable: options.enforceModelCallable ?? true,
  })
  const visibleObjects = projected.visibleObjects.map(summarizeObjectForLlm)
  const pageObject = projected.page
    ? projected.visibleObjects.find((object) => object.id === projected.page?.id) ?? projected.page
    : undefined

  const count = Number.isSafeInteger(options.sourceObjectCount)
    ? Math.max(snapshot.visibleObjects.length, options.sourceObjectCount!) : snapshot.visibleObjects.length
  const full: LlmSnapshotContext = {
    snapshotId: projected.snapshotId,
    stateVersion: projected.stateVersion,
    contextEpoch: projected.contextEpoch,
    session: projected.session,
    contextStack: projected.contextStack,
    page: pageObject ? summarizeObjectForLlm(pageObject) : undefined,
    focus: projected.focus,
    recentEvents: options.includeRecentEvents ? projected.recentEvents : undefined,
    visibleObjects,
    objectCount: count,
    omittedObjectCount: count - visibleObjects.length,
    actions: Object.values(projected.actionSpecs).map((spec) => ({
      id: spec.id,
      namespace: spec.namespace,
      attachTo: spec.attachTo,
      executeScope: spec.executeScope,
      risk: spec.risk,
      requiresConfirmation: needsConfirmation(spec),
    })),
    manifest: projected.manifest,
  }
  function* projections(): Generator<LlmSnapshotContext> {
    yield full
    const { recentEvents: _events, session: _session, ...base } = full
    const manifest = full.manifest && { ...full.manifest, objects: [] }
    const compact = (obj: LlmSnapshotContextObject) => ({
      id: obj.id, role: obj.role, type: obj.type, label: obj.label, actions: obj.actions,
    })
    const rows = visibleObjects.map(compact)
    yield { ...base, visibleObjects: rows, manifest }
    for (let n = rows.length; n > 0; n = n > 4 ? Math.floor(n / 2) : n - 1) {
      const visible = rows.slice(0, n)
      const attached = new Set(visible.flatMap(o => o.actions ?? []))
      const trimmed = {
        ...base, page: full.page && compact(full.page), visibleObjects: visible,
        manifest: undefined, actions: full.actions.filter(action => attached.has(action.id)),
        omittedObjectCount: full.objectCount - n,
      }
      const ids = new Set(visible.map(row => row.id))
      const routes = manifest?.routes.filter(route => ids.has(route.id))
        .map(({id, label, actionId}) => ({id, label, actionId}))
      if (routes?.length) yield { ...trimmed, manifest: { routes, actions: [], objects: [] } }
      yield trimmed
      // Keep a callable pair intact. Drop duplicate page metadata and structural
      // attachment rules before considering any read-only fallback.
      const reduced = {
        ...trimmed, contextStack: [], page: undefined,
        focus: full.focus && ids.has(full.focus.objectId) ? full.focus : undefined,
        actions: trimmed.actions.map(({id,executeScope,risk,requiresConfirmation}) =>
          ({id,executeScope,risk,requiresConfirmation})),
      }
      yield reduced
      const picks = reduced.actions.filter(a => priorityActions.has(a.id))
      if (picks.length && picks.length < reduced.actions.length) {
        yield { ...reduced, actions: picks, visibleObjects: visible.map(row => ({
          ...row, actions:row.actions?.filter(id => priorityActions.has(id)),
        })) }
      }
    }
    for (let n = rows.length; n > 0; n = Math.floor(n / 2)) {
      yield { ...base, contextStack:[], focus:undefined, manifest:undefined, page:undefined,
        actions:[], visibleObjects:rows.slice(0,n).map(({actions: _actions,...row}) => row),
        omittedObjectCount:full.objectCount - n }
    }
    yield {
      snapshotId: full.snapshotId, stateVersion: full.stateVersion, contextEpoch: full.contextEpoch,
      contextStack: [], objectCount: full.objectCount, omittedObjectCount: full.objectCount,
      actions: [], visibleObjects: [],
    }
  }
  for (const candidate of projections()) {
    const raw = JSON.stringify(candidate)
    if (!measureContext(raw, options.budget).fits) continue
    if (!/[<>]/.test(raw) || measureContext(escapeSnapshot(raw), options.budget).fits) return candidate
  }
  throw new RangeError("UI context exceeds budget")
}

/** Measure and emit the same representation inside the untrusted-data delimiter. */
export function escapeSnapshot(raw: string) {
  return raw.replace(/</g, "\\u003c").replace(/>/g, "\\u003e")
}

function dedupeObjects(objects: InteractionObject[]): InteractionObject[] {
  // 中文：Map 保留最后一次写入，让更靠后的来源覆盖同 id 对象。
  // English: Map keeps the last write, allowing later sources to override objects with the same id.
  const byId = new Map<string, InteractionObject>()
  objects.forEach((object) => byId.set(object.id, object))
  return Array.from(byId.values())
}

function normalizeObjectPrimitiveActions(object: InteractionObject): InteractionObject {
  const primitiveActions = normalizePrimitiveActions(object.primitiveActions)
  return primitiveActions === object.primitiveActions
    ? object
    : {
        ...object,
        primitiveActions,
      }
}

function summarizeObjectForLlm(object: InteractionObject): LlmSnapshotContextObject {
  // 中文：LLM 视图会隐藏已被业务 action 覆盖的 primitiveActions，减少模型误用底层 DOM 操作。
  // English: The LLM view hides primitiveActions when domain actions exist to reduce accidental low-level DOM dispatch.
  return {
    id: object.id,
    type: object.type,
    role: object.role,
    label: object.label,
    aliases: object.aliases,
    title: object.type === "page" ? (object as PageObject).title : undefined,
    route: object.type === "page" ? (object as PageObject).route : undefined,
    parent: object.parent,
    children: object.children,
    primaryControl: object.primaryControl,
    entity: object.entity,
    state: object.state,
    actions: object.actions,
    primitiveActions: object.actions?.length ? undefined : object.primitiveActions,
    options: object.options,
  }
}

function createSnapshotContextHash(value: unknown): string {
  const encoded = JSON.stringify(value)
  let hash = 2166136261
  for (let index = 0; index < encoded.length; index += 1) {
    hash ^= encoded.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}
