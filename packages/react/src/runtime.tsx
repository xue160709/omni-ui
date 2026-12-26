import {
  buildActionPayload,
  buildBatchCommandEnvelope,
  buildCommandEnvelope,
  buildCommandFromTurnDecision,
  CommandConflictLock,
  createSnapshotAnchor,
  createConfiguredRuleResolver,
  createInteractionSnapshot,
  createInteractionEventBuffer,
  createInteractionTrace,
  createConfirmationGrant,
  createInteractionTurn,
  createInteractionTurnStore,
  adaptLegacyIntentResolver,
  dispatchCommand,
  dispatchBatchCommands,
  completeInteractionTrace,
  compactSnapshotForIntent,
  createUnifiedFocus,
  interactionObjectIdentity,
  setSelectedObjects,
  isReliableVoiceConfidence,
  hasConflictingVoiceIntent,
  defaultConfidenceMargin,
  pruneUnifiedFocus,
  projectLegacyFocus,
  reduceFocusEvent,
  setSemanticFocus as setCoreSemanticFocus,
  deriveActiveContext,
  transitionTurn,
  mergeInteractionManifests,
  normalizeConfiguredRules,
  ruleResolver,
  normalizePrimitiveActions,
  resolveInteractionTurn,
  safeParseRuntimeSchema,
  validateActionRequest,
  type CommandEnvelope,
  type DispatchPhaseEvent,
  type ActionContext,
  type ActionExecutionResult,
  type ActionDefinition,
  type ActionExecutor,
  type ActionPayload,
  type DispatchResult,
  type BatchDispatchResult,
  type InteractionTrace,
  type InteractionTurn,
  type InteractionEvent,
  type AppInteractionManifest,
  type DomainActionSpec,
  type EntityRef,
  type InteractionHint,
  type InteractionObject,
  type InteractionResolutionResult,
  type InteractionSnapshot,
  type InteractionSubmitOptions,
  type InteractionSubmitResult,
  type LocalInteractionRule,
  type MultimodalConfig,
  type PageObject,
  type RegisteredActionSpec,
  type ResolverMode,
  type IntentResolver,
  type IntentResolverV2,
  type InteractionEventInput,
  type ResolvedInteraction,
  type UnifiedFocus,
  type VoiceInput,
} from "@xue160709/omni-ui-core/advanced"
import * as React from "react"
import {
  createDomExtractionCache,
  extractDomNodes,
  getElementState,
  hintToAliases,
  isElementVisible,
  type DomExtractionCache,
} from "./dom"
import {
  executeDomPrimitiveAction,
  inferDomPrimitiveActions,
} from "./primitive-executor"
import {
  canAcceptConfirmedCommandAfterIrrelevantStateDrift,
  createMissingProvenanceValidation,
  dispatchLifecycleEventType,
  dispatchLifecycleEventValue,
  dispatchLifecycleTargetId,
  dispatchRuntimeError,
  isOmniError,
  isTerminalTurnStatus,
  normalizeSubmitTurnError,
  resolveDispatchProvenance,
  resolutionFromTurnDecision,
  stampResolutionProvenance,
  stripActionType,
  toInteractionSubmitResult,
  turnStatusForDispatchResult,
  validateTurnSubmission,
  validateStoredResolution,
  withForcedDomainConfirmation,
  type ResolutionProvenance,
} from "./runtime-dispatch"
import {
  turnFromClarification,
  legacyResolutionFromTurnBundle,
  resolveClarificationAnswer,
  turnFromResolutionBundle,
} from "./runtime-resolution"
import {
  buildGroupObjects,
  canAcceptRegistration,
  createRuntimeOwnerId,
  findObjectIdForDomTarget,
  isIgnoredRuntimeTarget,
  isModalGroupActive,
  isRegistrationOwner,
  readInputEventValue,
  resolveRegisteredNodeLabel,
  shouldObserveMutation,
  stableStringify,
} from "./runtime-snapshot"
import type {
  ActionRegistration,
  ConfirmTurnOptions,
  InteractionApi,
  RegisteredGroup,
  RegisteredNode,
  RegisteredPage,
  RegisteredVirtualObject,
  RuntimeContextValue,
  SubmitTurnDispatchOptions,
  SubmitTurnResult,
  TurnRuntimeHandle,
} from "./runtime-types"
import {
  createPartialVoiceListeningTurn,
  createPartialVoicePreviewTurn,
  getPartialVoiceTurnId,
  resolvePartialVoicePreview,
  voiceSessionKey,
} from "./runtime-voice"

export type { InteractionApi, SubmitTurnResult } from "./runtime-types"

const emptySnapshot: InteractionSnapshot = createInteractionSnapshot({
  stateVersion: 0,
  visibleObjects: [],
})

type RuntimeApiContextValue = Omit<RuntimeContextValue, "snapshot" | "lastResolution"> & {
  subscribeTurns: (listener: () => void) => () => void
}

const RuntimeApiContext = React.createContext<RuntimeApiContextValue | null>(null)
const SnapshotContext = React.createContext<InteractionSnapshot>(emptySnapshot)
const LastResolutionContext = React.createContext<ResolvedInteraction | undefined>(undefined)

type RuntimeBumpMode = "dirty" | "refresh" | "state"

const stateVersionMutationAttributes = new Set([
  "aria-label",
  "aria-labelledby",
  "aria-valuemin",
  "aria-valuemax",
  "role",
  "type",
  "placeholder",
  "autocomplete",
  "href",
  "for",
  "label",
  "data-mm-ignore",
  "data-mm-label",
  "data-mm-aliases",
  "data-mm-node-id",
  "data-mm-role",
  "data-mm-exposure",
  "data-mm-sensitive",
  "aria-checked",
  "aria-expanded",
  "aria-pressed",
  "aria-selected",
  "aria-disabled",
  "aria-hidden",
  "aria-valuenow",
  "aria-valuetext",
  "aria-readonly",
  "aria-required",
  "aria-invalid",
  "aria-current",
  "aria-activedescendant",
  "checked",
  "data-state",
  "disabled",
  "hidden",
  "inert",
  "open",
  "readonly",
  "required",
  "selected",
  "value",
])

// 中文：class/style 高频出现在动画和 CSS-in-JS 场景，单独限流以避免持续动画把渲染频率钉在 60fps。
// English: class/style churn frequently comes from animations and CSS-in-JS; throttled separately so continuous animation does not pin re-renders at 60fps.
const REFRESH_BUMP_THROTTLE_MS = 120

function mergeRuntimeBumpMode(
  current: RuntimeBumpMode,
  next: RuntimeBumpMode
): RuntimeBumpMode {
  if (current === "state" || next === "state") return "state"
  if (current === "refresh" || next === "refresh") return "refresh"
  return "dirty"
}

function isStateVersionMutation(mutation: MutationRecord): boolean {
  if (mutation.type === "childList" || mutation.type === "characterData") return true
  if (mutation.type !== "attributes") return false
  return mutation.attributeName
    ? stateVersionMutationAttributes.has(mutation.attributeName)
    : false
}

function createRuntimeIntentResolver(
  resolver: IntentResolver,
  options: { compactSnapshot?: boolean } = {}
): IntentResolverV2 {
  const adapted = adaptLegacyIntentResolver(resolver)
  if (!options.compactSnapshot) return adapted

  return {
    id: adapted.id,
    kind: adapted.kind,
    resolve: (context) =>
      adapted.resolve({
        ...context,
        snapshot: compactSnapshotForIntent(context.snapshot),
      }),
  }
}

export function isStaleVoice(input: VoiceInput, snapshot: InteractionSnapshot) {
  if (input.voiceRevision !== undefined) return input.voiceRevision !== snapshot.voiceRevision
  const at = input.startedAt ?? input.endedAt
  if (at === undefined) return input.kind === "final" && !!snapshot.voiceOriginRequired
  return !Number.isFinite(at) || (snapshot.voiceChangedAt !== undefined && at <= snapshot.voiceChangedAt)
}

export type MultimodalProviderProps = {
  operations?: import("@xue160709/omni-ui-core").OperationLedger
  children: React.ReactNode
  config?: MultimodalConfig
  language?: string
  device?: string
  manifest?: AppInteractionManifest
  localRules?: LocalInteractionRule[]
  resolvers?: IntentResolver[]
  resolverMode?: ResolverMode
  onResolution?: (resolution: ResolvedInteraction) => void
  onClarification?: (resolution: ResolvedInteraction) => void
  onTurnChange?: (turn: InteractionTurn) => void
  onInteractionEvent?: (event: InteractionEvent) => void
  /** Factual receipts for developer logs, independent of active page or turn. */
  onBatchReceipt?: (batch: BatchDispatchResult) => void
  onTrace?: (trace: InteractionTrace) => void
  onRegistryError?: (error: Error) => void
}

