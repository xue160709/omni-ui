import type {
  ActionExecutionResult,
  InteractionHint,
  InteractionObject,
  PrimitiveAction,
  PrimitiveActionId,
} from "@xue160709/omni-ui-core/advanced"
import { normalizePrimitiveAction, normalizePrimitiveActions } from "@xue160709/omni-ui-core/advanced"

let domNodeCounter = 0

export type ExtractedDomNode = {
  object: InteractionObject
  element: HTMLElement
}

export type DomExtractionCache = {
  root: HTMLElement
  elements: Set<HTMLElement>
}

export type ExtractDomNodesOptions = {
  cache?: DomExtractionCache
  dirtyRoots?: Iterable<HTMLElement>
}

const interactiveSelector = [
  "button",
  "input",
  "textarea",
  "select",
  "a[href]",
  "[role]",
  "[aria-label]",
  "[data-mm-role]",
].join(",")

export function createDomExtractionCache(root: HTMLElement): DomExtractionCache {
  return {
    root,
    elements: new Set(),
  }
}

// 中文：从 Provider 根节点内自动抽取可交互 DOM，跳过显式注册过的节点以避免重复对象。
// English: Extracts interactive DOM under the provider root, skipping explicitly registered nodes to avoid duplicate objects.
export function extractDomNodes(
  root: HTMLElement,
  options: ExtractDomNodesOptions = {}
): ExtractedDomNode[] {
  const cache = options.cache
  if (!cache) return fullExtractDomNodes(root)

  if (cache.root !== root) {
    cache.root = root
    cache.elements.clear()
  }

  const dirtyRoots = Array.from(options.dirtyRoots ?? [])
  if (cache.elements.size === 0 && dirtyRoots.length === 0) {
    replaceCacheElements(cache, fullCandidateElements(root))
  } else if (dirtyRoots.length > 0) {
    applyDirtyDomRoots(root, cache, dirtyRoots)
  } else {
    pruneDetachedCacheElements(root, cache)
  }

  return materializeCachedDomNodes(root, cache)
}

function fullExtractDomNodes(root: HTMLElement): ExtractedDomNode[] {
  return fullCandidateElements(root).map(extractDomElement)
}

function fullCandidateElements(root: HTMLElement): HTMLElement[] {
  // A scan is synchronous. Never reuse style data in later snapshots or dispatch checks.
  const styles = new Map<HTMLElement, CSSStyleDeclaration>()
  return collectCandidateElements(root).filter(element => checkVisibility(element, styles))
}

function applyDirtyDomRoots(
  root: HTMLElement,
  cache: DomExtractionCache,
  dirtyRoots: HTMLElement[]
): void {
  const uniqueDirtyRoots = [...new Set(dirtyRoots)]
  pruneDetachedCacheElements(root, cache)

  cache.elements.forEach((element) => {
    if (uniqueDirtyRoots.some((dirtyRoot) => dirtyRoot === element || dirtyRoot.contains(element))) {
      cache.elements.delete(element)
    }
  })

  uniqueDirtyRoots.forEach((dirtyRoot) => {
    if (!root.contains(dirtyRoot) && dirtyRoot !== root) return
    fullCandidateElements(dirtyRoot).forEach((element) => {
      if (root.contains(element)) cache.elements.add(element)
    })
  })
}

function collectCandidateElements(root: HTMLElement): HTMLElement[] {
  const elements = root.matches(interactiveSelector) ? [root] : []
  elements.push(...Array.from(root.querySelectorAll<HTMLElement>(interactiveSelector)))
  return elements.filter(isDomExtractionCandidate)
}

function isDomExtractionCandidate(element: HTMLElement): boolean {
  return !element.closest("[data-mm-ignore='true']") &&
    !element.dataset.mmNodeId && !element.hasAttribute("data-mm-group-root")
}

function replaceCacheElements(
  cache: DomExtractionCache,
  elements: HTMLElement[]
): void {
  cache.elements.clear()
  elements.forEach((element) => cache.elements.add(element))
}

