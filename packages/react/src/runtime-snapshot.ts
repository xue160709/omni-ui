import type { InteractionObject } from "@xue160709/omni-ui-core/advanced"
import { getElementLabel, getPublicElementText, isDisabled, isElementVisible, isSensitiveElement } from "./dom"
import type { RegisteredGroup, RegisteredNode } from "./runtime-types"

export function resolveRegisteredNodeLabel(node: RegisteredNode): string | undefined {
  if (node.label) return node.label
  if (node.hint?.fallbackLabel) return node.hint.fallbackLabel
  if (node.labelFrom === "none") return undefined
  return getElementLabel(node.element)
}

export function buildGroupObjects(
  groups: Map<string, RegisteredGroup>,
  rawObjects: InteractionObject[],
  elementMap: Map<string, HTMLElement>
): InteractionObject[] {
  // 中文：列表容器会给子项推断可见序号，从而支持“第一个/第二项”等自然语言。
  // English: List containers infer visible-order indexes for children, enabling phrases like "first item" or "second item".
  const visible = Array.from(groups.values())
    .filter(group => isElementVisible(group.element))
    .sort(compareElementOrder)
  const byElement = new Map(visible.map(group => [group.element, group]))
  const childrenByGroup = new Map<string, string[]>()
  const indexes = new Map<string, number>()
  for (const object of rawObjects) {
    let current = elementMap.get(object.id)?.parentElement
    while (current) {
      const group = byElement.get(current)
      if (group) {
        // Keep the nearest parent for pointing, and all descendants for scope checks.
        object.parent ??= group.id
        const children = childrenByGroup.get(group.id) ?? []
        children.push(object.id)
        childrenByGroup.set(group.id, children)
      }
      current = current.parentElement
    }
  }

  return visible.map(group => {
    const children = childrenByGroup.get(group.id) ?? []
    let parent: RegisteredGroup | undefined
    let parentList: RegisteredGroup | undefined
    for (let current = group.element.parentElement; current; current = current.parentElement) {
      const ancestor = byElement.get(current)
      parent ??= ancestor
      if (ancestor?.role === "list") {
        parentList = ancestor
        break
      }
    }
    let index: number | undefined
    if (parentList?.indexBy === "visible_order") {
      const key = JSON.stringify([parentList.id, group.role])
      index = (indexes.get(key) ?? 0) + 1
      indexes.set(key, index)
    }
    const inferredState = inferGroupState(group, children, elementMap)
    const primaryControl = inferPrimaryControl(children, elementMap)
    const aliases = [...(group.aliases ?? [])]

    if (index) {
      aliases.push(`第 ${index} 个`, `第${index}个`, `第 ${index} 项`, `第${index}项`)
    }

    return {
      id: group.id,
      type: group.role === "list" ? "container" : "composite",
      role: group.role,
      label: group.label,
      aliases,
      entity: group.entity,
      parent: parent?.id,
      children,
      primaryControl,
      indexBy: group.indexBy,
      source: "registered_group",
      state: {
        ...(index ? { index } : {}),
        ...inferredState,
        ...(group.state ?? {}),
      },
    }
  })
}

function compareElementOrder(a: RegisteredGroup, b: RegisteredGroup): number {
  if (a.element === b.element) return 0

  const position = a.element.compareDocumentPosition(b.element)
  if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1
  if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1
  return 0
}

export function isModalGroupActive(
  object: InteractionObject,
  groups: Map<string, RegisteredGroup>
): boolean {
  if (object.state?.open === true || object.state?.active === true) return true
  if (object.state?.open === false || object.state?.active === false) return false

  const group = groups.get(object.id)
  if (!group) return false

  const details = group.element.matches("details")
    ? group.element
    : group.element.querySelector("details")
  if (details instanceof HTMLDetailsElement) return details.open

  const dialog = group.element.matches("dialog")
    ? group.element
    : group.element.querySelector("dialog")
  if (dialog instanceof HTMLDialogElement) return dialog.open

  const roleDialog = group.element.matches("[role='dialog'], [role='alertdialog']")
    ? group.element
    : group.element.querySelector<HTMLElement>("[role='dialog'], [role='alertdialog']")
  if (roleDialog) return isElementVisible(roleDialog)

  return isElementVisible(group.element)
}

function inferGroupState(
  group: RegisteredGroup,
  children: string[],
  elementMap: Map<string, HTMLElement>
): Record<string, unknown> {
  // 中文：Group 状态从子控件推断常见业务线索，例如列表项完成状态和表单字段消息。
  // English: Group state infers common business cues from children, such as item completion and form field messages.
  const state: Record<string, unknown> = {}
  const selected = group.element.getAttribute("aria-selected")
  if (selected !== null) state.selected = selected === "true"
  if (isDisabled(group.element)) state.enabled = false
  const checkbox = children
    .map((childId) => elementMap.get(childId))
    .find(
      (element): element is HTMLInputElement =>
        element instanceof HTMLInputElement && element.type === "checkbox"
    )

  if (group.role === "list_item" && checkbox && !isSensitiveElement(checkbox)) {
    state.completed = checkbox.checked
  }

  if (group.entity) {
    state[`${group.entity.type}Id`] = group.entity.id
  }

  if (group.role === "form_field" && !isSensitiveElement(group.element)) {
    const control = children
      .map((childId) => elementMap.get(childId))
      .find((element): element is HTMLElement => Boolean(element && isFormControl(element)))
    const message = children
      .map((childId) => elementMap.get(childId))
      .map(element => element && !isFormControl(element) ? getPublicElementText(element) : undefined)
      .find((text) => text && text !== group.label)

    if (control) state.controlRole = control.dataset.mmRole ?? control.getAttribute("role") ?? control.tagName.toLowerCase()
    if (message) state.message = message
  }

  return state
}