export function MultimodalProvider(props: MultimodalProviderProps) {
  const {
    children,
    config,
    device,
    language,
    localRules,
    manifest,
    onClarification,
    onInteractionEvent,
    onResolution,
    onRegistryError,
    onTrace,
    onTurnChange,
    resolverMode = "rule-first",
    resolvers,
  } = props
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  // 中文：objectId 到 DOM 的映射只存在本地，用于 primitive 执行和反馈动画，不进入 snapshot。
  // English: objectId-to-DOM mapping stays local for primitive execution and feedback animation; it is not serialized into snapshots.
  const elementByObjectId = React.useRef(new Map<string, HTMLElement>())
  const snapshotRef = React.useRef<InteractionSnapshot>(emptySnapshot)
  const eventBufferRef = React.useRef(createInteractionEventBuffer())
  const domExtractionCacheRef = React.useRef<DomExtractionCache | undefined>(undefined)
  const dirtyDomRootsRef = React.useRef(new Set<HTMLElement>())
  const flushDomMutationsRef = React.useRef<(() => void) | undefined>(undefined)
  const seenVoiceFinals = React.useRef(new Set<string>())
  const partialVoiceTurnIdsRef = React.useRef(new Map<string, string>())
  const operationRef = React.useRef(props.operations)
  operationRef.current = props.operations
  React.useEffect(() => {
    void props.operations?.recover()
    return props.operations?.watch()
  }, [props.operations])
  const conflictLockRef = React.useRef(new CommandConflictLock())
  const commandCounter = React.useRef(0)
  const turnCounter = React.useRef(0)
  const explicitInvalidationVersionsRef = React.useRef<number[]>([])
  const stateVersionRef = React.useRef(0)
  const eventSequenceRef = React.useRef(0)
  const snapshotDirtyRef = React.useRef(true)
  const turnStoreRef = React.useRef(createInteractionTurnStore())
  const turnListenersRef = React.useRef(new Set<() => void>())
  const turnHandlesRef = React.useRef(new Map<string, TurnRuntimeHandle>())
  const mountedRef = React.useRef(true)
  const feedbackTimersRef = React.useRef(new Set<number>())
  const [version, setVersion] = React.useState(0)
  const focusRef = React.useRef<UnifiedFocus>(emptySnapshot.unifiedFocus)
  const selectedByStateRef = React.useRef(new Set<string>())
  const voiceLedgerRef = React.useRef(props.operations)
  const voiceTargetsRef = React.useRef<string | undefined>(undefined)
  const contextKeyRef = React.useRef<string | undefined>(undefined)
  const [nodes, setNodes] = React.useState(() => new Map<string, RegisteredNode>())
  const [groups, setGroups] = React.useState(() => new Map<string, RegisteredGroup>())
  const [objects, setObjects] = React.useState(() => new Map<string, RegisteredVirtualObject>())
  const [manifests, setManifests] = React.useState(() => new Map<string, AppInteractionManifest>())
  const [page, setPage] = React.useState<RegisteredPage | undefined>()
  const [actions, setActions] = React.useState(() => new Map<string, ActionRegistration>())
  const [lastResolution, setLastResolution] = React.useState<ResolvedInteraction | undefined>()
  const lastResolutionRef = React.useRef<ResolvedInteraction | undefined>(undefined)

  const bumpVersion = React.useCallback((reason?: string) => {
    stateVersionRef.current += 1
    snapshotDirtyRef.current = true
    const nextStateVersion = stateVersionRef.current
    if (reason) {
      explicitInvalidationVersionsRef.current = [
        ...explicitInvalidationVersionsRef.current,
        nextStateVersion,
      ].slice(-20)
    }
    setVersion((current) => current + 1)
  }, [])
  const refreshSnapshot = React.useCallback(() => {
    snapshotDirtyRef.current = true
    setVersion((current) => {
      return current + 1
    })
  }, [])
  const invalidateSnapshot = React.useCallback(
    (reason = "manual invalidation") => bumpVersion(reason),
    [bumpVersion]
  )
  React.useEffect(() => {
    // 中文：StrictMode 开发模式会在初次挂载时执行 mount → cleanup → mount，
    // 若不在 setup 阶段复位，cleanup 写入的 false 会永久卡死后续所有异步分支。
    // English: StrictMode dev runs mount → cleanup → mount once on initial mount;
    // without resetting here, the false written by cleanup would permanently block every async path.
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      turnHandlesRef.current.forEach((handle) => {
        handle.previewAbort?.abort()
        handle.resolverAbort?.abort()
        handle.dispatchAbort?.abort()
      })
      turnHandlesRef.current.clear()
      partialVoiceTurnIdsRef.current.clear()
      feedbackTimersRef.current.forEach((timer) => window.clearTimeout(timer))
      feedbackTimersRef.current.clear()
      turnListenersRef.current.clear()
    }
  }, [])

  const subscribeTurns = React.useCallback((listener: () => void) => {
    turnListenersRef.current.add(listener)
    return () => {
      turnListenersRef.current.delete(listener)
    }
  }, [])

  const notifyTurns = React.useCallback(() => {
    turnListenersRef.current.forEach((listener) => listener())
  }, [])

  const pruneTurnRuntimeState = React.useCallback(() => {
    const retainedTurnIds = new Set(turnStoreRef.current.list().map((turn) => turn.id))
    turnHandlesRef.current.forEach((handle, turnId) => {
      if (retainedTurnIds.has(turnId)) return
      handle.previewAbort?.abort()
      handle.resolverAbort?.abort()
      handle.dispatchAbort?.abort()
      turnHandlesRef.current.delete(turnId)
    })
    partialVoiceTurnIdsRef.current.forEach((turnId, sessionKey) => {
      if (!retainedTurnIds.has(turnId)) partialVoiceTurnIdsRef.current.delete(sessionKey)
    })
  }, [])

  const publishTurn = React.useCallback(
    (turn: InteractionTurn, options: { active?: boolean } = {}) => {
      const store = turnStoreRef.current
      const previous = store.getActive()
      const stored = store.get(turn.id)
      if (stored && (isTerminalTurnStatus(stored.status) || stored.revision > turn.revision)) return
      if (options.active !== false && previous && previous.id !== turn.id && turn.status === "resolving" &&
          previous.status === "validating") turnHandlesRef.current.get(previous.id)?.dispatchAbort?.abort()
      // A final input replaces an unanswered prompt. Voice previews stay inactive.
      const replaced = options.active !== false && previous && previous.id !== turn.id &&
        (previous.status === "awaiting_confirmation" || previous.status === "needs_clarification" ||
          previous.status === "resolving") &&
        (turn.status === "resolving" || turn.status === "ready" || turn.status === "awaiting_confirmation")
        ? store.apply(previous.id, previous.revision, {
            type: "turn.superseded", status: "superseded", supersededBy: turn.id,
          })
        : undefined
      store.create(turn, options)
      if (options.active === false || isTerminalTurnStatus(turn.status)) {
        turnStoreRef.current.clearActive(turn.id)
      }
      pruneTurnRuntimeState()
      notifyTurns()
      if (replaced?.ok) onTurnChange?.(replaced.turn)
      onTurnChange?.(turn)
    },
    [notifyTurns, onTurnChange, pruneTurnRuntimeState]
  )
  const getActiveTurn = React.useCallback(
    () => turnStoreRef.current.getActive(),
    []
  )
  const getTurn = React.useCallback((turnId: string) => turnStoreRef.current.get(turnId), [])

  const recordEvent = React.useCallback(
    (event: InteractionEventInput) => {
      const snapshot = snapshotRef.current
      const recorded = eventBufferRef.current.append({
        ...event,
        contextEpoch: event.contextEpoch ?? snapshot.contextEpoch,
        snapshotId: event.snapshotId ?? snapshot.snapshotId,
        baseStateVersion: event.baseStateVersion ?? snapshot.stateVersion,
      })
      eventSequenceRef.current = eventBufferRef.current.sequence
      snapshotDirtyRef.current = true
      if (recorded.contextEpoch === snapshot.contextEpoch) {
        const next = reduceFocusEvent(focusRef.current, recorded, snapshot, { now: Date.now() })
        if (next !== focusRef.current) {
          focusRef.current = next
          refreshSnapshot()
        }
      }
      onInteractionEvent?.(recorded)
    },
    [onInteractionEvent, refreshSnapshot]
  )

  const setSemanticFocus = React.useCallback(
    (objectId: string, options: { ttlMs?: number; confidence?: number } = {}) => {
      focusRef.current = setCoreSemanticFocus(focusRef.current, objectId, {
        source: "programmatic",
        ttlMs: options.ttlMs,
        confidence: options.confidence,
      })
      bumpVersion()
    },
    [bumpVersion]
  )

  const recordDispatchLifecycle = React.useCallback(
    (command: CommandEnvelope, phaseOrResult: DispatchPhaseEvent | DispatchResult) => {
      const type = dispatchLifecycleEventType(phaseOrResult)
      if (!type) return
      recordEvent({
        modality: command.source.modality,
        type,
        target: dispatchLifecycleTargetId(command, phaseOrResult),
        action: command.kind === "domain" ? command.actionId : command.primitiveAction,
        turnId: command.turnId,
        commandId: command.commandId,
        contextEpoch: command.anchor.contextEpoch,
        modelGenerated: command.source.modelGenerated,
        resolverIds: command.source.resolverIds,
        value: dispatchLifecycleEventValue(phaseOrResult),
      })
    },
    [recordEvent]
  )

  React.useEffect(() => {
    bumpVersion()
  }, [bumpVersion])

  React.useEffect(() => {
    const root = rootRef.current
    if (!root) return

    let queuedRuntimeBump = false
    let disposed = false
    let queuedRuntimeBumpMode: RuntimeBumpMode = "dirty"
    let lastRefreshBumpAt = 0
    let refreshThrottleTimer: number | undefined
    const now = () => root.ownerDocument.defaultView?.performance?.now() ?? Date.now()
    const applyResolvedBumpMode = (mode: RuntimeBumpMode) => {
      // 中文："refresh" 常年由 class/style 动画触发，超过节流窗口时先只标脏，尾随定时器再补一次真正的重建。
      // English: "refresh" is mostly driven by class/style animation churn; once inside the throttle window, mark dirty first and let a trailing timer perform the actual rebuild.
      if (mode !== "refresh") {
        if (mode === "state") refreshSnapshot()
        return
      }
      const elapsed = now() - lastRefreshBumpAt
      if (elapsed >= REFRESH_BUMP_THROTTLE_MS) {
        lastRefreshBumpAt = now()
        refreshSnapshot()
        return
      }
      snapshotDirtyRef.current = true
      const view = root.ownerDocument.defaultView
      if (refreshThrottleTimer === undefined && view) {
        refreshThrottleTimer = view.setTimeout(() => {
          refreshThrottleTimer = undefined
          lastRefreshBumpAt = now()
          refreshSnapshot()
        }, REFRESH_BUMP_THROTTLE_MS - elapsed)
      }
    }
    const scheduleRuntimeBump = (mode: RuntimeBumpMode = "state") => {
      // Invalidate immediately. A command can be submitted in this same event loop turn.
      snapshotDirtyRef.current = true
      // Coalesce notifications, but do not reuse a version already observed between mutations.
      if (mode !== "refresh" && (!queuedRuntimeBump || queuedRuntimeBumpMode === "refresh" ||
          snapshotRef.current.stateVersion === stateVersionRef.current)) {
        stateVersionRef.current += 1
      }
      queuedRuntimeBumpMode = mergeRuntimeBumpMode(queuedRuntimeBumpMode, mode)
      if (queuedRuntimeBump) return
      queuedRuntimeBump = true
      queueMicrotask(() => {
        if (disposed) return
        queuedRuntimeBump = false
        const nextMode = queuedRuntimeBumpMode
        queuedRuntimeBumpMode = "dirty"
        applyResolvedBumpMode(nextMode)
      })
    }

    // 中文：结构/语义 DOM 变化立即通知 React 并使 stateVersion 失效；class/style 等展示性变化走限流 "refresh"
    // （重建快照但不使 pending 命令的 anchor 失效）；表单输入只标记快照 dirty，执行前由 getSnapshot 惰性补建。
    // English: Structural/semantic DOM changes notify React immediately and invalidate stateVersion; cosmetic
    // changes like class/style use throttled "refresh" (rebuilds the snapshot without invalidating pending
    // command anchors); form input only marks snapshots dirty for lazy rebuild before execution.
    const observeMutations = (mutations: MutationRecord[]) => {
      const relevantMutations = mutations.filter(shouldObserveMutation)
      if (relevantMutations.length === 0) return
      relevantMutations.forEach((mutation) => {
        if (mutation.target instanceof HTMLElement) {
          dirtyDomRootsRef.current.add(mutation.target)
        }
        mutation.addedNodes.forEach((node) => {
          if (node instanceof HTMLElement) dirtyDomRootsRef.current.add(node)
        })
        mutation.removedNodes.forEach((node) => {
          if (node instanceof HTMLElement) dirtyDomRootsRef.current.add(node)
        })
      })
      scheduleRuntimeBump(relevantMutations.some(isStateVersionMutation) ? "state" : "refresh")
    }
    const observer = new MutationObserver(observeMutations)
    flushDomMutationsRef.current = () => observeMutations(observer.takeRecords())
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...stateVersionMutationAttributes, "style", "tabindex", "class"],
    })

    const handleRuntimeEvent = (event: Event) => {
      if (isIgnoredRuntimeTarget(event.target)) return
      const targetId = findObjectIdForDomTarget(event.target, elementByObjectId.current)
      const focusOutTargetId =
        event.type === "focusout"
          ? findObjectIdForDomTarget(
              (event as FocusEvent).relatedTarget,
              elementByObjectId.current
            )
          : undefined
      recordEvent({
        modality: "gui",
        type: event.type === "focusin"
          ? "gui.focus.changed"
          : event.type === "focusout"
            ? focusOutTargetId
              ? "gui.focus.changed"
              : "gui.focus.cleared"
          : event.type === "input" || event.type === "change"
            ? "gui.input.changed"
            : "gui.navigation.changed",
        target: event.type === "focusout" ? focusOutTargetId ?? targetId : targetId,
        value: event.type === "input" || event.type === "change"
          ? readInputEventValue(event.target)
          : undefined,
      })
      if (event.type === "input" || event.type === "change") {
        scheduleRuntimeBump("dirty")
      }
    }

    const handlePointerEvent = (event: Event) => {
      if (isIgnoredRuntimeTarget(event.target)) return
      const targetId = findObjectIdForDomTarget(event.target, elementByObjectId.current)
      if (targetId) {
        recordEvent({
          modality: "gui",
          type: "gui.pointer.activated",
          target: targetId,
        })
      }
    }

    root.addEventListener("click", handlePointerEvent)
    root.addEventListener("focusin", handleRuntimeEvent)
    root.addEventListener("focusout", handleRuntimeEvent)
    root.addEventListener("input", handleRuntimeEvent)
    root.addEventListener("change", handleRuntimeEvent)

    return () => {
      disposed = true
      flushDomMutationsRef.current = undefined
      observer.disconnect()
      root.removeEventListener("click", handlePointerEvent)
      root.removeEventListener("focusin", handleRuntimeEvent)
      root.removeEventListener("focusout", handleRuntimeEvent)
      root.removeEventListener("input", handleRuntimeEvent)
      root.removeEventListener("change", handleRuntimeEvent)
      if (refreshThrottleTimer !== undefined) {
        root.ownerDocument.defaultView?.clearTimeout(refreshThrottleTimer)
      }
    }
  }, [recordEvent, refreshSnapshot])

  const actionSpecs = React.useMemo(() => {
    // 中文：namespace 只用于组织和 manifest 元数据，真正执行时仍以 action id 查找 spec。
    // English: namespace is organizational metadata; dispatch still looks up specs by action id.
    const specs: Record<string, RegisteredActionSpec> = {}
    const owners = new Map<string, string | undefined>()
    actions.forEach((registration) => {
      Object.entries(registration.actions).forEach(([id, spec]) => {
        if (specs[id] && owners.get(id) !== registration.ownerId) {
          onRegistryError?.(
            new Error(
              `Duplicate multimodal action registration for ${id}: namespace ${registration.namespace} attempted to replace an existing action.`
            )
          )
          return
        }
        specs[id] = {
          ...spec,
          id,
          namespace: registration.namespace,
          execute: spec.execute ?? registration.execute,
        }
        owners.set(id, registration.ownerId)
      })
    })
    return specs
  }, [actions, onRegistryError])

  const effectiveManifest = React.useMemo(
    () =>
      mergeInteractionManifests(
        config?.manifest,
        manifest,
        ...Array.from(manifests.values())
      ),
    [config?.manifest, manifest, manifests]
  )

  const configuredRuleSignature = stableStringify({
    configRules: config?.rules,
    localRules,
  })
  const localResolvers = React.useMemo(() => {
    const rules = [
      ...normalizeConfiguredRules(config?.rules),
      ...(localRules ?? []),
    ]
    const configuredResolver = rules.length
      ? createConfiguredRuleResolver({ rules })
      : undefined
    return configuredResolver ? [configuredResolver] : undefined
  }, [configuredRuleSignature, config?.rules, localRules])
  const ruleRuntimeResolvers = React.useMemo<IntentResolverV2[]>(
    () => [
      ...(localResolvers ?? []).map((resolver) => createRuntimeIntentResolver(resolver)),
      createRuntimeIntentResolver(ruleResolver),
    ],
    [localResolvers]
  )
  const runtimeResolvers = React.useMemo<IntentResolverV2[]>(
    () => [
      ...ruleRuntimeResolvers,
      ...(resolvers ?? []).map((resolver) =>
        createRuntimeIntentResolver(resolver, { compactSnapshot: true })
      ),
    ],
    [resolvers, ruleRuntimeResolvers]
  )

  const buildSnapshot = React.useCallback(() => {
    const elementMap = new Map<string, HTMLElement>()
    const root = rootRef.current
    const rawObjects: InteractionObject[] = []

    // 中文：显式注册节点优先保留开发者提供的 id、role、label 和动作语义。
    // English: Explicitly registered nodes preserve developer-provided id, role, label, and action semantics.
    nodes.forEach((node) => {
      if (!isElementVisible(node.element)) return
      elementMap.set(node.id, node.element)
      rawObjects.push({
        id: node.id,
        type: "raw",
        role: node.role,
        label: resolveRegisteredNodeLabel(node),
        aliases: hintToAliases(node.hint),
        source: "registered",
        state: {
          ...getElementState(node.element),
          ...(node.state ?? {}),
        },
        primitiveActions: normalizePrimitiveActions(
          node.actions ?? inferDomPrimitiveActions(node.role, node.element)
        ),
      })
    })

    if (root) {
      // 中文：未显式注册的可交互 DOM 会自动进入 snapshot，降低接入成本。
      // English: Unregistered interactive DOM is auto-discovered into the snapshot to reduce integration cost.
      let cache = domExtractionCacheRef.current
      if (!cache || cache.root !== root) {
        cache = createDomExtractionCache(root)
        domExtractionCacheRef.current = cache
      }
      extractDomNodes(root, {
        cache,
        dirtyRoots: dirtyDomRootsRef.current,
      }).forEach(({ object, element }) => {
        elementMap.set(object.id, element)
        rawObjects.push(object)
      })
      dirtyDomRootsRef.current.clear()
    }

    const virtualObjects = Array.from(objects.values()).map((object) => ({
      ...object,
      source: object.source ?? "registered_object",
    }))
    const groupObjects = buildGroupObjects(groups, rawObjects, elementMap)
    groupObjects.forEach((object) => {
      const group = groups.get(object.id)
      if (group) elementMap.set(object.id, group.element)
    })

    const pageObject: PageObject | undefined = page
      ? {
          id: page.id,
          type: "page",
          role: "page",
          label: page.title,
          title: page.title,
          route: page.route,
          state: page.state,
          source: "registered",
        }
      : undefined

    const activeElement = root?.ownerDocument.activeElement as HTMLElement | null
    const focusedNode =
      activeElement &&
      [...elementMap.entries()].find(([, element]) => element === activeElement || element.contains(activeElement))

    const modalContexts = groupObjects
      .filter(
        (object) =>
          (object.role === "dialog" || object.role === "alertdialog") &&
          isModalGroupActive(object, groups)
      )
      .map((object) => ({
        type: "modal" as const,
        id: object.id,
        title: object.label,
        scopePolicy: "modal_first" as const,
        blocksGlobalActions: true,
      }))

    const pageContext = pageObject
      ? [
          {
            type: "page" as const,
            id: pageObject.id,
            title: pageObject.title,
          },
        ]
      : []

    // 中文：当前 snapshot 是所有注册源和 DOM 源的汇总，也是 resolver 与 dispatch 共用的事实来源。
    // English: The current snapshot is the shared source of truth for both resolution and dispatch.
    const contextStack = [...pageContext, ...modalContexts]
    const contextKey = JSON.stringify([page?.id, page?.route, modalContexts.map(context => context.id)])
    // Virtualized lists may reuse a DOM row and object ID for a different business entity.
    const previousIdentities = new Map(snapshotRef.current.visibleObjects
      .filter(object => object.entity).map(object => [object.id, interactionObjectIdentity(object)]))
    const recycled = [...virtualObjects, ...groupObjects].some(object =>
      previousIdentities.has(object.id) && previousIdentities.get(object.id) !== interactionObjectIdentity(object)
    )
    const changed = recycled || (contextKeyRef.current !== undefined && contextKeyRef.current !== contextKey)
    const contextEpoch = snapshotRef.current.contextEpoch + (changed ? 1 : 0)
    contextKeyRef.current = contextKey
    const visibleObjects = [...virtualObjects, ...groupObjects, ...rawObjects]
    const focus = changed ? createUnifiedFocus({ revision: focusRef.current.revision + 1 }) : focusRef.current
    const selectedByState = new Set(visibleObjects.filter(object => object.state?.selected === true).map(object => object.id))
    const selectedIds = new Set([
      ...focus.selectedObjectIds.filter(id => !selectedByStateRef.current.has(id)),
      ...selectedByState,
    ])
    // A snapshot refresh at ASR receipt is not a new selection.
    const selectionChanged = selectedIds.size !== focus.selectedObjectIds.length ||
      focus.selectedObjectIds.some(id => !selectedIds.has(id))
    const snapshotFocus: UnifiedFocus = {
      ...(selectionChanged ? setSelectedObjects(focus, [...selectedIds], Date.now()) : focus),
      activeContext: deriveActiveContext(contextStack),
    }
    selectedByStateRef.current = selectedByState
    const builtSnapshot = createInteractionSnapshot({
      stateVersion: stateVersionRef.current,
      contextEpoch,
      manifest: effectiveManifest,
      page: pageObject,
      contextStack,
      visibleObjects,
      unifiedFocus: snapshotFocus,
      focusRevision: snapshotFocus.revision,
      eventSequence: eventSequenceRef.current,
      recentEvents: eventBufferRef.current.list().filter(event => event.contextEpoch === contextEpoch),
      focus: focusedNode
        ? {
            objectId: focusedNode[0],
            source: "gui",
            confidence: 1,
          }
        : undefined,
      actionSpecs,
      session: {
        language: language ?? "zh-CN",
        device: device ?? "desktop",
      },
    })

    const liveFocus = pruneUnifiedFocus(snapshotFocus, builtSnapshot.visibleObjects)
    focusRef.current = liveFocus
    if (liveFocus !== snapshotFocus) {
      builtSnapshot.unifiedFocus = liveFocus
      builtSnapshot.focusRevision = liveFocus.revision
      if (!focusedNode) builtSnapshot.focus = projectLegacyFocus(liveFocus)
    }
    const voiceTargets = JSON.stringify([contextEpoch, liveFocus.selectedObjectIds, liveFocus.inputFocus?.objectId,
      builtSnapshot.visibleObjects.map(object => [object.id, interactionObjectIdentity(object), object.state?.index])])
    const previous = snapshotRef.current
    const switchedLedger = voiceLedgerRef.current !== operationRef.current
    voiceLedgerRef.current = operationRef.current
    const moved = changed || switchedLedger || (voiceTargetsRef.current !== undefined &&
      previous.visibleObjects.length > 0 && voiceTargets !== voiceTargetsRef.current)
    builtSnapshot.voiceRevision = (previous.voiceRevision ?? 0) + Number(moved)
    builtSnapshot.voiceChangedAt = moved ? Date.now() : previous.voiceChangedAt
    builtSnapshot.voiceOriginRequired = previous.voiceOriginRequired || switchedLedger || recycled ||
      (changed && !!previous.page)
    voiceTargetsRef.current = voiceTargets
    elementByObjectId.current = elementMap
    snapshotRef.current = builtSnapshot
    snapshotDirtyRef.current = false
    return builtSnapshot
  }, [actionSpecs, device, effectiveManifest, groups, language, nodes, objects, page, props.operations])

  const buildSnapshotRef = React.useRef(buildSnapshot)
  buildSnapshotRef.current = buildSnapshot
  const snapshot = React.useMemo(() => buildSnapshot(), [buildSnapshot, version])

  const applyFeedback = React.useCallback((targetId: string, phase: string) => {
    if (!mountedRef.current) return
    // 中文：反馈通过 data-mm-feedback 暂态属性驱动 CSS，不要求宿主应用维护额外状态。
    // English: Feedback uses a transient data-mm-feedback attribute so host apps do not need extra state.
    const element = elementByObjectId.current.get(targetId)
    if (!element) return

    const view = element.ownerDocument.defaultView
    if (!view) return

    element.dataset.mmFeedback = phase
    const timer = view.setTimeout(() => {
      feedbackTimersRef.current.delete(timer)
      if (!mountedRef.current) return
      if (element.dataset.mmFeedback === phase) {
        delete element.dataset.mmFeedback
      }
    }, phase === "voice-target" ? 380 : 520)
    feedbackTimersRef.current.add(timer)
  }, [])

  const getSnapshot = React.useCallback(() => {
    flushDomMutationsRef.current?.()
    const { semanticFocus, inputFocus, recentTargets } = focusRef.current
    const now = Date.now()
    if (!snapshotDirtyRef.current && ![semanticFocus, inputFocus, ...recentTargets]
      .some(target => target?.expiresAt !== undefined && target.expiresAt <= now)) return snapshotRef.current
    return buildSnapshotRef.current()
  }, [])

  const getOrCreateTurnHandle = React.useCallback((turnId: string) => {
    const existing = turnHandlesRef.current.get(turnId)
    if (existing) return existing

    const handle: TurnRuntimeHandle = {
      resolverGeneration: 0,
      previewGeneration: 0,
      dispatchGeneration: 0,
    }
    turnHandlesRef.current.set(turnId, handle)
    return handle
  }, [])

  const startTurnResolver = React.useCallback(
    (turnId: string, options: { abortOtherResolvers?: boolean } = {}) => {
      if (options.abortOtherResolvers) {
        turnHandlesRef.current.forEach((handle, handleTurnId) => {
          if (handleTurnId !== turnId) {
            handle.resolverAbort?.abort()
          }
        })
      }

      const handle = getOrCreateTurnHandle(turnId)
      handle.resolverAbort?.abort()
      const abortController = new AbortController()
      handle.resolverAbort = abortController
      handle.resolverGeneration += 1
      return {
        abortController,
        generation: handle.resolverGeneration,
      }
    },
    [getOrCreateTurnHandle]
  )

  const startTurnPreview = React.useCallback(
    (turnId: string) => {
      const handle = getOrCreateTurnHandle(turnId)
      handle.previewAbort?.abort()
      const abortController = new AbortController()
      handle.previewAbort = abortController
      handle.previewGeneration += 1
      return {
        abortController,
        generation: handle.previewGeneration,
      }
    },
    [getOrCreateTurnHandle]
  )

  const startTurnDispatch = React.useCallback(
    (turnId: string) => {
      const handle = getOrCreateTurnHandle(turnId)
      handle.dispatchAbort?.abort()
      const abortController = new AbortController()
      handle.dispatchAbort = abortController
      handle.dispatchGeneration += 1
      return {
        abortController,
        generation: handle.dispatchGeneration,
      }
    },
    [getOrCreateTurnHandle]
  )

  const canApplyTurnAsyncResult = React.useCallback(
    (input: {
      turnId: string
      kind: "resolver" | "preview" | "dispatch"
      generation: number
      expectedRevision?: number
      allowAbortedSignal?: boolean
      signal?: AbortSignal
    }) => {
      if (!mountedRef.current) return false
      const turn = turnStoreRef.current.get(input.turnId)
      if (!turn || isTerminalTurnStatus(turn.status)) return false
      if (
        typeof input.expectedRevision === "number" &&
        turn.revision !== input.expectedRevision
      ) {
        return false
      }
      const handle = turnHandlesRef.current.get(input.turnId)
      const currentGeneration =
        input.kind === "resolver"
          ? handle?.resolverGeneration
          : input.kind === "preview"
            ? handle?.previewGeneration
            : handle?.dispatchGeneration

      if (currentGeneration !== input.generation) return false
      if (!input.allowAbortedSignal && input.signal?.aborted) return false
      return true
    },
    []
  )

  const abortTurnRuntimeHandle = React.useCallback((turnId: string) => {
    const handle = turnHandlesRef.current.get(turnId)
    handle?.previewAbort?.abort()
    handle?.resolverAbort?.abort()
    handle?.dispatchAbort?.abort()
  }, [])

  const resolveRuntimeTurn = React.useCallback(
    async (input: {
      turn: InteractionTurn
      snapshot: InteractionSnapshot
      signal: AbortSignal
    }) => {
      const bundle = await resolveInteractionTurn({
        turn: input.turn,
        snapshot: input.snapshot,
        contextEpoch: input.snapshot.contextEpoch,
        resolvers: runtimeResolvers,
        mode: resolverMode,
        signal: input.signal,
      })

      return {
        turn: turnFromResolutionBundle(input.turn, bundle, input.snapshot),
        bundle,
      }
    },
    [resolverMode, runtimeResolvers]
  )

  const failResolution = React.useCallback((turn: InteractionTurn) => {
    const current = turnStoreRef.current.get(turn.id)
    if (!mountedRef.current || !current || current.revision !== turn.revision || isTerminalTurnStatus(current.status)) {
      return current ?? turn
    }
    // Transport exceptions can contain credentials. Keep them out of the turn and the UI.
    const error = { code: "resolver_failed", message: "解析请求失败，请重试。" }
    const failed = transitionTurn(current, current.status === "listening"
      ? { type: "turn.cancelled", status: "cancelled", error }
      : { type: "resolution.failed", status: "failed", error })
    publishTurn(failed, { active: false })
    onTrace?.(completeInteractionTrace(createInteractionTrace(failed), {}))
    return failed
  }, [onTrace, publishTurn])

  const resolveText = React.useCallback(
    async (text: string): Promise<InteractionResolutionResult> => {
      // 中文：解析总是基于提交瞬间的 snapshot，并记录 lastResolution 方便调试或 UI 展示。
      // English: Resolution uses the snapshot at submit time and stores lastResolution for debugging or UI display.
      const currentSnapshot = getSnapshot()
      const activeTurn = turnStoreRef.current.getActive()
      const clarificationResolution = resolveClarificationAnswer(
        text,
        activeTurn,
        currentSnapshot
      )
      if (clarificationResolution && activeTurn) {
        const resolvingTurn = transitionTurn(activeTurn, {
          type: "resolution.started",
          status: "resolving",
        })
        publishTurn(resolvingTurn)
        const resolvedTurn = turnFromClarification(resolvingTurn, clarificationResolution, currentSnapshot, "text")
        publishTurn(resolvedTurn)
        onTrace?.(completeInteractionTrace(createInteractionTrace(resolvedTurn), {}))
        const readyResolution = resolutionFromTurnDecision(resolvedTurn)!
        lastResolutionRef.current = readyResolution
        setLastResolution(readyResolution)
        onResolution?.(readyResolution)
        return {
          snapshot: currentSnapshot,
          resolution: readyResolution,
        }
      }
      const turnId = `turn_${++turnCounter.current}`
      const createdTurn = createInteractionTurn({
        id: turnId,
        source: "text",
        input: {
          kind: "text",
          text,
          receivedAt: Date.now(),
        },
        anchor: createSnapshotAnchor(currentSnapshot),
      })
      const resolvingTurn = transitionTurn(createdTurn, {
        type: "resolution.started",
        status: "resolving",
      })
      publishTurn(resolvingTurn)
      const resolverHandle = startTurnResolver(turnId, {
        abortOtherResolvers: true,
      })
      let bundled
      try {
        bundled = await resolveRuntimeTurn({
          turn: resolvingTurn,
          snapshot: currentSnapshot,
          signal: resolverHandle.abortController.signal,
        })
      } catch {
        if (resolverHandle.abortController.signal.aborted) {
          return {
            snapshot: currentSnapshot,
            resolution: {
              status: "unsupported",
              utterance: text,
              confidence: 0,
              reason: "解析请求已被新的输入取代",
            },
          }
        }
        const failed = failResolution(resolvingTurn)
        const resolution: ResolvedInteraction = {
          status: "unsupported", utterance: text, confidence: 0, reason: failed.error?.message ?? "解析请求已失效",
        }
        if (failed.status === "failed") {
          lastResolutionRef.current = resolution
          setLastResolution(resolution)
          onResolution?.(resolution)
        }
        return { snapshot: currentSnapshot, resolution }
      }
      const { turn: bundledTurn, bundle } = bundled
      if (
        !canApplyTurnAsyncResult({
          turnId,
          kind: "resolver",
          generation: resolverHandle.generation,
          expectedRevision: resolvingTurn.revision,
          signal: resolverHandle.abortController.signal,
        })
      ) {
        return {
          snapshot: currentSnapshot,
          resolution: {
            status: "unsupported",
            utterance: text,
            confidence: 0,
            reason: "解析请求已被新的输入取代",
          },
        }
      }
      const resolvedTurn = bundledTurn
      publishTurn(resolvedTurn)
      onTrace?.(completeInteractionTrace(createInteractionTrace(resolvedTurn), {}))
      const resolution = legacyResolutionFromTurnBundle(resolvedTurn, bundle)
      lastResolutionRef.current = resolution
      setLastResolution(resolution)
      onResolution?.(resolution)

      if (resolution.status === "needs_clarification") {
        onClarification?.(resolution)
      }

      return {
        snapshot: currentSnapshot,
        resolution,
      }
    },
    [
      canApplyTurnAsyncResult,
      failResolution,
      onClarification,
      onResolution,
      onTrace,
      publishTurn,
      getSnapshot,
      resolveRuntimeTurn,
      startTurnResolver,
    ]
  )

  const resolveVoice = React.useCallback(
    async (input: VoiceInput): Promise<InteractionTurn> => {
      const origin = getSnapshot()
      const sessionKey = voiceSessionKey(input)
      const finalKey = input.kind === "final" && input.sessionId
        ? JSON.stringify([sessionKey, input.endedAt ?? input.receivedAt, input.text]) : undefined
      if (finalKey && seenVoiceFinals.current.has(finalKey)) {
        return transitionTurn(createInteractionTurn({
          id: `turn_${++turnCounter.current}`, source: "voice", input,
          anchor: createSnapshotAnchor(origin), now: input.receivedAt,
        }), { type: "turn.cancelled", status: "cancelled",
          error: { code: "duplicate", message: "已处理这段语音。" } })
      }
      const existingSessionTurnId = partialVoiceTurnIdsRef.current.get(sessionKey)
      const previousSessionTurn = existingSessionTurnId
        ? turnStoreRef.current.get(existingSessionTurnId)
        : undefined
      if (finalKey) {
        seenVoiceFinals.current.add(finalKey)
        if (seenVoiceFinals.current.size > 100) seenVoiceFinals.current.delete([...seenVoiceFinals.current][0])
      }
      if (previousSessionTurn && isTerminalTurnStatus(previousSessionTurn.status)) {
        if (input.kind === "final") partialVoiceTurnIdsRef.current.delete(sessionKey)
        return previousSessionTurn
      }
      if (isStaleVoice(previousSessionTurn?.input.kind === "partial"
          ? { ...input, voiceRevision: previousSessionTurn.input.voiceRevision } : input, origin)) {
        partialVoiceTurnIdsRef.current.delete(sessionKey)
        if (previousSessionTurn) turnHandlesRef.current.get(previousSessionTurn.id)?.previewAbort?.abort()
        const cancelled = transitionTurn(previousSessionTurn ?? createInteractionTurn({
          id: `turn_${++turnCounter.current}`, source: "voice", input,
          anchor: createSnapshotAnchor(origin), now: input.receivedAt,
        }), { type: "turn.cancelled", status: "cancelled",
          error: { code: "context_changed", message: "页面或目标已变化，请重新选择目标。" } })
        publishTurn(cancelled, { active: false })
        return cancelled
      }
      if (previousSessionTurn) {
        if (input.receivedAt < previousSessionTurn.input.receivedAt) return previousSessionTurn
        const current = getSnapshot()
        const stale = (previousSessionTurn.input.kind === "partial" &&
          previousSessionTurn.input.voiceRevision !== current.voiceRevision) ||
          previousSessionTurn.anchor.contextEpoch !== current.contextEpoch ||
          previousSessionTurn.anchor.contextHash !== current.contextHash
        if (input.kind === "final" || stale) {
          turnHandlesRef.current.get(previousSessionTurn.id)?.previewAbort?.abort()
          if (input.kind === "final") partialVoiceTurnIdsRef.current.delete(sessionKey)
        }
        if (stale) {
          const cancelled = transitionTurn(previousSessionTurn, {
            type: "turn.cancelled",
            status: "cancelled",
            error: { code: "context_changed", message: "The voice session belongs to a previous screen." },
          })
          publishTurn(cancelled, { active: false })
          return cancelled
        }
      }
      recordEvent({
        modality: "voice",
        type: input.kind === "partial" ? "voice.asr.partial" : "voice.asr.final",
        text: input.text,
        confidence: input.confidence,
        timestamp: input.receivedAt,
      })

      const currentSnapshot = getSnapshot()
      if (input.kind === "final") {
        const activeTurn = turnStoreRef.current.getActive()
        const clarificationResolution = resolveClarificationAnswer(
          input.text,
          activeTurn,
          currentSnapshot
        )
        if (clarificationResolution && activeTurn) {
          const uncertain = !isReliableVoiceConfidence(input.confidence)
          const conflicting = input.nBest?.some(alternative => {
            if ((alternative.confidence ?? 1) < (input.confidence ?? 1) - defaultConfidenceMargin) return false
            const other = resolveClarificationAnswer(alternative.text, activeTurn, currentSnapshot)
            return other && other.id !== clarificationResolution.id
          })
          if (uncertain || conflicting || hasConflictingVoiceIntent(input)) return activeTurn
          const resolvingTurn = transitionTurn(activeTurn, {
            type: "resolution.started",
            status: "resolving",
          })
          publishTurn(resolvingTurn)
          const resolvedTurn = turnFromClarification(resolvingTurn, clarificationResolution, currentSnapshot, "voice")
          publishTurn(resolvedTurn)
          const readyResolution = resolutionFromTurnDecision(resolvedTurn)!
          lastResolutionRef.current = readyResolution
          setLastResolution(readyResolution)
          onResolution?.(readyResolution)
          onTrace?.(completeInteractionTrace(createInteractionTrace(resolvedTurn), {}))
          return resolvedTurn
        }
      }
      const turnId = existingSessionTurnId ?? (input.kind === "partial"
        ? getPartialVoiceTurnId(sessionKey, partialVoiceTurnIdsRef.current, () => `partial_${++turnCounter.current}`)
        : `turn_${++turnCounter.current}`)
      const baseCreatedTurn = createInteractionTurn({
        id: turnId,
        source: "voice",
        input: { ...input, voiceRevision: currentSnapshot.voiceRevision },
        anchor: createSnapshotAnchor(currentSnapshot),
        now: input.receivedAt,
      })
      const createdTurn =
        input.kind === "final" && previousSessionTurn
          ? {
              ...baseCreatedTurn,
              revision: previousSessionTurn.revision,
              inputRevision: previousSessionTurn.inputRevision + 1,
              transcriptRevisions: [
                ...(previousSessionTurn.transcriptRevisions ?? []),
                input,
              ].slice(-10),
              phaseHistory: previousSessionTurn.phaseHistory,
            }
          : baseCreatedTurn

      if (input.kind === "partial") {
        const listeningTurn = createPartialVoiceListeningTurn(createdTurn, previousSessionTurn)
        publishTurn(listeningTurn, { active: false })
        const previewHandle = startTurnPreview(turnId)
        let preview: ResolvedInteraction
        try {
          preview = await resolvePartialVoicePreview(input, listeningTurn, currentSnapshot, {
            resolvers: ruleRuntimeResolvers,
            signal: previewHandle.abortController.signal,
          })
        } catch {
          if (previewHandle.abortController.signal.aborted) {
            return turnStoreRef.current.get(turnId) ?? listeningTurn
          }
          return failResolution(listeningTurn)
        }
        if (
          !canApplyTurnAsyncResult({
            turnId,
            kind: "preview",
            generation: previewHandle.generation,
            expectedRevision: listeningTurn.revision,
            signal: previewHandle.abortController.signal,
          })
        ) {
          return turnStoreRef.current.get(turnId) ?? listeningTurn
        }
        const previewTurn = createPartialVoicePreviewTurn(
          listeningTurn,
          stampResolutionProvenance(preview, currentSnapshot, {
            turnId,
            modality: "voice",
          })
        )
        publishTurn(previewTurn, { active: false })
        if (preview.status === "resolved" && preview.targetId) {
          applyFeedback(preview.targetId, "voice-target")
        }
        return previewTurn
      }

      const resolvingTurn = transitionTurn(createdTurn, {
        type: "resolution.started",
        status: "resolving",
      })
      publishTurn(resolvingTurn)
      const resolverHandle = startTurnResolver(turnId, {
        abortOtherResolvers: true,
      })

      let bundled
      try {
        bundled = await resolveRuntimeTurn({
          turn: resolvingTurn,
          snapshot: currentSnapshot,
          signal: resolverHandle.abortController.signal,
        })
      } catch {
        if (resolverHandle.abortController.signal.aborted) {
          return turnStoreRef.current.get(turnId) ?? resolvingTurn
        }
        return failResolution(resolvingTurn)
      }
      const { turn: bundledTurn, bundle } = bundled

      if (
        !canApplyTurnAsyncResult({
          turnId,
          kind: "resolver",
          generation: resolverHandle.generation,
          expectedRevision: resolvingTurn.revision,
          signal: resolverHandle.abortController.signal,
        })
      ) {
        return turnStoreRef.current.get(turnId) ?? resolvingTurn
      }

      const resolvedTurn = bundledTurn
      publishTurn(resolvedTurn)
      const resolution = legacyResolutionFromTurnBundle(resolvedTurn, bundle)
      lastResolutionRef.current = resolution
      setLastResolution(resolution)
      onResolution?.(resolution)
      if (resolution.status === "needs_clarification") onClarification?.(resolution)
      onTrace?.(completeInteractionTrace(createInteractionTrace(resolvedTurn), {}))
      return resolvedTurn
    },
    [
      onClarification,
      onResolution,
      onTrace,
      applyFeedback,
      canApplyTurnAsyncResult,
      failResolution,
      publishTurn,
      recordEvent,
      getSnapshot,
      resolveRuntimeTurn,
      ruleRuntimeResolvers,
      startTurnPreview,
      startTurnResolver,
    ]
  )

  const cancelTurn = React.useCallback(
    (turnId: string, reason = "cancelled") => {
      abortTurnRuntimeHandle(turnId)
      const ledger = operationRef.current
      for (const op of ledger?.pending() ?? []) {
        if (op.turnId === turnId) void ledger?.cancel(op.requestId)
      }
      const turn = turnStoreRef.current.get(turnId)
      if (!turn || isTerminalTurnStatus(turn.status)) return

      if (["validating", "executing", "verifying"].includes(turn.status)) {
        return
      }

      try {
        publishTurn(
          transitionTurn(turn, {
            type: "turn.cancelled",
            status: "cancelled",
            error: {
              code: "cancelled",
              message: reason,
            },
          }),
          { active: false }
        )
      } catch {
        // Ignore cancellation for states that can no longer transition.
      }
    },
    [abortTurnRuntimeHandle, publishTurn]
  )

  const publishDispatchResultTurn = React.useCallback(
    (turnId: string, result: DispatchResult, command?: CommandEnvelope) => {
      const turn = turnStoreRef.current.get(turnId)
      if (!turn || isTerminalTurnStatus(turn.status)) return

      try {
        if (command) recordDispatchLifecycle(command, result)
        let next = turn
        if (next.status === "awaiting_confirmation") {
          next = transitionTurn(next, {
            type: "resolution.completed",
            status: "ready",
          })
        }
        if (next.status === "ready") {
          next = transitionTurn(next, {
            type: "dispatch.phase",
            status: "validating",
          })
        }
        if (result.status === "rejected") {
          next = transitionTurn(next, {
            type: "dispatch.completed",
            status: "rejected",
            result,
            error: dispatchRuntimeError(result),
          })
        } else {
          if (next.status === "validating") {
            next = transitionTurn(next, {
              type: "dispatch.phase",
              status: "executing",
            })
          }
          if (result.status === "failed") {
            next = transitionTurn(next, {
              type: "dispatch.completed",
              status: "failed",
              result,
              error: dispatchRuntimeError(result),
            })
          } else {
            if (next.status === "executing") {
              next = transitionTurn(next, {
                type: "dispatch.phase",
                status: "verifying",
              })
            }
            next = transitionTurn(next, {
              type: "dispatch.completed",
              status: turnStatusForDispatchResult(result),
              result,
              error: result.ok ? undefined : dispatchRuntimeError(result),
            })
          }
        }
        publishTurn(next, { active: false })
        onTrace?.(
          completeInteractionTrace(createInteractionTrace(next), {
            status: result.status,
          })
        )
      } catch (error) {
        onRegistryError?.(
          error instanceof Error
            ? error
            : new Error("Dispatch result could not be mirrored to the interaction turn.")
        )
      }
    },
    [onRegistryError, onTrace, publishTurn, recordDispatchLifecycle]
  )

  const publishPendingConfirmationTurn = React.useCallback(
    (turnId: string, command: CommandEnvelope, result: DispatchResult) => {
      const turn = turnStoreRef.current.get(turnId)
      if (!turn || isTerminalTurnStatus(turn.status)) return

      if (turnStoreRef.current.getActive()?.id !== turnId) {
        publishTurn(transitionTurn(turn, { type: "turn.cancelled", status: "cancelled" }), { active: false })
        return
      }
      recordDispatchLifecycle(command, result)
      const next = transitionTurn(turn, {
        type: "confirmation.requested",
        status: "awaiting_confirmation",
        pendingCommand: command,
        result,
      })
      const confirmationMs = command.kind === "domain"
        ? getSnapshot().actionSpecs[command.actionId]?.confirmation?.expiresInMs
        : undefined
      const deadline = command.createdAt + (confirmationMs ?? 30_000)
      publishTurn({ ...next, expiresAt: Math.min(turn.expiresAt ?? deadline, deadline) })
    },
    [getSnapshot, publishTurn, recordDispatchLifecycle]
  )

  const publishDispatchPhaseTurn = React.useCallback(
    (turnId: string, phase: DispatchPhaseEvent, command?: CommandEnvelope) => {
      const turn = turnStoreRef.current.get(turnId)
      if (!turn || isTerminalTurnStatus(turn.status)) return

      try {
        if (command) recordDispatchLifecycle(command, phase)
        let next = turn
        if (phase.phase === "validation" && phase.state === "started") {
          if (next.status === "awaiting_confirmation") {
            next = transitionTurn(next, {
              type: "resolution.completed",
              status: "ready",
              at: phase.at,
            })
          }
          if (next.status === "ready") {
            next = transitionTurn(next, {
              type: "dispatch.phase",
              status: "validating",
              at: phase.at,
              dispatchPhase: phase,
            })
          }
        } else if (phase.phase === "execution" && phase.state === "started") {
          if (next.status === "validating") {
            next = transitionTurn(next, {
              type: "dispatch.phase",
              status: "executing",
              at: phase.at,
              dispatchPhase: phase,
            })
          }
        } else if (phase.phase === "verification" && phase.state === "started") {
          if (next.status === "executing") {
            next = transitionTurn(next, {
              type: "dispatch.phase",
              status: "verifying",
              at: phase.at,
              dispatchPhase: phase,
            })
          }
        }
        if (next === turn) {
          const phaseStatus = next.status
          // A batch shares one forward-only turn. Each child's phases were recorded above.
          // Do not replay the second child's validation over the first child's settled execution.
          const last = next.phaseHistory.at(-1)
          if ((!last?.state || last.state === "started") && (
            (phaseStatus === "validating" && phase.phase === "validation") ||
            (phaseStatus === "executing" && phase.phase === "execution") ||
            (phaseStatus === "verifying" && phase.phase === "verification")
          )) {
            next = transitionTurn(next, {
              type: "dispatch.phase",
              status: phaseStatus,
              at: phase.at,
              dispatchPhase: phase,
            })
          }
        }
        if (next !== turn) publishTurn(next, { active: turnStoreRef.current.getActive()?.id === turnId })
      } catch (error) {
        onRegistryError?.(
          error instanceof Error
            ? error
            : new Error("Dispatch phase could not be mirrored to the interaction turn.")
        )
      }
    },
    [onRegistryError, publishTurn, recordDispatchLifecycle]
  )

  const ensureTurnForResolution = React.useCallback(
    (
      resolution: ResolvedInteraction,
      provenance: ResolutionProvenance
    ) => {
      if (turnStoreRef.current.get(provenance.turnId)) return

      const created = createInteractionTurn({
        id: provenance.turnId,
        source: provenance.source.modality,
        input: {
          kind: "text",
          text: resolution.utterance,
          receivedAt: provenance.resolvedAt,
        },
        anchor: provenance.anchor,
        now: provenance.resolvedAt,
      })
      const resolving = transitionTurn(created, {
        type: "resolution.started",
        status: "resolving",
      })
      const ready =
        resolution.status === "resolved"
          ? transitionTurn(resolving, {
              type: "resolution.completed",
              status: "ready",
            })
          : transitionTurn(resolving, {
              type: "resolution.failed",
              status: "rejected",
              error: {
                code: resolution.status,
                message: resolution.reason ?? "No interaction target was resolved.",
              },
            })
      publishTurn({
        ...ready,
        anchor: provenance.anchor,
      })
      onTrace?.(completeInteractionTrace(createInteractionTrace(ready), {}))
    },
    [onTrace, publishTurn]
  )

  const dispatchResolution = React.useCallback(
    async (
      resolution: ResolvedInteraction,
      options: InteractionSubmitOptions = {}
    ): Promise<InteractionSubmitResult> => {
      // 中文：dispatch 只执行已解析结果；目标、动作或 stateVersion 不满足校验时会返回错误。
      // English: Dispatch executes resolved results only; invalid target, action, or stateVersion returns an error.
      const currentSnapshot = getSnapshot()
      const baseResult = {
        snapshot: currentSnapshot,
        resolution,
      }

      if (resolution.status !== "resolved" || !resolution.targetId) {
        return {
          ...baseResult,
          ok: false,
          executed: false,
          error: resolution.reason ?? "No resolved interaction target.",
        }
      }

      const validation = validateStoredResolution(
        resolution.provenance ? turnStoreRef.current.get(resolution.provenance.turnId) : undefined,
        resolution
      )
      if (!validation.ok) {
        return { ...baseResult, ok: false, executed: false, validation, error: validation.reason }
      }

      if (resolution.actionId) {
        const provenance = resolveDispatchProvenance(resolution, currentSnapshot, options)
        if (!provenance) {
          const validation = createMissingProvenanceValidation()
          applyFeedback(resolution.targetId, "error")
          return {
            ...baseResult,
            ok: false,
            executed: false,
            validation,
            error: validation.reason,
          }
        }
        ensureTurnForResolution(resolution, provenance)

        // 中文：旧 payload 映射先保留，随后把结果放入 CommandEnvelope 交给 core Dispatcher。
        // English: Legacy payload mapping stays as a wrapper, then enters the core Dispatcher as a CommandEnvelope.
        const legacyValidation = validateActionRequest(
          currentSnapshot,
          {
            actionId: resolution.actionId,
            targetId: resolution.targetId,
            baseStateVersion: provenance.anchor.stateVersion,
            confirmedActionId: resolution.actionId,
            candidate: resolution,
            utterance: resolution.utterance,
          },
          { skipStateVersionCheck: true }
        )

        if (!legacyValidation.ok) {
          applyFeedback(resolution.targetId, "error")
          return {
            ...baseResult,
            ok: false,
            executed: false,
            validation: legacyValidation,
            error: legacyValidation.reason,
          }
        }

        const capture = options.onConfirmationParams
        let boundKeys: string[] | undefined
        const rememberBindings = (keys: string[]) => { boundKeys = keys }
        const action = turnStoreRef.current.get(provenance.turnId)?.decision
          ? { ...resolution.params, type: resolution.actionId }
          : buildActionPayload(currentSnapshot, {
              actionId: resolution.actionId,
              targetId: resolution.targetId,
              baseStateVersion: provenance.anchor.stateVersion,
              candidate: resolution,
              utterance: resolution.utterance,
            }, capture ? rememberBindings : undefined)
        const target = currentSnapshot.visibleObjects.find((object) => object.id === resolution.targetId)
        const command = buildCommandEnvelope({
          commandId: `command_${++commandCounter.current}`,
          turnId: provenance.turnId,
          kind: "domain",
          actionId: resolution.actionId,
          source: provenance.source,
          targetId: resolution.targetId,
          params: stripActionType(action),
          anchor: provenance.anchor,
        })

        try {
          applyFeedback(resolution.targetId, "voice-target")
          applyFeedback(resolution.targetId, "voice-press")
          const dispatchSnapshot = options.forceConfirmation
            ? withForcedDomainConfirmation(currentSnapshot, resolution.actionId)
            : currentSnapshot
          const dispatchHandle = startTurnDispatch(provenance.turnId)
          const dispatchResult = await dispatchCommand(dispatchSnapshot, command, {
            candidate: resolution,
            utterance: resolution.utterance,
            onConfirmationParams: params => {
              getOrCreateTurnHandle(provenance.turnId).reviewedParams = params
              capture?.(params, boundKeys ?? [])
            },
            getSnapshot,
            conflictLock: conflictLockRef.current,
            operations: operationRef.current,
            signal: dispatchHandle.abortController.signal,
            onPhase: (phase) => {
              if (
                canApplyTurnAsyncResult({
                  turnId: provenance.turnId,
                  kind: "dispatch",
                  generation: dispatchHandle.generation,
                  allowAbortedSignal: true,
                })
              ) {
                publishDispatchPhaseTurn(provenance.turnId, phase, command)
              }
            },
          })
          if (
            !canApplyTurnAsyncResult({
              turnId: provenance.turnId,
              kind: "dispatch",
              generation: dispatchHandle.generation,
              allowAbortedSignal: true,
            })
          ) {
            return toInteractionSubmitResult({
              baseResult,
              dispatchResult,
              execution: "domain-action",
              target,
              action,
            })
          }
          if (
            dispatchResult.validation &&
            !dispatchResult.validation.ok &&
            dispatchResult.validation.code === "confirmation_required"
          ) {
            publishPendingConfirmationTurn(provenance.turnId, command, dispatchResult)
          } else {
            publishDispatchResultTurn(provenance.turnId, dispatchResult, command)
          }
          if (!dispatchResult.ok) {
            applyFeedback(resolution.targetId, "error")
            return toInteractionSubmitResult({
              baseResult,
              dispatchResult,
              pendingCommand:
                dispatchResult.validation &&
                !dispatchResult.validation.ok &&
                dispatchResult.validation.code === "confirmation_required"
                  ? command
                  : undefined,
              execution: "domain-action",
              target,
              action,
            })
          }
          if (dispatchResult.status === "committed" || dispatchResult.status === "noop") applyFeedback(resolution.targetId, "success")
          bumpVersion()
          return toInteractionSubmitResult({
            baseResult,
            dispatchResult,
            pendingCommand: undefined,
            execution: "domain-action",
            target,
            action,
          })
        } catch (error) {
          applyFeedback(resolution.targetId, "error")
          return {
            ...baseResult,
            ok: false,
            executed: false,
            target,
            action,
            error: error instanceof Error ? error.message : "Action execution failed.",
          }
        }
      }

      if (resolution.primitiveAction) {
        const provenance = resolveDispatchProvenance(resolution, currentSnapshot, options)
        if (!provenance) {
          const validation = createMissingProvenanceValidation()
          applyFeedback(resolution.targetId, "error")
          return {
            ...baseResult,
            ok: false,
            executed: false,
            validation,
            error: validation.reason,
          }
        }
        ensureTurnForResolution(resolution, provenance)

        // 中文：primitive 也先构建 CommandEnvelope，再走 core Dispatcher 的统一校验链。
        // English: Primitive actions also build a CommandEnvelope and pass through the core Dispatcher chain.
        const target = currentSnapshot.visibleObjects.find((object) => object.id === resolution.targetId)
        const command = buildCommandEnvelope({
          commandId: `command_${++commandCounter.current}`,
          turnId: provenance.turnId,
          kind: "primitive",
          primitiveAction: resolution.primitiveAction,
          source: provenance.source,
          targetId: resolution.targetId,
          params: resolution.params,
          anchor: provenance.anchor,
        })

        applyFeedback(resolution.targetId, "voice-target")
        applyFeedback(resolution.targetId, "voice-press")
        const dispatchHandle = startTurnDispatch(provenance.turnId)
        const dispatchResult = await dispatchCommand(currentSnapshot, command, {
          getSnapshot,
          conflictLock: conflictLockRef.current,
          operations: operationRef.current,
          signal: dispatchHandle.abortController.signal,
          onPhase: (phase) => {
            if (
              canApplyTurnAsyncResult({
                turnId: provenance.turnId,
                kind: "dispatch",
                generation: dispatchHandle.generation,
                allowAbortedSignal: true,
              })
            ) {
              publishDispatchPhaseTurn(provenance.turnId, phase, command)
            }
          },
          executePrimitive: (primitiveCommand): ActionExecutionResult => {
            const element = elementByObjectId.current.get(primitiveCommand.targetId)
            if (!element) {
              return {
                status: "rejected",
                reason: "No DOM element is registered for the primitive target.",
                code: "missing_element",
              }
            }
            return executeDomPrimitiveAction(element, primitiveCommand.primitiveAction, primitiveCommand.params)
          },
        })
        if (
          !canApplyTurnAsyncResult({
            turnId: provenance.turnId,
            kind: "dispatch",
            generation: dispatchHandle.generation,
            allowAbortedSignal: true,
          })
        ) {
          return toInteractionSubmitResult({
            baseResult,
            dispatchResult,
            pendingCommand: undefined,
            execution: "primitive-action",
            target,
          })
        }
        publishDispatchResultTurn(provenance.turnId, dispatchResult, command)

        if (dispatchResult.ok) {
          if (dispatchResult.status === "committed" || dispatchResult.status === "noop") applyFeedback(resolution.targetId, "success")
          bumpVersion()
        } else {
          applyFeedback(resolution.targetId, "error")
        }

        return toInteractionSubmitResult({
          baseResult,
          dispatchResult,
          pendingCommand: undefined,
          execution: "primitive-action",
          target,
        })
      }

      applyFeedback(resolution.targetId, "error")
      return {
        ...baseResult,
        ok: false,
        executed: false,
        error: "Resolved interaction has no executable action.",
      }
    },
    [
      applyFeedback,
      bumpVersion,
      canApplyTurnAsyncResult,
      ensureTurnForResolution,
      getSnapshot,
      publishDispatchPhaseTurn,
      publishDispatchResultTurn,
      publishPendingConfirmationTurn,
      startTurnDispatch,
    ]
  )

  const dispatchBatchResolutions = React.useCallback(
    async (
      resolutions: ResolvedInteraction[],
      options: InteractionSubmitOptions = {}
    ): Promise<{ batch: BatchDispatchResult; results: InteractionSubmitResult[] }> => {
      const currentSnapshot = getSnapshot()
      const entries: Array<{
        resolution: ResolvedInteraction
        command: CommandEnvelope
        target?: InteractionObject
        action?: ActionPayload
        execution: NonNullable<InteractionSubmitResult["execution"]>
      }> = []
      const buildFailures: InteractionSubmitResult[] = []

      for (const resolution of resolutions) {
        const baseResult = { snapshot: currentSnapshot, resolution }
        if (resolution.status !== "resolved" || !resolution.targetId) {
          buildFailures.push({
            ...baseResult,
            ok: false,
            executed: false,
            error: resolution.reason ?? "No resolved interaction target.",
          })
          continue
        }

        const provenance = resolveDispatchProvenance(resolution, currentSnapshot, options, {
          allowLegacyBaseStateVersion: true,
        })
        if (!provenance) {
          const validation = {
            ok: false as const,
            code: "missing_anchor" as const,
            reason: "缺少原始 Snapshot anchor",
          }
          buildFailures.push({
            ...baseResult,
            ok: false,
            executed: false,
            validation,
            error: validation.reason,
          })
          continue
        }
        const validation = validateStoredResolution(
          resolution.provenance ? turnStoreRef.current.get(provenance.turnId) : undefined,
          resolution
        )
        if (!validation.ok) {
          buildFailures.push({ ...baseResult, ok: false, executed: false, validation, error: validation.reason })
          continue
        }
        if (resolution.actionId) {
          const action = turnStoreRef.current.get(provenance.turnId)?.decision
            ? { ...resolution.params, type: resolution.actionId }
            : buildActionPayload(currentSnapshot, {
                actionId: resolution.actionId,
                targetId: resolution.targetId,
                baseStateVersion: provenance.anchor.stateVersion,
                candidate: resolution,
                utterance: resolution.utterance,
              })
          const command = buildCommandEnvelope({
            commandId: `command_${++commandCounter.current}`,
            turnId: provenance.turnId,
            kind: "domain",
            actionId: resolution.actionId,
            source: provenance.source,
            targetId: resolution.targetId,
            params: stripActionType(action),
            anchor: provenance.anchor,
          })
          entries.push({
            resolution,
            command,
            target: currentSnapshot.visibleObjects.find((object) => object.id === resolution.targetId),
            action,
            execution: "domain-action",
          })
          continue
        }

        if (resolution.primitiveAction) {
          const command = buildCommandEnvelope({
            commandId: `command_${++commandCounter.current}`,
            turnId: provenance.turnId,
            kind: "primitive",
            primitiveAction: resolution.primitiveAction,
            source: provenance.source,
            targetId: resolution.targetId,
            params: resolution.params,
            anchor: provenance.anchor,
          })
          entries.push({
            resolution,
            command,
            target: currentSnapshot.visibleObjects.find((object) => object.id === resolution.targetId),
            execution: "primitive-action",
          })
          continue
        }

        buildFailures.push({
          ...baseResult,
          ok: false,
          executed: false,
          error: "Resolved interaction has no executable action.",
        })
      }

      if (buildFailures.length > 0) {
        return {
          batch: {
            ok: false,
            status: "rejected",
            batchId: `batch_${++commandCounter.current}`,
            turnId: entries[0]?.command.turnId ?? "batch_rejected",
            items: buildFailures
              .map((result) => result.dispatch)
              .filter((result): result is DispatchResult => Boolean(result)),
          },
          results: buildFailures,
        }
      }

      // A single turn may legitimately own several commands. Register only after the entire
      // proposal has passed the checks against the turns that existed before this batch.
      for (const { resolution, command } of entries) {
        ensureTurnForResolution(resolution, resolution.provenance ?? {
          turnId: command.turnId, source: command.source, anchor: command.anchor, resolvedAt: command.createdAt,
        })
      }
      const commands = entries.map((entry) => entry.command)
      const batch = buildBatchCommandEnvelope({
        batchId: `batch_${++commandCounter.current}`,
        turnId: commands[0]?.turnId ?? `batch_turn_${Date.now()}`,
        mode: options.batchMode ?? "best_effort",
        commands,
      })
      const dispatchHandles = new Map<
        string,
        ReturnType<typeof startTurnDispatch>
      >()
      for (const command of commands) {
        if (!dispatchHandles.has(command.turnId)) {
          dispatchHandles.set(command.turnId, startTurnDispatch(command.turnId))
        }
      }
      const canApplyBatchDispatch = (turnId: string, allowAbortedSignal = false) => {
        const handle = dispatchHandles.get(turnId)
        if (!handle) return false
        return canApplyTurnAsyncResult({
          turnId,
          kind: "dispatch",
          generation: handle.generation,
          allowAbortedSignal,
          signal: handle.abortController.signal,
        })
      }
      const batchSignals = Array.from(dispatchHandles.values(), handle => handle.abortController.signal)
      const batchSignal = batchSignals.length > 1 ? AbortSignal.any(batchSignals) : batchSignals[0]
      const inBatchContext = () => getSnapshot().contextEpoch === currentSnapshot.contextEpoch &&
        operationRef.current === props.operations
      const batchResult = await dispatchBatchCommands(currentSnapshot, batch, {
        // Batch approval is never implicit. Each grant must bind a single command.
        policyAdapter: options.forceConfirmation ? () => ({
          ok: false, code: "confirmation_required", reason: "请单独提交并确认需要授权的操作。",
        }) : undefined,
        transaction: options.batchTransaction,
        getSnapshot,
        conflictLock: conflictLockRef.current,
        operations: operationRef.current,
        signal: batchSignal,
        onCommandPhase: (command, phase) => {
          if (!batchSignal?.aborted && inBatchContext() && canApplyBatchDispatch(command.turnId)) {
            publishDispatchPhaseTurn(command.turnId, phase, command)
          }
        },
        executePrimitive: (primitiveCommand): ActionExecutionResult => {
          const element = elementByObjectId.current.get(primitiveCommand.targetId)
          if (!element) {
            return {
              status: "rejected",
              reason: "No DOM element is registered for the primitive target.",
              code: "missing_element",
            }
          }
          return executeDomPrimitiveAction(
            element,
            primitiveCommand.primitiveAction,
            primitiveCommand.params
          )
        },
      })
      try {
        props.onBatchReceipt?.({ ...batchResult, items: batchResult.items.map(item => {
          const { commandId, requestId, turnId, targetId, actionId, primitiveAction, status, ok, error } = item
          return { commandId, requestId, turnId, targetId, actionId, primitiveAction, status, ok,
            error: error && { code: error.code, message: error.message } }
        }) })
      } catch (error) { onRegistryError?.(error instanceof Error ? error : new Error(String(error))) }
      const byCommand = new Map(batchResult.items.map(item => [item.commandId, item]))
      const byTurn = new Map<string, DispatchResult[]>()
      const skipped = batchResult.status === "rejected"
      let appliedSuccessfulResult = false
      const results = entries.map((entry) => {
        const dispatchResult =
          byCommand.get(entry.command.commandId) ??
          ({
            ok: false,
            status: skipped ? "rejected" : "failed",
            commandId: entry.command.commandId,
            turnId: entry.command.turnId,
            targetId: entry.command.targetId,
            actionId: entry.command.kind === "domain" ? entry.command.actionId : undefined,
            primitiveAction:
              entry.command.kind === "primitive" ? entry.command.primitiveAction : undefined,
            error: {
              code: skipped ? "batch_preflight_rejected" : "execution_failed",
              message: skipped ? "批量预检未通过，该项没有执行。" : "Batch dispatcher did not return an item result.",
            },
          } satisfies DispatchResult)
        // The ledger still receives factual receipts, but a stopped batch must not flash success
        // or move focus on whichever screen is active when a late callback resolves.
        if (!batchSignal?.aborted && inBatchContext() && canApplyBatchDispatch(entry.command.turnId)) {
          const turnId = entry.command.turnId
          const items = byTurn.get(turnId) ?? []
          items.push(dispatchResult)
          byTurn.set(turnId, items)
          recordDispatchLifecycle(entry.command, dispatchResult)
          if (dispatchResult.ok) {
            appliedSuccessfulResult = true
            if (dispatchResult.status === "committed" || dispatchResult.status === "noop") applyFeedback(entry.command.targetId, "success")
          } else {
            applyFeedback(entry.command.targetId, "error")
          }
        }
        return toInteractionSubmitResult({
          baseResult: {
            snapshot: currentSnapshot,
            resolution: entry.resolution,
          },
          dispatchResult,
          execution: entry.execution,
          target: entry.target,
          action: entry.action,
        })
      })

      // Keep the shared turn open until each item has recorded its own factual receipt.
      for (const turnId of dispatchHandles.keys()) {
        if (!canApplyBatchDispatch(turnId, true)) continue
        if (batchSignal?.aborted || !inBatchContext()) {
          const turn = turnStoreRef.current.get(turnId)
          if (turn) publishTurn(transitionTurn(turn, {
            type: "turn.cancelled", status: "cancelled",
          }), { active: false })
          continue
        }
        const items = byTurn.get(turnId)
        if (!items?.length) continue
        const failed = items.find(item => !item.ok && item.error?.code !== "batch_preflight_rejected") ??
          items.find(item => !item.ok)
        const summary = failed && items.some(item => item.ok)
          ? { ...failed, status: "failed" as const, error: { code: "batch_partial", message: "部分操作未完成，请查看逐项结果。" } }
          : failed ?? items.find(item => item.status === "pending" || item.status === "unverified") ??
            items.find(item => item.status === "committed") ?? items[0]
        publishDispatchResultTurn(turnId, summary)
      }
      if (appliedSuccessfulResult) bumpVersion()

      return {
        batch: batchResult,
        results,
      }
    },
    [
      props.operations,
      props.onBatchReceipt,
      onRegistryError,
      applyFeedback,
      bumpVersion,
      canApplyTurnAsyncResult,
      ensureTurnForResolution,
      getSnapshot,
      publishDispatchPhaseTurn,
      publishDispatchResultTurn,
      publishTurn,
      recordDispatchLifecycle,
      startTurnDispatch,
    ]
  )

  const confirmTurn = React.useCallback(
    async (turnId: string, options?: ConfirmTurnOptions): Promise<DispatchResult> => {
      const turn = turnStoreRef.current.get(turnId)
      const command = turn?.pendingCommand

      if (!turn || !command || turn.status !== "awaiting_confirmation" ||
          turnStoreRef.current.getActive()?.id !== turnId) {
        return {
          ok: false,
          status: "rejected",
          commandId: command?.commandId ?? `missing_command_${turnId}`,
          turnId,
          error: {
            code: "turn_inactive",
            message: "No pending command is awaiting confirmation for this turn.",
          },
        }
      }

      const now = Date.now()
      const expiresAt = options?.expiresAt === undefined
        ? turn.expiresAt
        : Math.min(options.expiresAt, turn.expiresAt ?? Infinity)
      if (expiresAt !== undefined && (!Number.isFinite(expiresAt) || expiresAt <= now)) {
        const error = { code: "confirmation_expired", message: "确认已过期，请重新发起操作" }
        publishTurn(transitionTurn(turn, { type: "turn.expired", status: "expired", error }))
        return {
          ok: false, status: "rejected", commandId: command.commandId, turnId,
          validation: { ok: false, code: "confirmation_expired", reason: error.message }, error,
        }
      }
      const currentSnapshot = getSnapshot()
      const confirmation = createConfirmationGrant(command, {
        confirmedBy: options?.confirmedBy ?? "gui",
        now,
        expiresInMs: expiresAt === undefined ? undefined : expiresAt - now,
      })

      publishTurn(transitionTurn(turn, { type: "confirmation.granted", status: "ready", confirmation }))

      applyFeedback(command.targetId, "voice-target")
      applyFeedback(command.targetId, "voice-press")
      const dispatchHandle = startTurnDispatch(turnId)
      const confirmedSnapshot = command.kind === "domain"
        ? withForcedDomainConfirmation(currentSnapshot, command.actionId)
        : currentSnapshot
      const dispatchResult = await dispatchCommand(confirmedSnapshot, command, {
        confirmation,
        confirmedParams: turnHandlesRef.current.get(turnId)?.reviewedParams ?? options?.confirmedParams,
        getSnapshot,
        conflictLock: conflictLockRef.current,
        operations: operationRef.current,
        signal: dispatchHandle.abortController.signal,
        onPhase: (phase) => {
          if (
            canApplyTurnAsyncResult({
              turnId,
              kind: "dispatch",
              generation: dispatchHandle.generation,
              allowAbortedSignal: true,
            })
          ) {
            publishDispatchPhaseTurn(turnId, phase, command)
          }
        },
        allowIrrelevantAnchorStateDrift: canAcceptConfirmedCommandAfterIrrelevantStateDrift(
          currentSnapshot,
          command,
          explicitInvalidationVersionsRef.current
        ),
        executePrimitive:
          command.kind === "primitive"
            ? (primitiveCommand): ActionExecutionResult => {
                const element = elementByObjectId.current.get(primitiveCommand.targetId)
                if (!element) {
                  return {
                    status: "rejected",
                    reason: "No DOM element is registered for the primitive target.",
                    code: "missing_element",
                  }
                }
                return executeDomPrimitiveAction(
                  element,
                  primitiveCommand.primitiveAction,
                  primitiveCommand.params
                )
              }
              : undefined,
      })
      if (
        !canApplyTurnAsyncResult({
          turnId,
          kind: "dispatch",
          generation: dispatchHandle.generation,
          allowAbortedSignal: true,
        })
      ) {
        return dispatchResult
      }
      if (dispatchResult.ok) {
        if (dispatchResult.status === "committed" || dispatchResult.status === "noop") applyFeedback(command.targetId, "success")
        bumpVersion()
      } else {
        applyFeedback(command.targetId, "error")
      }
      publishDispatchResultTurn(turnId, dispatchResult, command)
      return dispatchResult
    },
    [
      applyFeedback,
      bumpVersion,
      canApplyTurnAsyncResult,
      getSnapshot,
      publishDispatchPhaseTurn,
      publishDispatchResultTurn,
      publishTurn,
      startTurnDispatch,
    ]
  )

  const submitTurn = React.useCallback(
    async (
      turnId: string,
      options: SubmitTurnDispatchOptions = {}
    ): Promise<InteractionTurn> => {
      const turn = turnStoreRef.current.get(turnId)
      const validationError = validateTurnSubmission(turnId, turn)
      if (validationError) throw validationError
      const submittableTurn = turn as InteractionTurn & {
        decision: NonNullable<InteractionTurn["decision"]>
      }

      const currentSnapshot = getSnapshot()
      const command = buildCommandFromTurnDecision({
        commandId: `command_${++commandCounter.current}`,
        turn: submittableTurn,
        snapshot: currentSnapshot,
      })

      const candidate = resolutionFromTurnDecision(submittableTurn)
      const dispatchSnapshot =
        command.kind === "domain" && options.forceConfirmation
          ? withForcedDomainConfirmation(currentSnapshot, command.actionId)
          : currentSnapshot
      const confirmation = submittableTurn.confirmation

      applyFeedback(command.targetId, "voice-target")
      applyFeedback(command.targetId, "voice-press")
      const dispatchHandle = startTurnDispatch(turnId)
      const dispatchResult = await dispatchCommand(dispatchSnapshot, command, {
        candidate,
        utterance: submittableTurn.input.text,
        onConfirmationParams: params => { getOrCreateTurnHandle(turnId).reviewedParams = params },
        confirmation,
        getSnapshot,
        conflictLock: conflictLockRef.current,
        operations: operationRef.current,
        signal: dispatchHandle.abortController.signal,
        onPhase: (phase) => {
          if (
            canApplyTurnAsyncResult({
              turnId,
              kind: "dispatch",
              generation: dispatchHandle.generation,
              allowAbortedSignal: true,
            })
          ) {
            publishDispatchPhaseTurn(turnId, phase, command)
          }
        },
        executePrimitive:
          command.kind === "primitive"
            ? (primitiveCommand): ActionExecutionResult => {
                const element = elementByObjectId.current.get(primitiveCommand.targetId)
                if (!element) {
                  return {
                    status: "rejected",
                    reason: "No DOM element is registered for the primitive target.",
                    code: "missing_element",
                  }
                }
                return executeDomPrimitiveAction(
                  element,
                  primitiveCommand.primitiveAction,
                  primitiveCommand.params
                )
              }
            : undefined,
      })
      if (
        !canApplyTurnAsyncResult({
          turnId,
          kind: "dispatch",
          generation: dispatchHandle.generation,
          allowAbortedSignal: true,
        })
      ) {
        return turnStoreRef.current.get(turnId) ?? submittableTurn
      }

      if (
        dispatchResult.validation &&
        !dispatchResult.validation.ok &&
        dispatchResult.validation.code === "confirmation_required"
      ) {
        publishPendingConfirmationTurn(turnId, command, dispatchResult)
      } else {
        publishDispatchResultTurn(turnId, dispatchResult, command)
      }

      if (dispatchResult.ok) {
        if (dispatchResult.status === "committed" || dispatchResult.status === "noop") applyFeedback(command.targetId, "success")
        bumpVersion()
      } else {
        applyFeedback(command.targetId, "error")
      }

      return turnStoreRef.current.get(turnId) ?? submittableTurn
    },
    [
      applyFeedback,
      bumpVersion,
      getSnapshot,
      publishDispatchPhaseTurn,
      publishDispatchResultTurn,
      publishPendingConfirmationTurn,
      canApplyTurnAsyncResult,
      startTurnDispatch,
    ]
  )

  const trySubmitTurn = React.useCallback(
    async (turnId: string): Promise<SubmitTurnResult> => {
      try {
        return {
          ok: true,
          turn: await submitTurn(turnId),
        }
      } catch (error) {
        return {
          ok: false,
          turn: turnStoreRef.current.get(turnId),
          error: normalizeSubmitTurnError(error, turnId),
        }
      }
    },
    [submitTurn]
  )

  const submitVoice = React.useCallback(
    async (input: VoiceInput): Promise<InteractionTurn> => {
      const turn = await resolveVoice(input)
      if (input.kind !== "final" || turn.status !== "ready") return turn

      await submitTurn(turn.id)
      return turnStoreRef.current.get(turn.id) ?? turn
    },
    [resolveVoice, submitTurn]
  )

  const submitUtterance = React.useCallback(
    async (
      text: string,
      options: InteractionSubmitOptions = {}
    ): Promise<InteractionSubmitResult> => {
      const { snapshot: resolvedSnapshot, resolution } = await resolveText(text)

      if (resolution.status === "needs_clarification") {
        return {
          snapshot: resolvedSnapshot,
          resolution,
          ok: false,
          executed: false,
          error: resolution.reason ?? "The interaction needs clarification.",
        }
      }

      const turnId = resolution.provenance?.turnId
      const turn = turnId ? turnStoreRef.current.get(turnId) : undefined
      if (resolution.status !== "resolved" || !turnId || !turn) {
        return {
          snapshot: resolvedSnapshot,
          resolution,
          ok: false,
          executed: false,
          error: resolution.reason ?? "No resolved interaction target.",
        }
      }

      try {
        const submittedTurn = await submitTurn(turnId, options)
        const dispatchResult = submittedTurn.result
        if (!dispatchResult) {
          return {
            snapshot: resolvedSnapshot,
            resolution,
            ok: false,
            executed: false,
            pendingCommand: submittedTurn.pendingCommand,
            error: "Turn submission did not produce a dispatch result.",
          }
        }

        return toInteractionSubmitResult({
          baseResult: {
            snapshot: resolvedSnapshot,
            resolution,
          },
          dispatchResult,
          pendingCommand: submittedTurn.pendingCommand,
          execution: dispatchResult.primitiveAction ? "primitive-action" : "domain-action",
          target: resolvedSnapshot.visibleObjects.find((object) => object.id === dispatchResult.targetId),
          action:
            resolution.actionId
              ? ({
                  ...(resolution.params ?? {}),
                  type: resolution.actionId,
                } as ActionPayload)
              : undefined,
        })
      } catch (error) {
        return {
          snapshot: resolvedSnapshot,
          resolution,
          ok: false,
          executed: false,
          error: isOmniError(error)
            ? error.message
            : error instanceof Error
              ? error.message
              : "Turn submission failed.",
        }
      }
    },
    [resolveText, submitTurn]
  )

  const registerNode = React.useCallback(
    (node: RegisteredNode) => {
      setNodes((current) => {
        if (!canAcceptRegistration(current.get(node.id), node, `node:${node.id}`, onRegistryError)) {
          return current
        }
        return new Map(current).set(node.id, node)
      })
      bumpVersion()
      return () => {
        setNodes((current) => {
          if (!isRegistrationOwner(current.get(node.id), node)) return current
          const next = new Map(current)
          next.delete(node.id)
          return next
        })
        bumpVersion()
      }
    },
    [bumpVersion, onRegistryError]
  )

  const registerGroup = React.useCallback(
    (group: RegisteredGroup) => {
      setGroups((current) => {
        if (!canAcceptRegistration(current.get(group.id), group, `group:${group.id}`, onRegistryError)) {
          return current
        }
        return new Map(current).set(group.id, group)
      })
      bumpVersion()
      return () => {
        setGroups((current) => {
          if (!isRegistrationOwner(current.get(group.id), group)) return current
          const next = new Map(current)
          next.delete(group.id)
          return next
        })
        bumpVersion()
      }
    },
    [bumpVersion, onRegistryError]
  )

  const registerObject = React.useCallback(
    (object: RegisteredVirtualObject) => {
      setObjects((current) => {
        if (!canAcceptRegistration(current.get(object.id), object, `object:${object.id}`, onRegistryError)) {
          return current
        }
        return new Map(current).set(object.id, object)
      })
      bumpVersion()
      return () => {
        setObjects((current) => {
          if (!isRegistrationOwner(current.get(object.id), object)) return current
          const next = new Map(current)
          next.delete(object.id)
          return next
        })
        bumpVersion()
      }
    },
    [bumpVersion, onRegistryError]
  )

  const registerManifest = React.useCallback(
    (id: string, nextManifest: AppInteractionManifest) => {
      setManifests((current) => new Map(current).set(id, nextManifest))
      bumpVersion()
      return () => {
        setManifests((current) => {
          if (current.get(id) !== nextManifest) return current
          const next = new Map(current)
          next.delete(id)
          return next
        })
        bumpVersion()
      }
    },
    [bumpVersion]
  )

  const registerPage = React.useCallback(
    (nextPage: RegisteredPage) => {
      setPage((current) =>
        canAcceptRegistration(current, nextPage, `page:${nextPage.id}`, onRegistryError)
          ? nextPage
          : current
      )
      bumpVersion()
      return () => {
        setPage((current) => (isRegistrationOwner(current, nextPage) ? undefined : current))
        bumpVersion()
      }
    },
    [bumpVersion, onRegistryError]
  )

  const registerActions = React.useCallback(
    (registration: ActionRegistration) => {
      setActions((current) => {
        if (
          !canAcceptRegistration(
            current.get(registration.namespace),
            registration,
            `actions:${registration.namespace}`,
            onRegistryError
          )
        ) {
          return current
        }
        return new Map(current).set(registration.namespace, registration)
      })
      bumpVersion()
      return () => {
        setActions((current) => {
          if (!isRegistrationOwner(current.get(registration.namespace), registration)) return current
          const next = new Map(current)
          next.delete(registration.namespace)
          return next
        })
        bumpVersion()
      }
    },
    [bumpVersion, onRegistryError]
  )

  const apiValue = React.useMemo<RuntimeApiContextValue>(
    () => ({
      operations: props.operations,
      getSnapshot,
      getActiveTurn,
      getTurn,
      resolveVoice,
      submitVoice,
      submitTurn,
      trySubmitTurn,
      confirmTurn,
      cancelTurn,
      resolveText,
      dispatchResolution,
      dispatchBatchResolutions,
      submitUtterance,
      recordEvent,
      setSemanticFocus,
      invalidateSnapshot,
      registerNode,
      registerGroup,
      registerObject,
      registerManifest,
      registerPage,
      registerActions,
      subscribeTurns,
    }),
    [
      dispatchResolution,
      dispatchBatchResolutions,
      getSnapshot,
      getActiveTurn,
      getTurn,
      resolveVoice,
      submitVoice,
      submitTurn,
      trySubmitTurn,
      confirmTurn,
      cancelTurn,
      registerActions,
      registerGroup,
      registerNode,
      registerObject,
      registerManifest,
      registerPage,
      resolveText,
      submitUtterance,
      recordEvent,
      setSemanticFocus,
      invalidateSnapshot,
      subscribeTurns,
      props.operations,
    ]
  )

  return (
    <RuntimeApiContext.Provider value={apiValue}>
      <SnapshotContext.Provider value={snapshot}>
        <LastResolutionContext.Provider value={lastResolution}>
          <div ref={rootRef} data-mm-root="">
            {children}
          </div>
        </LastResolutionContext.Provider>
      </SnapshotContext.Provider>
    </RuntimeApiContext.Provider>
  )
}