function pruneDetachedCacheElements(root: HTMLElement, cache: DomExtractionCache): void {
  cache.elements.forEach((element) => {
    if (!root.contains(element) || !isDomExtractionCandidate(element)) {
      cache.elements.delete(element)
    }
  })
}

function materializeCachedDomNodes(
  root: HTMLElement,
  cache: DomExtractionCache
): ExtractedDomNode[] {
  return Array.from(cache.elements)
    .filter((element) => root.contains(element))
    .filter(isDomExtractionCandidate)
    .sort((a, b) => a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
    .map(extractDomElement)
}

function extractDomElement(element: HTMLElement): ExtractedDomNode {
  const role = inferRole(element)
  const id = ensureDomId(element, role)
  const label = getElementLabel(element)
  const state = getElementState(element)

  return {
    element,
    object: {
      id,
      type: "raw",
      role,
      label,
      aliases: getAliases(element),
      state,
      primitiveActions: inferPrimitiveActions(role, element),
      source: "dom",
    },
  }
}

// 中文：标签来源按显式 data/ARIA、labelledby、表单 label、placeholder、文本内容依次兜底。
// English: Label lookup falls back through explicit data/ARIA, labelledby, form label, placeholder, and visible text.
export function getElementLabel(element: HTMLElement): string | undefined {
  const explicit = element.dataset.mmLabel ?? element.getAttribute("aria-label")
  if (explicit?.trim()) return explicit.trim()
  // DOM text may contain initial textarea values, select options or a private descendant.
  if (isSensitiveElement(element)) return undefined

  const labelledBy = element.getAttribute("aria-labelledby")
  if (labelledBy) {
    const label = labelledBy
      .split(/\s+/)
      .map((id) => getPublicElementText(element.ownerDocument.getElementById(id)))
      .filter(Boolean)
      .join(" ")
    if (label) return label
  }

  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const label = findAssociatedLabel(element)
    if (label) return label
    return element.placeholder || undefined
  }

  return getPublicElementText(element)
}

/** A wrapping label or a form message must not copy a field's initial value or options. */
export function getPublicElementText(element: HTMLElement | null | undefined): string | undefined {
  if (!element || isSensitiveElement(element) || element.matches(privateTextSelector)) return undefined
  const read = (node: Node): string => {
    if (node instanceof Element && node.matches(privateTextSelector)) return ""
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ""
    return Array.from(node.childNodes, read).join("")
  }
  const raw = element.querySelector(privateTextSelector) ? read(element) : element.textContent
  const text = raw?.replace(/\s+/g, " ").trim()
  return text || undefined
}

// 中文：primitiveActions 表示无需业务 executor 也能安全尝试的基础 DOM 操作。
// English: primitiveActions are basic DOM operations that can be attempted without a domain executor.
export function inferPrimitiveActions(role: string, element?: HTMLElement): PrimitiveActionId[] {
  if (role === "button" || role === "link") return ["press"]
  if (role === "switch") return ["check", "uncheck", "toggle"]
  if (role === "checkbox") return ["check", "uncheck", "toggle"]
  if (role === "radio") return ["check", "press"]
  if (role === "radiogroup" || role === "toggle_group") return ["selectByLabel", "selectByIndex"]
  if (role === "slider") return ["setValue", "increase", "decrease"]
  if (role === "textbox") return ["focus", "setText", "appendText", "clear"]
  if (role === "tab") return ["press"]
  if (role === "select" || role === "combobox") return ["open", "selectByLabel", "selectByIndex"]
  if (role === "context_menu_trigger") return ["open"]
  if (role === "menuitemcheckbox") return ["toggle", "press"]
  if (role === "menuitemradio") return ["check", "press"]
  if (role === "option" || role === "menuitem") return ["press"]
  if (element instanceof HTMLSelectElement) return ["selectByLabel", "selectByIndex"]
  return []
}

