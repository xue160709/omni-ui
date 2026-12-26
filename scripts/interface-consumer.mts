// EX-09 compiles this file next to an isolated Skill, with no SDK, ambient stubs or @types.
import { liveContext, operations, voice } from "../skills/omniui/scripts/session.mjs"
import {
  catalog,
  discover,
  createDiscovery,
  verifyDiscovery,
  describeSearch,
  entry,
  parse,
  safePath,
  search,
  measureContext,
  selectionSession,
  selectionMatches,
  supports,
  type InterfaceIndex,
  type SearchHost,
  type SearchResult,
} from "../skills/omniui/scripts/interface.mjs"

const header = '<Interface version="1" revision="r4" />'
const summary = [
  header,
  '<Capability id="files" label="Files" page="/files" detail="./files.md#files" search="query" returns="title" />',
  '<Template id="file" page="/files" />',
  '<Action id="archive" ref="file" effect="Archive" confirm="required" />',
  '<Control id="list" component="List" page="/files" role="list" effect="Browse" />',
].join("\n")
const pointer = "[Interface](/interface/index.md)"
const reader = (path: string) => {
  if (path === "/llms.txt") return pointer
  if (path === safePath(entry(pointer)!)) return summary
  if (path === "/interface/files.md")
    return Promise.resolve(header + '\n## files\n<Capability id="files" purpose="Find local files" />\n<Lookup id="lookup" />')
  throw Error("unexpected read")
}
const getIndex = createDiscovery(reader)
const index = await getIndex()
if (await getIndex() !== index || (await verifyDiscovery(reader)).details !== 1) throw Error("cache or preflight")
if ((await discover(reader)).revision !== index.revision) throw Error("unexpected revision")
const caps = index.rows.filter((row) => row.kind === "Capability" && row.label && !row.visibility)
const cap = index.find("Files").find((row) => caps.includes(row))
if (!cap?.detail || catalog(parse(summary)).revision !== index.revision) throw Error("discovery")
const details = await index.detail(cap.id, async (id) => id === cap.id)
if (!details.some((row) => row.kind === "Lookup") ||
    !details.some((row) => row.kind === "Capability" && row.id === cap.id && row.purpose === "Find local files"))
  throw Error("detail")
const context = index.context("/files", [{ id: 0, version: 1, label: "Hidden", due: "Fri", privateNote: true }], {
  allowed: ["archive"],
  disclose: ["due"],
})
if (!context.controls.some((row) => row.kind === "Action" && row.ref === "file" && row.confirm === "required"))
  throw Error("action")
if ("label" in context.targets[0] || "privateNote" in context.targets[0]) throw Error("disclosure")
const frame = parse('<Live seq="1" />\n<Item id="x" version="2" />\n<Delta base="1" />', true)
const orders = catalog(parse(header + '\n<Collection id="orders" page="/orders" resolve="ordinal,selected" />'))
const view = { scope: "shop", revision: 1, complete: true, selectedIds: [0], rows: [{id: 0, version: 2}] }
const resultByOrder = orders.resolve("orders", view, {kind: "ordinal", index: 1})
if (resultByOrder.status !== "resolved" || !selectionMatches(resultByOrder.proof, view)) throw Error("selection")
if (!measureContext(orders.describe("/orders", view.rows, {collection: "orders"})).fits) throw Error("budget")
const decision = await selectionSession({
  read: () => view,
  authorize: (action, proof) => action === "archive" && selectionMatches(proof, view),
  async commit(_action, proof, requestId) { return { requestId, committed: selectionMatches(proof, view) } },
}).begin().propose("archive", {kind:"selected"})
if (decision.status !== "needs_confirmation" || (await decision.approve()).status !== "changed")
  throw Error("approval")
if (!frame.some((row) => row.kind === "Delta" && row.base === "1")) throw Error("delta")

const capture = () => ({ window:"window", revision:"r4", page:"/files", epoch:1, seq:1, selected:["a"] })
const live = liveContext(capture, id => ({id,version:1,label:"A"}))
const initial = live.read()
if (!("snapshot" in initial) || initial.targets[0].label !== "A") throw Error("initial frame")
const ops = operations({
  snapshot:capture, authorize:(text:string)=>text==="archive", inScope:frame=>frame.window==="window",
  resolve: (text:string) => ({action:text,confirm:true}),
  async commit(requestId, plan, anchor) {
    return {requestId,committed:plan.action==="archive" && JSON.parse(anchor).epoch===1}
  },
})
const recording = voice((_source: string) => {
  const turn = ops.begin()
  return {submit:turn.propose,cancel:turn.cancel}
})
const sentence = recording.start("mic")
sentence.stop()
const pending = await sentence.final("archive")
if (pending?.status !== "needs_confirmation" || pending.preview.action !== "archive") throw Error("preview")
recording.cancel()
if ((await pending.approve()).status !== "stale") throw Error("cancelled approval")

interface Filters {
  query: string
}
const filters: Filters = { query: "note" }
const policy = { filters: ["query"], returns: ["title"] } as const
if (!supports(filters, cap.search, policy)) throw Error("filters")
const result = await search(index, cap.id, filters, {
  policies: { files: policy },
  scope: () => "window-1",
  canRead: async (id) => id === cap.id,
  async query(id, input) {
    return { items: [{ id: 0, title: input.query.toUpperCase(), internal: id }] }
  },
})
if (
  !result.items?.length ||
  result.status !== "found" ||
  result.items[0].id !== 0 ||
  result.items[0].title !== "NOTE" ||
  "internal" in result.items[0]
)
  throw Error("result")
const host: SearchHost<Filters> = {
  policies: { files: policy },
  scope: () => 1,
  canRead: () => true,
  query: () => ({ items: [], next: 0 }),
}
const more = await search(index, cap.id, filters, host)
if (!index.overview("Files").includes("files") || !describeSearch(more).includes('more="true"')) throw Error("layers")
if (more.status !== "more" || more.next.toFixed() !== "0") throw Error("cursor")
if ((await search(index, cap.id, filters, {})).status !== "navigate") throw Error("navigation")

function invalid(index: InterfaceIndex, response: SearchResult) {
  // @ts-expect-error The host must provide a complete, versioned selection view.
  index.resolve("orders", {rows: []}, {kind:"selected"})
  // @ts-expect-error A tokenizer must synchronously count the final serialized text.
  index.describe("/", [], { budget: {countTokens: async () => 5} })
  // @ts-expect-error A live snapshot cannot be published as a static catalog.
  catalog(parse("", true))
  // @ts-expect-error Context disclosure is restricted to declared target fields.
  index.context("/", [], { disclose: ["privateNote"] })
  // @ts-expect-error A permission callback must return a boolean.
  index.detail("files", () => "yes")
  // @ts-expect-error Query parameters must be scalar values.
  search(index, "files", { query: ["note"] }, {})
  // @ts-expect-error A grant scope must be read synchronously.
  const badScope: SearchHost["scope"] = async () => "window-1"
  // @ts-expect-error A result needs a string or numeric ID.
  const badId: SearchHost["query"] = () => ({ items: [{ id: false }] })
  // @ts-expect-error A cursor must be numeric or null.
  const badCursor: SearchHost["query"] = () => ({ items: [], next: "1" })
  // @ts-expect-error A denied response carries no private rows.
  const denied: SearchResult = { status: "denied", items: [{ id: 1 }] }
  // @ts-expect-error The cursor is not present for every status.
  response.next.toFixed()
  // @ts-expect-error Parsed rows are frozen.
  index.rows[0].revision = "other"
}
