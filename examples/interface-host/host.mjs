import { operations, liveContext, voice } from "../../skills/omniui/scripts/session.mjs"

// Match the complete affirmative command. A weekday alone is not permission to write.
export function reschedule(text) {
  const match =
    /^(?:请)?(?:把(?:这个|这项|这条))?(?:改到|改成|改期到|移到)(周[五六])(?:[，,]?不对[，,]?(?:改到|改成)?(周[五六]))?(并通知参与人)?[。！!]?$/.exec(
      text.trim(),
    )
  return match ? { action: match[3] ? "notify" : "todo.move", due: match[2] ?? match[1] } : undefined
}

// Local, single-writer example. A server-backed product must perform the same checks in its transaction.
export function tasks(storage, scope, authorize, afterWrite = () => {}) {
  const key = "task-records"
  const read = () => JSON.parse(storage.getItem(key))
  const save = (data) => storage.setItem(key, JSON.stringify(data))
  if (!read())
    save({
      items: Array.from({ length: 20 }, (_, i) => ({
        id: "todo." + (["report", "milk", "plan"][i] ?? i),
        label: ["写周报", "买牛奶", "项目计划", "写周报"][i] ?? "任务 " + (i + 1),
        version: 1,
        due: "今天",
        archived: false,
        access: [],
      })),
      receipts: [],
      outbox: [],
    })
  const lookup = (id) => read().items.find((t) => t.id === id)
  const live = liveContext(scope, lookup, { fields: ["label", "due"] })
  const snapshot = () => live.read()
  const directory = [
    { id: "L1", name: "法务", org: "总部" },
    { id: "L2", name: "法务", org: "分部" },
  ]
  const recipients = async (name) =>
    (await authorize({ action: "share.send" }))
      ? directory.filter((x) => x.name === name).map((r) => ({ ...r }))
      : []
  const resolve = ({ action, due, recipient }) => {
    const targets = snapshot().targets
    if (!targets.length || targets.some((t) => lookup(t.id).archived)) return
    const base = { action, targets, confirm: true }
    if (action === "todo.archive") return base
    if (action === "share.send") {
      const match = directory.find((r) => r.id === recipient)
      if (match) return { ...base, recipient: match, access: "read" }
    }
    if (targets.length === 1 && ["周五", "周六"].includes(due)) {
      if (action === "todo.move") return { ...base, due, confirm: false }
      if (action === "notify") return { ...base, due, recipient: "参与人" }
    }
  }
  const ops = operations({
    snapshot,
    authorize,
    resolve,
    inScope: (anchor) => JSON.stringify(snapshot().snapshot) === JSON.stringify(anchor.snapshot),
    commit: async (requestId, plan, anchor) => {
      const data = read()
      const prior = data.receipts.find((r) => r.requestId === requestId)
      if (prior) return prior
      if (JSON.stringify(snapshot()) !== anchor) throw Error("stale")
      for (const target of plan.targets) {
        const task = data.items.find((t) => t.id === target.id)
        if (plan.action === "todo.archive") task.archived = true
        if (plan.due) task.due = plan.due
        if (plan.action === "share.send") task.access.push({ id: plan.recipient.id, access: "read" })
        task.version++
      }
      if (plan.recipient) data.outbox.push({ requestId, plan })
      data.receipts.push({ requestId, committed: true, plan })
      save(data)
      await afterWrite()
      return read().receipts.find((r) => r.requestId === requestId)
    },
  })
  const recording = voice((source) => {
    const turn = ops.begin()
    return {
      source,
      cancel: turn.cancel,
      submit: (text) => {
        const proposal = reschedule(text)
        if (!proposal || proposal.action !== "todo.move") {
          turn.cancel()
          return { status: "clarify" }
        }
        return turn.propose(proposal)
      },
    }
  })
  return {
    ops,
    recording,
    read,
    live,
    recipients,
    directory,
    receipt: (requestId) => read().receipts.find((r) => r.requestId === requestId),
  }
}