// 中文：把 DOM/ARIA 的当前状态转换成 snapshot 可序列化状态，供规则和模型判断可用性。
// English: Converts current DOM/ARIA state into JSON-friendly snapshot state for rules and models.
export function getElementState(element: HTMLElement): Record<string, unknown> {
  const state: Record<string, unknown> = {
    enabled: !isDisabled(element),
  }
  if (isSensitiveElement(element)) return state

  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    state.hasValue = element.value.length > 0
    state.length = element.value.length
    state.inputType = element instanceof HTMLInputElement ? element.type : "textarea"
    state.required = element.required
    state.invalid = !element.validity.valid
    if (element.dataset.mmExposure === "value") {
      state.value = element.value
    }
  }

  if (element instanceof HTMLInputElement && element.type === "checkbox") {
    state.checked = element.checked
  }

  if (element.getAttribute("aria-checked") != null) {
    state.checked = element.getAttribute("aria-checked") === "true"
  }

  if (element.getAttribute("aria-selected") != null) {
    state.selected = element.getAttribute("aria-selected") === "true"
  }

  if (element.getAttribute("aria-pressed") != null) {
    state.pressed = element.getAttribute("aria-pressed") === "true"
  }

  if (element.getAttribute("aria-expanded") != null) {
    state.expanded = element.getAttribute("aria-expanded") === "true"
  }

  if (element.getAttribute("aria-valuenow") != null) {
    state.value = Number(element.getAttribute("aria-valuenow"))
  }

  if (element.getAttribute("aria-valuemin") != null) {
    state.min = Number(element.getAttribute("aria-valuemin"))
  }

  if (element.getAttribute("aria-valuemax") != null) {
    state.max = Number(element.getAttribute("aria-valuemax"))
  }

  if (element instanceof HTMLSelectElement) {
    state.value = element.value
    state.options = Array.from(element.options).map((option) => ({
      label: option.label,
      value: option.value,
      selected: option.selected,
    }))
  }

  return state
}

// 中文：优先尊重 data-mm-role 和 ARIA role，再按原生元素推断语义角色。
// English: Respects data-mm-role and ARIA role first, then infers semantics from native elements.
export function inferRole(element: HTMLElement): string {
  const role = element.dataset.mmRole ?? element.getAttribute("role")
  if (role) return role

  if (element instanceof HTMLButtonElement) return "button"
  if (element instanceof HTMLAnchorElement) return "link"
  if (element instanceof HTMLTextAreaElement) return "textbox"
  if (element instanceof HTMLInputElement) {
    if (element.type === "checkbox") return "checkbox"
    if (element.type === "radio") return "radio"
    if (element.type === "range") return "slider"
    return "textbox"
  }
  if (element instanceof HTMLSelectElement) return "select"

  return "generic"
}