function useRuntimeApi(): RuntimeApiContextValue {
  const context = React.useContext(RuntimeApiContext)
  if (!context) {
    throw new Error("Multimodal hooks must be used inside <MultimodalProvider>.")
  }
  return context
}

export function useMultimodalRuntime(): RuntimeContextValue {
  const api = useRuntimeApi()
  const snapshot = useInteractionSnapshot()
  const lastResolution = useLastResolution()
  return React.useMemo(
    () => ({
      snapshot,
      lastResolution,
      operations: api.operations,
      getSnapshot: api.getSnapshot,
      getActiveTurn: api.getActiveTurn,
      getTurn: api.getTurn,
      resolveVoice: api.resolveVoice,
      submitVoice: api.submitVoice,
      submitTurn: api.submitTurn,
      trySubmitTurn: api.trySubmitTurn,
      confirmTurn: api.confirmTurn,
      cancelTurn: api.cancelTurn,
      resolveText: api.resolveText,
      dispatchResolution: api.dispatchResolution,
      dispatchBatchResolutions: api.dispatchBatchResolutions,
      submitUtterance: api.submitUtterance,
      recordEvent: api.recordEvent,
      setSemanticFocus: api.setSemanticFocus,
      invalidateSnapshot: api.invalidateSnapshot,
      registerNode: api.registerNode,
      registerGroup: api.registerGroup,
      registerObject: api.registerObject,
      registerManifest: api.registerManifest,
      registerPage: api.registerPage,
      registerActions: api.registerActions,
    }),
    [api, lastResolution, snapshot]
  )
}

