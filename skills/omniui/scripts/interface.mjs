// Browser and Node. This language is data, never a JSX/Markdown execution pipeline.
const fields = {
  Interface: "version revision",
  Capability: "id label page input search returns detail visibility",
  Control: "id label component role page effect visibility",
  Template: "id label page key selection",
  Action: "id label ref input effect confirm visibility",
  Lookup: "id label input returns",
  Live: "revision window epoch seq page count selected",
  Item: "id ref label due version",
  Delta: "revision window epoch base seq selected",
}
const pathPattern = /^\/(?:[a-zA-Z0-9_-]+\/)*(?:[a-zA-Z0-9_-]+(?:\.md)?)?$/
export function safePath(path) {
  if (typeof path !== "string" || !pathPattern.test(path)) throw Error("invalid local path")
  return path
}

export function parse(text, live = false) {
  if (typeof text !== "string" || text.length > 256000 || /[{}`\0]|^\s*(?:import|export)\b/m.test(text))
    throw Error("unsafe document")
  const rows = [],
    ids = new Set()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (
      !line ||
      /^<!-- owner \/[\w./-]+ -->$/.test(line) ||
      line === "<!-- generated interface v1 -->" ||
      !/[<>]/.test(line)
    )
      continue
    const match = /^<([A-Za-z]+)((?: +[a-zA-Z]+="[^"<>]*")*) *\/>$/.exec(line)
    if (!match) throw Error("invalid declaration")
    const [, kind, attrs] = match
    if (!Object.hasOwn(fields, kind)) continue
    if (live !== ["Live", "Item", "Delta"].includes(kind)) throw Error("wrong disclosure scope")
    const row = { kind }
    for (const [, key, value] of attrs.matchAll(/([a-zA-Z]+)="([^"]*)"/g)) {
      if (!fields[kind].split(" ").includes(key) || Object.hasOwn(row, key))
        throw Error("invalid attribute: " + key)
      row[key] = value
    }
    if (row.page !== undefined) safePath(row.page)
    if (row.detail !== undefined && !/^\.\/[\w-]+\.md#[\w-]+(?:\.[\w-]+)*$/.test(row.detail))
      throw Error("bad detail")
    if (
      row.visibility !== undefined &&
      !["default", "conditional", "demand", "forbidden"].includes(row.visibility)
    )
      throw Error("bad visibility")
    if (!["Interface", "Live", "Delta"].includes(kind)) {
      if (!/^[\w-]+(?:\.[\w-]+)*$/.test(row.id ?? "") || ids.has(row.id)) throw Error("invalid or duplicate id")
      ids.add(row.id)
    }
    if (kind === "Control" && (!row.component || !row.role || !row.effect || !row.page))
      throw Error("missing control semantics")
    if (kind === "Action" && (!row.effect || !["required", "none"].includes(row.confirm)))
      throw Error("unverified consequence")
    rows.push(Object.freeze(row))
  }
  if (!live) {
    if (
      rows[0]?.kind !== "Interface" ||
      rows[0].version !== "1" ||
      !/^[\w-]+$/.test(rows[0].revision ?? "") ||
      rows.slice(1).some((x) => x.kind === "Interface")
    )
      throw Error("unsupported version")
    for (const row of rows)
      if (row.kind === "Action" && !rows.some((t) => t.kind === "Template" && t.id === row.ref))
        throw Error("missing template")
  }
  return Object.freeze(rows)
}

export function entry(text) {
  const links = [...text.matchAll(/^\s*(?:- )?\[(?:界面能力|Interface)\]\(([^)]+)\)\s*$/gim)].map((m) =>
    safePath(m[1]),
  )
  if (links.length > 1) throw Error("conflicting entries")
  return links[0]
}

export function catalog(rows) {
  const items = rows.filter((x) => x.id && x.visibility !== "forbidden")
  return {
    revision: rows[0].revision,
    summary() {
      return items
        .filter((x) => x.kind === "Capability" && (!x.visibility || x.visibility === "default"))
        .map(({ id, label, page }) => ({ id, label, page }))
    },
    find(intent) {
      const query = intent.trim().toLowerCase()
      return items.filter(
        (x) =>
          x.kind === "Capability" &&
          query &&
          [x.id, x.label, x.search].some((s) => s?.toLowerCase().includes(query)),
      )
    },
    context(page, targets, { intent = "", collaboration = false, allowed = [], disclose = [] } = {}) {
      const visible = items.filter(
        (x) => x.page === page || items.some((t) => t.page === page && t.id === x.ref && t.kind === "Template"),
      )
      const controls = visible.filter(
        (x) =>
          (x.kind !== "Action" || allowed.includes(x.id)) &&
          (x.visibility !== "conditional" || targets.length) &&
          (x.visibility !== "demand" || intent === x.id || (collaboration && x.id === "share")),
      )
      return {
        page,
        controls,
        targets: targets.map(({ id, label, version, due }) => ({
          id,
          version,
          ...(disclose.includes("label") && typeof label === "string" ? { label } : {}),
          ...(disclose.includes("due") && typeof due === "string" ? { due } : {}),
        })),
      }
    },
  }
}

// read(path) is provided by the host. Only load a detail for an explicit, permitted intent.
export async function discover(read) {
  const path = entry(await read("/llms.txt"))
  if (!path) throw Error("missing entry")
  const rows = parse(await read(path)),
    cache = new Map()
  return {
    ...catalog(rows),
    rows,
    async detail(id, permitted) {
      const item = rows.find((x) => x.id === id && x.visibility !== "forbidden")
      if (!item?.detail || !(await permitted(id))) throw Error("denied")
      if (!cache.has(id)) {
        const [file, anchor] = item.detail.split("#")
        const body = await read(path.slice(0, path.lastIndexOf("/") + 1) + file.slice(2))
        const part = parse(body)
        if (part[0].revision !== rows[0].revision || !body.split("\n").includes("## " + anchor))
          throw Error("stale detail")
        cache.set(id, part)
      }
      if (!(await permitted(id))) throw Error("denied")
      return cache.get(id)
    },
  }
}

// Public field names can narrow a host policy, never grant access.
function fieldList(value) {
  if (typeof value !== "string") return []
  const keys = value.split(",").map((k) => k.trim())
  if (
    keys.some(
      (k) =>
        !/^([\p{L}_][\p{L}\p{N}_.-]*)$/u.test(k) ||
        /^(?:none|false|true|null|undefined|unknown|off|no|__proto__|constructor|prototype)$/i.test(k) ||
        /(?:password|secret|token|cookie|authorization|credential|api[_-]?key|密码|密钥|口令)/i.test(k),
    )
  )
    return []
  return keys
}
export function supports(filters, declared, policy) {
  if (!Array.isArray(policy?.filters)) return false
  const available = fieldList(declared).filter((k) => policy.filters.includes(k))
  if (!available.length || !filters || typeof filters !== "object" || Array.isArray(filters)) return false
  const entries = Object.entries(filters)
  return (
    (entries.length > 0 || policy.allowEmpty === true) &&
    entries.every(
      ([k, v]) =>
        available.includes(k) &&
        ((typeof v === "string" && v.trim().length > 0) || Number.isFinite(v) || typeof v === "boolean"),
    )
  )
}

export async function search(index, id, filters, host) {
  const cap = index.find(id).find((c) => c.id === id)
  if (!cap) return { status: "unknown" }
  const policy = host.policies?.[id]
  if (!fieldList(cap.search).length || typeof host.query !== "function" || !policy)
    return { status: "navigate", page: cap.page }
  try {
    const input = structuredClone(filters)
    if (!supports(input, cap.search, policy)) return { status: "unsupported" }
    const scope = host.scope()
    if (scope == null || !(await host.canRead(id)) || scope !== host.scope()) return { status: "denied" }
    const result = await host.query(id, input)
    if (
      !(await host.canRead(id)) ||
      scope !== host.scope() ||
      policy !== host.policies[id] ||
      !supports(input, cap.search, policy)
    )
      return { status: "denied" }
    if (!Array.isArray(result.items)) throw Error("invalid search result")
    const allowed = new Set([
      "id",
      ...(cap.returns ?? "")
        .split(",")
        .map((k) => k.trim())
        .filter((k) => fieldList(k).length && Array.isArray(policy.returns) && policy.returns.includes(k)),
    ])
    const items = result.items.map((item) =>
      Object.fromEntries(
        Object.entries(item).filter(
          ([k, v]) => allowed.has(k) && (typeof v === "string" || typeof v === "boolean" || Number.isFinite(v)),
        ),
      ),
    )
    if (items.some(({ id }) => !(Number.isSafeInteger(id) || (typeof id === "string" && id.trim()))))
      throw Error("missing id")
    const next = result.next ?? null
    if (next !== null && (!Number.isSafeInteger(next) || next < 0)) throw Error("invalid cursor")
    return {
      status: !items.length
        ? next === null
          ? "empty"
          : "more"
        : items.length > 1 || next !== null
          ? "choose"
          : "found",
      items,
      next,
    }
  } catch (e) {
    return { status: e?.code === "denied" ? "denied" : "unavailable" }
  }
}