// 中文：执行 primitive 时尽量触发真实 DOM 事件，让 React/shadcn 的状态更新路径保持一致。
// English: Primitive execution dispatches real DOM events where possible so React/shadcn state updates stay on their normal path.
export function applyPrimitiveAction(
  element: HTMLElement,
  action: PrimitiveAction,
  params?: Record<string, unknown>
): ActionExecutionResult {
  const normalizedAction = normalizePrimitiveAction(action)
  if (isDisabled(element)) {
    return { status: "rejected", reason: "Primitive target is disabled or inert.", code: "target_disabled" }
  }
  if (!isElementVisible(element)) {
    return { status: "rejected", reason: "Primitive target is hidden.", code: "target_hidden" }
  }

  if (normalizedAction === "focus") {
    const before = element.ownerDocument.activeElement
    element.focus()
    return before === element ? { status: "noop", reason: "Element already focused." } : { status: "changed" }
  }

  if (["setText", "appendText", "clear", "setValue", "increase", "decrease"].includes(normalizedAction) &&
      (element.getAttribute("aria-readonly") === "true" ||
        ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && element.readOnly))) {
    return { status: "rejected", reason: "Primitive target is read-only.", code: "target_readonly" }
  }

  if (normalizedAction === "setText" && "value" in element) {
    if (params?.value == null) return { status: "rejected", reason: "Missing text value.", code: "invalid_params" }
    const target = element as HTMLInputElement | HTMLTextAreaElement
    const nextValue = String(params?.value ?? "")
    if (target.value === nextValue) return { status: "noop", reason: "Text already has the requested value." }
    setNativeValue(target, nextValue)
    element.dispatchEvent(new Event("input", { bubbles: true }))
    element.dispatchEvent(new Event("change", { bubbles: true }))
    return target.value === nextValue
      ? { status: "changed", data: { length: nextValue.length } }
      : { status: "rejected", reason: "Text value did not update.", code: "value_not_applied" }
  }

  if (normalizedAction === "appendText" && "value" in element) {
    const target = element as HTMLInputElement | HTMLTextAreaElement
    const append = String(params?.value ?? params?.text ?? "")
    if (!append) return { status: "noop", reason: "No text was provided." }
    setNativeValue(target, `${target.value}${append}`)
    element.dispatchEvent(new Event("input", { bubbles: true }))
    element.dispatchEvent(new Event("change", { bubbles: true }))
    return { status: "changed", data: { length: target.value.length } }
  }

  if (normalizedAction === "clear" && "value" in element) {
    const target = element as HTMLInputElement | HTMLTextAreaElement
    if (!target.value) return { status: "noop", reason: "Text is already empty." }
    setNativeValue(target, "")
    element.dispatchEvent(new Event("input", { bubbles: true }))
    element.dispatchEvent(new Event("change", { bubbles: true }))
    return target.value === ""
      ? { status: "changed" }
      : { status: "rejected", reason: "Text value did not clear.", code: "value_not_applied" }
  }

  if (element instanceof HTMLSelectElement &&
      (normalizedAction === "selectByLabel" || normalizedAction === "selectByIndex")) {
    const options = Array.from(element.options).filter(item =>
      !item.closest("[hidden], [aria-hidden='true']") && item.style.display !== "none"
    )
    let option: HTMLOptionElement | undefined
    if (normalizedAction === "selectByIndex") {
      const input = params?.index
      const index = typeof input === "string" && /^\d+$/.test(input) ? Number(input) : input
      if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 1) {
        return { status: "rejected", reason: "Expected a positive option index.", code: "invalid_params" }
      }
      option = options[index - 1]
    } else {
      const label = String(params?.label ?? params?.value ?? "").trim()
      const matches = options.filter(item => label &&
        (item.label.trim() === label || item.textContent?.trim() === label || item.value === label)
      )
      if (matches.length > 1) {
        return { status: "rejected", reason: "Multiple options match.", code: "ambiguous" }
      }
      option = matches[0]
    }
    if (!option) return { status: "rejected", reason: "No matching option.", code: "option_not_found" }
    if (isDisabled(option) || option.closest("optgroup[disabled]")) {
      return { status: "rejected", reason: "Option is disabled.", code: "target_disabled" }
    }
    if (option.selected) return { status: "noop", reason: "Option is already selected." }
    option.selected = true
    element.dispatchEvent(new Event("change", { bubbles: true }))
    return { status: "changed", data: { value: option.value } }
  }

  if (normalizedAction === "setValue" && isSliderLike(element)) {
    return setSliderValue(element, Number(params?.value))
  }

  if (normalizedAction === "increase" && isSliderLike(element)) {
    return stepSliderValue(element, 1)
  }

  if (normalizedAction === "decrease" && isSliderLike(element)) {
    return stepSliderValue(element, -1)
  }

  if (normalizedAction === "check") {
    return applyCheckedPrimitive(element, true)
  }

  if (normalizedAction === "uncheck") {
    return applyCheckedPrimitive(element, false)
  }

  if (
    [
      "press",
      "toggle",
      "open",
      "close",
    ].includes(normalizedAction)
  ) {
    element.click()
    return { status: "changed" }
  }

  return { status: "unsupported", reason: `Primitive action "${normalizedAction}" is not supported by the DOM executor.` }
}

export function normalizeDomPrimitiveActions(
  actions: ReadonlyArray<PrimitiveAction | string> | undefined
): PrimitiveActionId[] | undefined {
  return normalizePrimitiveActions(actions)
}