export type UseInteractionNodeOptions = {
  id?: string
  role: string
  label?: string
  labelFrom?: "text" | "aria" | "none"
  actions?: string[]
  state?: Record<string, unknown>
  hint?: InteractionHint
}

export function useInteractionNode<TElement extends HTMLElement>(
  options: UseInteractionNodeOptions
): React.RefCallback<TElement> {
  const { registerNode } = useRuntimeApi()
  const generatedId = React.useId().replace(/:/g, "")
  const id = options.id ?? `node.${generatedId}`
  const ownerIdRef = React.useRef(createRuntimeOwnerId("node"))
  const [element, setElement] = React.useState<TElement | null>(null)
  const optionSignature = stableStringify({
    id,
    role: options.role,
    label: options.label,
    labelFrom: options.labelFrom,
    actions: options.actions,
    hint: options.hint,
    state: options.state,
  })

  React.useEffect(() => {
    if (!element) return undefined
    // 中文：把语义也写到 data-* 上，自动 DOM 抽取和外部调试工具都能读取。
    // English: Writes semantics into data-* attributes so auto extraction and external debugging can read them.
    element.dataset.mmNodeId = id
    element.dataset.mmRole = options.role
    if (options.label) element.dataset.mmLabel = options.label
    if (options.hint?.aliases?.length) element.dataset.mmAliases = options.hint.aliases.join("|")

    return registerNode({
      id,
      ownerId: ownerIdRef.current,
      role: options.role,
      label: options.label,
      labelFrom: options.labelFrom,
      actions: options.actions,
      hint: options.hint,
      state: options.state,
      element,
    })
  }, [
    element,
    id,
    optionSignature,
    registerNode,
  ])

  return React.useCallback((node: TElement | null) => setElement(node), [])
}

