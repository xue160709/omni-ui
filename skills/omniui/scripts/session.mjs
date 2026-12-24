// One instance per authorized host session. Never send this object or its callbacks to a model.
export function liveContext(snapshot, lookup) {
  let current,
    versions = new Map()
  const validate = (frame) => {
    if (
      !frame.window ||
      !frame.revision ||
      !frame.page ||
      !Number.isSafeInteger(frame.epoch) ||
      !Number.isSafeInteger(frame.seq) ||
      !Array.isArray(frame.selected) ||
      new Set(frame.selected).size !== frame.selected.length
    )
      throw Error("bad snapshot")
    const { window, revision, page, seq, epoch, selected } = frame
    if (!selected.every((id) => typeof id === "string" && id.length > 0)) throw Error("invalid selection")
    return { window, revision, page, seq, epoch, selected: [...selected] }
  }
  function read(delta) {
    try {
      const truth = validate(snapshot())
      const items = targets(truth)
      const next = new Map(items.map((item) => [item.id, item.version]))
      const increment =
        current &&
        delta &&
        delta.window === current.window &&
        delta.epoch === current.epoch &&
        delta.base === current.seq &&
        delta.seq === current.seq + 1 &&
        delta.revision === current.revision &&
        Object.keys(delta).every((k) => ["base", "seq", "revision", "window", "epoch", "selected"].includes(k)) &&
        JSON.stringify({ ...current, seq: delta.seq, selected: delta.selected }) === JSON.stringify(truth)
      const result = increment
        ? {
            delta: structuredClone(delta),
            targets: items.filter((item) => versions.get(item.id) !== item.version),
            removed: [...versions.keys()].filter((id) => !next.has(id)),
          }
        : { snapshot: structuredClone(truth), targets: items }
      current = truth
      versions = next
      return result
    } catch (error) {
      // Never diff against an unacknowledged frame. Recover with a complete selected snapshot.
      current = undefined
      versions.clear()
      throw error
    }
  }
  function targets(frame) {
    return frame.selected.map((id) => {
      const item = lookup(id)
      if (
        item?.id !== id ||
        !(Number.isSafeInteger(item.version) || (typeof item.version === "string" && item.version.trim()))
      )
        throw Error("target missing")
      const { label, due, version } = item
      if ((label != null && typeof label !== "string") || (due != null && typeof due !== "string"))
        throw Error("invalid target")
      return { id, label, due, version }
    })
  }
  return { read }
}

export function voice(startTurn) {
  let active, pending
  function stop() {
    active?.cancel()
    pending?.cancel()
    active = pending = undefined
  }
  return {
    start(source) {
      stop()
      active = startTurn(source)
    },
    interim(source, text) {
      if (active?.source === source) return text
    },
    stop,
    final(source, text) {
      if (!active || active.source !== source) return
      const turn = active
      active = undefined
      pending = turn
      return (async () => {
        try {
          return await turn.submit(text)
        } finally {
          if (pending === turn) pending = undefined
        }
      })()
    },
  }
}

export function operations(host) {
  let current
  const capture = () => JSON.stringify(host.snapshot())
  function cancel() {
    current = undefined
  }
  function begin() {
    const token = { id: crypto.randomUUID(), anchor: capture(), expires: Date.now() + 30000 }
    current = token
    const valid = () => current === token && token.anchor === capture() && Date.now() < token.expires
    return {
      cancel() {
        if (current === token) cancel()
      },
      async propose(input) {
        if (!valid() || token.used) return { status: "stale" }
        token.used = true
        const proposal = structuredClone(input)
        if (!(await host.authorize(proposal)) || !valid()) return { status: valid() ? "denied" : "stale" }
        const plan = host.resolve(proposal)
        if (!plan) return { status: "clarify" }
        const sealed = JSON.stringify(plan)
        async function commit() {
          if (!valid() || token.committing) return { status: "stale" }
          token.committing = true
          if (!(await host.authorize(proposal))) return { status: "denied" }
          if (!valid() || JSON.stringify(host.resolve(proposal)) !== sealed) return { status: "stale" }
          const requestId = token.id
          try {
            const result = await host.commit(requestId, JSON.parse(sealed), token.anchor)
            if (!validAfterWrite()) return { status: "detached", requestId }
            return {
              status: result?.requestId === requestId && result.committed ? "changed" : "unverified",
              requestId,
            }
          } catch {
            return { status: validAfterWrite() ? "unverified" : "detached", requestId }
          }
        }
        function validAfterWrite() {
          return current === token && host.inScope(JSON.parse(token.anchor))
        }
        if (plan.confirm === false) return commit()
        return {
          status: "needs_confirmation",
          preview: JSON.parse(sealed),
          approve: commit,
          cancel: () => {
            if (current === token) cancel()
          },
        }
      },
    }
  }
  return { begin, cancel }
}