function applyCheckedPrimitive(element: HTMLElement, checked: boolean): ActionExecutionResult {
  const current = readCheckedState(element)
  if (current === checked) {
    return {
      status: "noop",
      reason: checked ? "Control is already checked." : "Control is already unchecked.",
    }
  }

  if (current === undefined) {
    return {
      status: "unsupported",
      reason: "Primitive check/uncheck requires a checkbox, radio, switch, or aria-checked target.",
    }
  }

  element.click()
  const next = readCheckedState(element)
  return next === checked
    ? { status: "changed" }
    : {
        status: "unverified",
        reason: "Checked state could not be verified after click.",
      }
}

function readCheckedState(element: HTMLElement): boolean | undefined {
  if (element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio")) {
    return element.checked
  }

  const checked = element.getAttribute("aria-checked")
  if (checked === "true") return true
  if (checked === "false") return false
  return undefined
}

// 中文：可见性判断覆盖 hidden/aria-hidden、关闭 details、透明、零尺寸和视口外元素，避免快照暴露不可操作目标。
// English: Visibility checks cover hidden/aria-hidden, closed details, transparency, zero-size boxes, and off-viewport targets.
export function isElementVisible(element: HTMLElement): boolean {
  return checkVisibility(element)
}

function checkVisibility(
  element: HTMLElement,
  styles?: Map<HTMLElement, CSSStyleDeclaration>
): boolean {
  if (element.hidden || element.getAttribute("aria-hidden") === "true") return false
  if (element.closest("[hidden], [aria-hidden='true'], [data-mm-ignore='true']")) return false

  const closedDetails = element.closest("details:not([open])")
  if (closedDetails) {
    const visibleSummary = element.closest("summary")
    if (!visibleSummary || visibleSummary.parentElement !== closedDetails) return false
  }

  const view = element.ownerDocument.defaultView
  if (view) {
    for (let current: HTMLElement | null = element; current; current = current.parentElement) {
      let style = styles?.get(current)
      if (!style) {
        style = view.getComputedStyle(current)
        styles?.set(current, style)
      }
      const opacity = style.opacity.trim()
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse" ||
        (opacity !== "" && Number(opacity) === 0)
      ) {
        return false
      }
      if (current === element && hasExplicitZeroSize(style)) return false
    }

    if (isOutsideViewport(element.getBoundingClientRect(), view)) return false
  }

  return true
}

export function hintToAliases(hint?: InteractionHint): string[] | undefined {
  return hint?.aliases?.length ? hint.aliases : undefined
}

function ensureDomId(element: HTMLElement, role: string): string {
  if (!element.dataset.mmDomId) {
    element.dataset.mmDomId = `dom.${role}.${++domNodeCounter}`
  }
  return element.dataset.mmDomId
}

function getAliases(element: HTMLElement): string[] | undefined {
  const aliases = element.dataset.mmAliases
  return aliases ? aliases.split("|").filter(Boolean) : undefined
}

export function isDisabled(element: HTMLElement): boolean {
  return element.matches(":disabled") || Boolean(element.closest("[inert], [aria-disabled='true']"))
}

const sensitiveSelector = '[data-mm-sensitive], [data-mm-exposure="none"], [data-mm-exposure="hidden"]'
const privateTextSelector = sensitiveSelector + ', input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])'

export function isSensitiveElement(element: HTMLElement): boolean {
  const autocomplete = element.getAttribute("autocomplete") ?? ""
  const name = `${element.getAttribute("name") ?? ""} ${element.id ?? ""}`
  return Boolean(
    element.closest(sensitiveSelector) ||
      element instanceof HTMLInputElement &&
        ["password", "hidden", "file"].includes(element.type) ||
      /one-time-code|current-password|new-password|cc-/i.test(autocomplete) ||
      /password|passcode|otp|token|api[_-]?key|secret|card|cvv/i.test(name)
  )
}

function hasExplicitZeroSize(style: CSSStyleDeclaration): boolean {
  const width = parseCssPixels(style.width)
  const height = parseCssPixels(style.height)
  return width === 0 && height === 0
}