export type MultimodalPageProps = React.HTMLAttributes<HTMLDivElement> & {
  id: string
  title: string
  route?: string
  state?: Record<string, unknown>
}

export function MultimodalPage({ id, title, route, state, children, ...props }: MultimodalPageProps) {
  const { registerPage } = useRuntimeApi()
  const ownerIdRef = React.useRef(createRuntimeOwnerId("page"))
  const pageSignature = stableStringify({ id, title, route, state })

  React.useLayoutEffect(
    () => registerPage({ id, ownerId: ownerIdRef.current, title, route, state }),
    [id, pageSignature, registerPage, route, title]
  )

  return (
    <div data-mm-page-id={id} data-mm-label={title} {...props}>
      {children}
    </div>
  )
}

export type MultimodalGroupProps = React.HTMLAttributes<HTMLDivElement> & {
  id: string
  role: string
  label?: string
  aliases?: string[]
  entity?: EntityRef
  state?: Record<string, unknown>
  indexBy?: "visible_order"
}

export function MultimodalGroup({
  id,
  role,
  label,
  aliases,
  entity,
  state,
  indexBy,
  children,
  ...props
}: MultimodalGroupProps) {
  const { registerGroup } = useRuntimeApi()
  const ownerIdRef = React.useRef(createRuntimeOwnerId("group"))
  const [element, setElement] = React.useState<HTMLDivElement | null>(null)
  const groupSignature = stableStringify({ id, role, label, aliases, entity, state, indexBy })

  React.useEffect(() => {
    if (!element) return undefined
    // 中文：Group 自身不会执行 DOM 操作，但会成为规则/LLM 可定位的语义目标。
    // English: A group does not execute DOM actions itself, but becomes a semantic target for rules and LLMs.
    element.dataset.mmGroupId = id
    element.dataset.mmRole = role
    if (label) element.dataset.mmLabel = label
    if (aliases?.length) element.dataset.mmAliases = aliases.join("|")

    return registerGroup({
      id,
      ownerId: ownerIdRef.current,
      role,
      label,
      aliases,
      entity,
      state,
      indexBy,
      element,
    })
  }, [element, groupSignature, id, registerGroup, role, label, indexBy])

  return (
    <div ref={setElement} data-mm-group-root="" {...props}>
      {children}
    </div>
  )
}

