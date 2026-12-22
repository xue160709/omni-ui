import { needsConfirmation } from "./confirmation"
import { redactInteractionState, redactObjectState, redactText } from "./redaction"
import type {
  ActionAttachTarget,
  ExecuteScope,
  InteractionObject,
  RegisteredActionSpec,
  RiskLevel,
} from "./types"

// 中文：默认导航 action 由库提供，应用只需要注册路由和执行函数。
// English: The default navigation action is provided by the library; apps only register routes and executors.
export const NAVIGATION_GOTO_ACTION_ID = "navigation.goto"
export const NAVIGATION_BACK_ACTION_ID = "navigation.back"
export const NAVIGATION_FORWARD_ACTION_ID = "navigation.forward"

export type AppManifestRoute<TRoute = unknown> = {
  id: string
  label: string
  path?: string
  route?: TRoute
  aliases?: string[]
  active?: boolean
  state?: Record<string, unknown>
  actionId?: string
}

export type AppManifestAction = {
  id: string
  namespace?: string
  label?: string
  aliases?: string[]
  attachTo?: ActionAttachTarget
  executeScope: ExecuteScope
  risk?: RiskLevel
  requiresConfirmation?: boolean
}

export type AppInteractionManifest = {
  routes?: AppManifestRoute[]
  actions?: AppManifestAction[]
  objects?: InteractionObject[]
}

export type LlmManifestRoute = {
  id: string
  label: string
  path?: string
  aliases?: string[]
  active?: boolean
  state?: Record<string, unknown>
  actionId: string
}

export type LlmManifestAction = AppManifestAction

export type LlmInteractionManifest = {
  routes: LlmManifestRoute[]
  actions: LlmManifestAction[]
  objects: Array<Pick<InteractionObject, "id" | "type" | "role" | "label" | "aliases" | "state" | "actions">>
}

export function defineInteractionManifest<TManifest extends AppInteractionManifest>(
  manifest: TManifest
): TManifest {
  return manifest
}

// 中文：按 id 合并多个 manifest，后注册的条目覆盖同 id 的旧条目。
// English: Merges manifests by id, letting later entries replace earlier entries with the same id.
export function mergeInteractionManifests(
  ...manifests: Array<AppInteractionManifest | undefined>
): AppInteractionManifest | undefined {
  const routes = new Map<string, AppManifestRoute>()
  const actions = new Map<string, AppManifestAction>()
  const objects = new Map<string, InteractionObject>()

  manifests.forEach((manifest) => {
    manifest?.routes?.forEach((route) => routes.set(route.id, route))
    manifest?.actions?.forEach((action) => actions.set(action.id, action))
    manifest?.objects?.forEach((object) => objects.set(object.id, object))
  })

  if (!routes.size && !actions.size && !objects.size) return undefined

  return {
    routes: Array.from(routes.values()),
    actions: Array.from(actions.values()),
    objects: Array.from(objects.values()),
  }
}

// 中文：把 manifest 里的跨页面能力转成可见对象，让规则解析器和 LLM 能像查 UI 一样查路由。
// English: Converts cross-page manifest capabilities into objects so rules and LLMs can search routes like UI targets.
export function createManifestObjects(manifest?: AppInteractionManifest): InteractionObject[] {
  if (!manifest) return []

  const routeObjects = (manifest.routes ?? []).map<InteractionObject>((route) => ({
    id: route.id,
    type: "composite",
    role: "route",
    label: route.label,
    aliases: route.aliases,
    source: "manifest_route",
    state: {
      routeId: route.id,
      path: route.path,
      active: route.active,
      ...(route.state ?? {}),
    },
    actions: [route.actionId ?? NAVIGATION_GOTO_ACTION_ID],
  }))

  return [...routeObjects, ...(manifest.objects ?? [])]
}

// 中文：把运行时注册的 action spec 降级为 manifest action，只保留可公开给解析器的元数据。
// English: Downgrades registered action specs into manifest actions, keeping only resolver-facing metadata.
export function actionSpecToManifestAction(spec: RegisteredActionSpec): AppManifestAction {
  return {
    id: spec.id,
    namespace: spec.namespace,
    attachTo: spec.attachTo,
    executeScope: spec.executeScope,
    risk: spec.risk,
    requiresConfirmation: needsConfirmation(spec),
  }
}

// 中文：为 LLM 生成精简 manifest，上下文只包含稳定、可 JSON 化、可执行决策需要的信息。
// English: Builds a compact LLM manifest with stable, JSON-safe fields needed for execution decisions.
export function createLlmManifestContext(
  manifest?: AppInteractionManifest,
  isActionAllowed: (id: string) => boolean = () => true
): LlmInteractionManifest | undefined {
  if (!manifest) return undefined

  return {
    routes: (manifest.routes ?? [])
      .filter(route => isActionAllowed(route.actionId ?? NAVIGATION_GOTO_ACTION_ID))
      .map(route => ({
        id: route.id,
        label: redactText(route.label),
        path: redactText(route.path),
        aliases: route.aliases?.map(alias => redactText(alias)),
        active: route.active,
        state: redactInteractionState(route.state),
        actionId: route.actionId ?? NAVIGATION_GOTO_ACTION_ID,
      })),
    actions: (manifest.actions ?? [])
      .filter(action => isActionAllowed(action.id))
      .map(action => ({
        id: action.id,
        namespace: action.namespace,
        label: redactText(action.label),
        aliases: action.aliases?.map(alias => redactText(alias)),
        attachTo: action.attachTo,
        executeScope: action.executeScope,
        risk: action.risk,
        requiresConfirmation: action.requiresConfirmation,
      })),
    objects: (manifest.objects ?? []).map(object => ({
      id: object.id,
      type: object.type,
      role: object.role,
      label: redactText(object.label),
      aliases: object.aliases?.map(alias => redactText(alias)),
      state: redactObjectState(object),
      actions: object.actions?.filter(isActionAllowed),
    })),
  }
}