function parseCssPixels(value: string): number | undefined {
  if (!value.endsWith("px")) return undefined
  const parsed = Number(value.slice(0, -2))
  return Number.isFinite(parsed) ? parsed : undefined
}

function isOutsideViewport(rect: DOMRect, view: Window): boolean {
  if (rect.width === 0 && rect.height === 0 && rect.left === 0 && rect.top === 0) return false
  const width = view.innerWidth || view.document.documentElement.clientWidth
  const height = view.innerHeight || view.document.documentElement.clientHeight
  return rect.right <= 0 || rect.bottom <= 0 || rect.left >= width || rect.top >= height
}

function setNativeValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string
): void {
  const prototype = Object.getPrototypeOf(element) as HTMLInputElement | HTMLTextAreaElement
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value")
  if (descriptor?.set) {
    descriptor.set.call(element, value)
    return
  }
  element.value = value
}

function isSliderLike(element: HTMLElement): boolean {
  return (
    element instanceof HTMLInputElement && element.type === "range" ||
    element.getAttribute("role") === "slider"
  )
}

function setSliderValue(element: HTMLElement, value: number): ActionExecutionResult {
  if (!Number.isFinite(value)) return { status: "rejected", reason: "Slider value must be a finite number.", code: "invalid_value" }
  const { min, max } = getSliderRange(element)
  const clamped = Math.max(min, Math.min(max, value))
  const before = getSliderValue(element)
  if (before === clamped) return { status: "noop", reason: "Slider is already at the requested value." }
  writeSliderValue(element, clamped)
  return getSliderValue(element) === clamped
    ? { status: "changed", data: { value: clamped } }
    : { status: "rejected", reason: "Slider value did not update.", code: "value_not_applied" }
}

function stepSliderValue(element: HTMLElement, direction: 1 | -1): ActionExecutionResult {
  const { min, max, step } = getSliderRange(element)
  const before = getSliderValue(element)
  const next = Math.max(min, Math.min(max, before + direction * step))
  if (next === before) return { status: "noop", reason: "Slider is already at its boundary." }
  writeSliderValue(element, next)
  return { status: "changed", data: { value: next } }
}

function getSliderRange(element: HTMLElement): { min: number; max: number; step: number } {
  const min = Number(
    element instanceof HTMLInputElement ? element.min || 0 : element.getAttribute("aria-valuemin") ?? 0
  )
  const max = Number(
    element instanceof HTMLInputElement ? element.max || 100 : element.getAttribute("aria-valuemax") ?? 100
  )
  const step = Number(
    element instanceof HTMLInputElement ? element.step || 1 : element.getAttribute("data-mm-step") ?? 1
  )
  return {
    min: Number.isFinite(min) ? min : 0,
    max: Number.isFinite(max) ? max : 100,
    step: Number.isFinite(step) && step > 0 ? step : 1,
  }
}

function getSliderValue(element: HTMLElement): number {
  const value = Number(
    element instanceof HTMLInputElement ? element.value : element.getAttribute("aria-valuenow")
  )
  return Number.isFinite(value) ? value : 0
}

function writeSliderValue(element: HTMLElement, value: number): void {
  if (element instanceof HTMLInputElement) {
    setNativeValue(element, String(value))
    element.dispatchEvent(new Event("input", { bubbles: true }))
    element.dispatchEvent(new Event("change", { bubbles: true }))
    return
  }

  element.setAttribute("aria-valuenow", String(value))
  element.dispatchEvent(new Event("input", { bubbles: true }))
  element.dispatchEvent(new Event("change", { bubbles: true }))
}

function findAssociatedLabel(element: HTMLInputElement | HTMLTextAreaElement): string | undefined {
  // Native associations handle quoted IDs, duplicate IDs and wrapping labels.
  const labels = Array.from(element.labels ?? [])
  const explicit = element.id && labels.find(label => label.htmlFor === element.id)
  if (explicit) return getPublicElementText(explicit)
  const wrappingLabel = labels.find(label => label.contains(element))
  return getPublicElementText(wrappingLabel)
}