export function useInteractionObject(object: InteractionObject): void {
  const { registerObject } = useRuntimeApi()
  const ownerIdRef = React.useRef(createRuntimeOwnerId("object"))
  const objectSignature = stableStringify(object)

  React.useEffect(
    () => registerObject({ ...object, ownerId: ownerIdRef.current }),
    [object.id, objectSignature, registerObject]
  )
}

export function useInteractionObjects(objects: InteractionObject[]): void {
  const { registerObject } = useRuntimeApi()
  const ownerIdRef = React.useRef(createRuntimeOwnerId("objects"))
  const objectsSignature = stableStringify(objects)

  React.useEffect(() => {
    const disposers = objects.map((object) =>
      registerObject({ ...object, ownerId: `${ownerIdRef.current}:${object.id}` })
    )
    return () => {
      disposers.forEach((dispose) => dispose())
    }
  }, [objectsSignature, registerObject])
}

export function useInteractionManifest(
  manifest: AppInteractionManifest,
  id = "app"
): void {
  const { registerManifest } = useRuntimeApi()
  const manifestSignature = stableStringify(manifest)

  React.useEffect(
    () => registerManifest(id, manifest),
    [id, manifestSignature, registerManifest]
  )
}

export type UseInteractionActionsOptions<TAction extends ActionPayload = ActionPayload> = {
  namespace: string
  actions: Record<string, DomainActionSpec<TAction>>
  execute?: ActionExecutor<TAction>
}

