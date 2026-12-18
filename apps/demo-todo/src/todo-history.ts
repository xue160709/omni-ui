import type { TaskDraft, TaskEffect, TaskField, TaskPlan, FieldSnapshot } from "@xue160709/omni-ui-react"
import type { EditableTodo } from "./continuous-todos"

type Row = EditableTodo & { description?: string; projectId?: string }
const order = (rows: Row[]) => JSON.stringify(rows.map(r => r.id))
function canonical(r: Row) {
  return { id: r.id, title: r.title, description: r.description, projectId: r.projectId,
    completed: r.completed, due: r.due, priority: r.priority,
    revisions: r.revisions && Object.fromEntries(Object.entries(r.revisions).sort()) }
}

export function membership(rows: Row[], field: TaskField): FieldSnapshot {
  const ids = new Set<string>(JSON.parse(field.entityId))
  return { version: order(rows), value: JSON.stringify(rows.flatMap((r, index) =>
    ids.has(r.id) ? [{ index, row: canonical(r) }] : [])) }
}

type Entry = { index: number; row: Row }
export function entries(value: unknown): Entry[] {
  return JSON.parse(String(value))
}

export function validMembership(draft: TaskDraft) {
  try {
    const ids = JSON.parse(draft.entityId)
    const list = entries(draft.value)
    return Array.isArray(ids) && ids.length > 0 && new Set(ids).size === ids.length &&
      ids.every(id => typeof id === "string" && id) && Array.isArray(list) &&
      (!list.length || (list.length === ids.length && list.every(({ row, index }, i) =>
        Number.isSafeInteger(index) && index >= 0 && (!i || index > list[i - 1].index) &&
        row.id === ids[i] && typeof row.title === "string" && typeof row.completed === "boolean" &&
        typeof row.description === "string" && typeof row.projectId === "string")))
  } catch { return false }
}

export function membershipEffect(before: Row[], after: Row[], affected: Row[]): TaskEffect {
  const field = { field: "membership", entityId: order(affected) }
  const next = membership(after, field)
  return { id: crypto.randomUUID(), change: { ...field, value: next.value },
    before: membership(before, field), after: next }
}

export function replayRows<T extends Row>(current: T[], plan: TaskPlan, normalize: (row: Row) => T | undefined) {
  if (!validMembership(plan.change)) return
  const actual = membership(current, plan.change)
  if (actual.value !== plan.expected.value || actual.version !== plan.expected.version) return
  const restore = entries(plan.change.value)
  const ids = new Set<string>(JSON.parse(plan.change.entityId))
  if (restore.length ? actual.value !== "[]" : actual.value === "[]") return
  const next = current.filter(row => !ids.has(row.id))
  for (const { index, row } of restore) {
    const item = normalize(row)
    if (!item || index > next.length) return
    next.splice(index, 0, item)
  }
  if (membership(next, plan.change).value === plan.change.value) return next
}

// A verified field reversal issues a fresh revision. Carry it across a subsequent
// removal/restoration of that same row, but never adopt unrelated manual edits.
export function rebaseMembership(effect: TaskEffect, field: TaskField, prior: FieldSnapshot, actual: FieldSnapshot) {
  if (effect.change.field !== "membership" || field.field === "membership") return effect
  const side = effect.after.value === "[]" ? "before" : "after"
  const list = entries(effect[side].value)
  const item = list.find(e => e.row.id === field.entityId)?.row
  const key = field.field as keyof NonNullable<Row["revisions"]>
  if (!item || item[key] !== actual.value || (item.revisions?.[key] ?? 0) !== prior.version) return effect
  item.revisions = { ...item.revisions, [key]: String(actual.version) }
  const value = JSON.stringify(list.map(e => ({ ...e, row: canonical(e.row) })))
  return { ...effect, [side]: { ...effect[side], value },
    change: side === "after" ? { ...effect.change, value } : effect.change }
}