function inferPrimaryControl(
  children: string[],
  elementMap: Map<string, HTMLElement>
): string | undefined {
  return children.find((childId) => {
    const element = elementMap.get(childId)
    return element ? isFormControl(element) || isActionControl(element) : false
  })
}

function isFormControl(element: HTMLElement): boolean {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    element.getAttribute("role") === "textbox" ||
    element.getAttribute("role") === "radiogroup" ||
    element.getAttribute("role") === "combobox" ||
    element.getAttribute("role") === "slider"
  )
}

function isActionControl(element: HTMLElement): boolean {
  const role = element.dataset.mmRole ?? element.getAttribute("role")
  return (
    element instanceof HTMLButtonElement ||
    [
      "button",
      "switch",
      "checkbox",
      "radio",
      "tab",
      "option",
      "menuitem",
      "menuitemcheckbox",
      "menuitemradio",
      "context_menu_trigger",
      "resize_handle",
      "scroll_area",
      "row",
    ].includes(role ?? "")
  )
}

export function shouldObserveMutation(mutation: MutationRecord): boolean {
  // The attribute can make its own subtree ignored. Remove its old snapshot entries first.
  if (mutation.attributeName === "data-mm-ignore") {
    return !isIgnoredRuntimeTarget(mutation.target.parentElement)
  }
  if (isIgnoredRuntimeTarget(mutation.target)) return false

  // Observe text that can name a control without reacting to unrelated counters or traces.
  if (mutation.type === "characterData") {
    const parent = mutation.target.parentElement
    if (!parent) return false
    if (parent.closest("button, a[href], select, label, [role], [data-mm-node-id], [data-mm-role]")) return true
    const label = parent.closest("[id]")
    return Boolean(label && Array.from(parent.ownerDocument.querySelectorAll("[aria-labelledby]"))
      .some(control => control.getAttribute("aria-labelledby")?.split(/\s+/).includes(label.id)))
  }

  if (mutation.type !== "childList") return true

  const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes]
  if (!changedNodes.length) return true

  return changedNodes.some((node) => !isIgnoredRuntimeTarget(node))
}

export function isIgnoredRuntimeTarget(target: EventTarget | Node | null): boolean {
  if (!target) return false
  const node = target instanceof Node ? target : undefined
  const element =
    node instanceof Element
      ? node
      : node?.parentElement

  return Boolean(element?.closest("[data-mm-ignore='true']"))
}

export function findObjectIdForDomTarget(
  target: EventTarget | null,
  elementMap: Map<string, HTMLElement>
): string | undefined {
  if (!(target instanceof Node)) return undefined

  return Array.from(elementMap.entries())
    .filter(([, element]) => element === target || element.contains(target))
    .sort(([, a], [, b]) => {
      if (a === b) return 0
      if (a.contains(b)) return 1
      if (b.contains(a)) return -1
      return 0
    })[0]?.[0]
}

export function readInputEventValue(target: EventTarget | null): Record<string, unknown> | undefined {
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    if (isSensitiveElement(target)) return undefined
    return {
      value: target.value,
      inputType: target instanceof HTMLInputElement ? target.type : target.tagName.toLowerCase(),
      required: "required" in target ? Boolean(target.required) : undefined,
      invalid: "validity" in target ? !target.validity.valid : undefined,
    }
  }

  return undefined
}

export function canAcceptRegistration<T extends { ownerId?: string }>(
  existing: T | undefined,
  next: T,
  key: string,
  onError?: (error: Error) => void
): boolean {
  if (!existing) return true
  if (!existing.ownerId || !next.ownerId || existing.ownerId === next.ownerId) return true

  onError?.(
    new Error(
      `Duplicate multimodal registration for ${key}: owner ${next.ownerId} attempted to replace ${existing.ownerId}.`
    )
  )
  return false
}

export function isRegistrationOwner<T extends { ownerId?: string }>(
  current: T | undefined,
  candidate: T
): boolean {
  if (!current) return false
  if (current === candidate) return true
  if (!current.ownerId || !candidate.ownerId) return current === candidate
  return current.ownerId === candidate.ownerId
}

let runtimeOwnerCounter = 0

export function createRuntimeOwnerId(prefix: string): string {
  runtimeOwnerCounter += 1
  return `${prefix}_${runtimeOwnerCounter}`
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (typeof item === "function") return "[function]"
    if (item && typeof item === "object" && !Array.isArray(item)) {
      return Object.keys(item as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((acc, key) => {
          acc[key] = (item as Record<string, unknown>)[key]
          return acc
        }, {})
    }
    return item
  })
}