// The signature tracks callback presence but ignores identity. Read current closures
// at invocation so a permission change does not require rebuilding the registry on every render.
function bindActionCallbacks(spec: DomainActionSpec, current: () => DomainActionSpec | undefined): DomainActionSpec {
  return {
    ...spec,
    authorize: spec.authorize ? context => current()?.authorize?.(context) ?? false : undefined,
    availableWhen: spec.availableWhen ? context => current()?.availableWhen?.(context) ?? false : undefined,
    execute: spec.execute ? (action, context) => {
      const execute = current()?.execute
      if (!execute) return { status: "rejected", reason: "Action is no longer registered." }
      return execute(action, context)
    } : undefined,
    paramsFrom: typeof spec.paramsFrom === "function" ? context => {
      const map = current()?.paramsFrom
      return typeof map === "function" ? map(context) : {}
    } : spec.paramsFrom,
    paramsSchema: spec.paramsSchema ? {
      safeParse(value) {
        const schema = current()?.paramsSchema
        return schema ? safeParseRuntimeSchema(schema, value) : { success: false, error: "Missing schema" }
      },
    } : undefined,
    conflictKey: typeof spec.conflictKey === "function" ? context => {
      const key = current()?.conflictKey
      return typeof key === "function" ? key(context) : key
    } : spec.conflictKey,
    postcondition: spec.postcondition ? context => current()?.postcondition?.(context) ?? false : undefined,
  }
}

export function useInteractionActions<TAction extends ActionPayload = ActionPayload>(
  options: UseInteractionActionsOptions<TAction>
): void {
  const { registerActions } = useRuntimeApi()
  const ownerIdRef = React.useRef(createRuntimeOwnerId("actions"))
  const latest = React.useRef(options)
  latest.current = options
  const stableExecute = React.useCallback<ActionExecutor>(
    // 中文：保持 executor 引用稳定，避免仅因闭包变化反复注册 action。
    // English: Keeps the executor reference stable so actions are not re-registered just because closures changed.
    (action, context) => latest.current.execute?.(action as TAction, context),
    []
  )
  const actionSignature = stableStringify({
    namespace: options.namespace,
    actions: options.actions,
    hasExecutor: Boolean(options.execute),
  })

  React.useEffect(
    () =>
      registerActions({
        namespace: options.namespace,
        ownerId: ownerIdRef.current,
        actions: Object.fromEntries(Object.entries(options.actions).map(([id, spec]) => [
          id, bindActionCallbacks(spec as DomainActionSpec, () => latest.current.actions[id] as DomainActionSpec | undefined),
        ])),
        execute: options.execute ? stableExecute : undefined,
      }),
    [actionSignature, options.namespace, registerActions, stableExecute]
  )
}

export type UseActionExecutorOptions<TParams extends Record<string, unknown>> = {
  signalSupport?: boolean
  conflictKey?: (input: {
    params: TParams
    target: InteractionObject
    command: CommandEnvelope
  }) => string | undefined
  postcondition?: DomainActionSpec["postcondition"]
}

export function useActionExecutor<TParams extends Record<string, unknown>>(
  action: ActionDefinition<TParams>,
  executor: (
    params: TParams,
    context: ActionContext & { signal?: AbortSignal }
  ) => ActionExecutionResult | Promise<ActionExecutionResult>,
  options: UseActionExecutorOptions<TParams> = {}
): void {
  const actionId = action.id
  const executorRef = React.useRef(executor)
  executorRef.current = executor
  const optionsRef = React.useRef(options)
  optionsRef.current = options

  const actions = React.useMemo<Record<string, DomainActionSpec>>(
    () => ({
      [actionId]: {
        ...action,
        modelCallable: action.modelCallable ?? false,
        voiceCallable: action.voiceCallable ?? true,
        stalePolicy: action.stalePolicy ?? { mode: "strict" },
        conflictKey: options.conflictKey
          ? (context) => {
              const command = context.command
              if (!command) return `${actionId}:${context.target.id}`
              return optionsRef.current.conflictKey?.({
                params: command.params as TParams,
                target: context.target,
                command,
              })
            }
          : action.conflictKey,
        postcondition: options.postcondition ?? action.postcondition,
        execute: (payload, context) =>
          executorRef.current(stripActionType(payload) as TParams, {
            ...context,
            signal: optionsRef.current.signalSupport ? context.signal : undefined,
          }),
      },
    }),
    [action, actionId, options.conflictKey, options.postcondition, options.signalSupport]
  )

  useInteractionActions({
    namespace: actionId,
    actions,
  })
}

export type CommandInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "onSubmit"
> & {
  onSubmit?: (text: string) => void | Promise<void>
}

export const CommandInput = React.forwardRef<HTMLInputElement, CommandInputProps>(
  ({ onSubmit, onKeyDown, ...props }, ref) => {
    const submitUtterance = useSubmitUtterance()
    const [value, setValue] = React.useState("")
    const revision = React.useRef(0)
    const submitting = React.useRef<{ revision: number; text: string } | null>(null)

    return (
      <input
        data-mm-ignore="true"
        {...props}
        ref={ref}
        value={typeof props.value === "string" ? props.value : value}
        onChange={(event) => {
          revision.current += 1
          setValue(event.currentTarget.value)
          props.onChange?.(event)
        }}
        onKeyDown={async (event) => {
          onKeyDown?.(event)
          if (event.defaultPrevented || event.key !== "Enter") return
          // Enter may commit an IME candidate, including at composition boundaries.
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          const text = event.currentTarget.value.trim()
          if (!text) return
          event.preventDefault()
          if (event.repeat || (submitting.current?.revision === revision.current &&
              submitting.current.text === text)) return
          const request = { revision: revision.current, text }
          submitting.current = request
          try {
            if (onSubmit) await onSubmit(text)
            else await submitUtterance(text)
            if (typeof props.value !== "string" && revision.current === request.revision) setValue("")
          } finally {
            if (submitting.current === request) submitting.current = null
          }
        }}
      />
    )
  }
)
CommandInput.displayName = "CommandInput"

export function useInteractionHint(hint: InteractionHint): Record<string, string> {
  return {
    ...(hint.aliases?.length ? { "data-mm-aliases": hint.aliases.join("|") } : {}),
    ...(hint.fallbackLabel ? { "data-mm-label": hint.fallbackLabel } : {}),
  }
}

export function useInteractionSnapshot(): InteractionSnapshot {
  useRuntimeApi()
  return React.useContext(SnapshotContext)
}

export function useLastResolution(): ResolvedInteraction | undefined {
  useRuntimeApi()
  return React.useContext(LastResolutionContext)
}

export function useInteractionApi(): InteractionApi {
  const api = useRuntimeApi()
  const snapshot = useInteractionSnapshot()
  const lastResolution = useLastResolution()

  return React.useMemo(
    () => ({
      operations: api.operations,
      snapshot,
      lastResolution,
      getSnapshot: api.getSnapshot,
      getActiveTurn: api.getActiveTurn,
      getTurn: api.getTurn,
      resolveVoice: api.resolveVoice,
      submitVoice: api.submitVoice,
      submitTurn: api.submitTurn,
      trySubmitTurn: api.trySubmitTurn,
      confirmTurn: api.confirmTurn,
      cancelTurn: api.cancelTurn,
      resolveText: api.resolveText,
      dispatchResolution: api.dispatchResolution,
      dispatchBatchResolutions: api.dispatchBatchResolutions,
      submitUtterance: api.submitUtterance,
      recordEvent: api.recordEvent,
      setSemanticFocus: api.setSemanticFocus,
      invalidateSnapshot: api.invalidateSnapshot,
    }),
    [api, lastResolution, snapshot]
  )
}

export function useActiveInteractionTurn(): InteractionTurn | undefined {
  const { getActiveTurn, subscribeTurns } = useRuntimeApi()
  return React.useSyncExternalStore(subscribeTurns, getActiveTurn, getActiveTurn)
}

export function useInteractionTurn(turnId: string | undefined): InteractionTurn | undefined {
  const { getTurn, subscribeTurns } = useRuntimeApi()
  const getSnapshot = React.useCallback(
    () => (turnId ? getTurn(turnId) : undefined),
    [getTurn, turnId]
  )
  return React.useSyncExternalStore(subscribeTurns, getSnapshot, getSnapshot)
}

export function useInteractionTrace(turnId: string | undefined): InteractionTrace | undefined {
  const turn = useInteractionTurn(turnId)
  return React.useMemo(() => (turn ? createInteractionTrace(turn) : undefined), [turn])
}

export function useSubmitUtterance(): (
  text: string,
  options?: InteractionSubmitOptions
) => Promise<InteractionSubmitResult> {
  return useRuntimeApi().submitUtterance
}
