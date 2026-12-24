// EX-09 compiles this file next to an isolated Skill, with no SDK, ambient stubs or @types.
import {
  catalog,
  discover,
  entry,
  parse,
  safePath,
  search,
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
const index = await discover((path) => {
  if (path === "/llms.txt") return pointer
  if (path === safePath(entry(pointer)!)) return summary
  if (path === "/interface/files.md") return Promise.resolve(header + '\n## files\n<Lookup id="lookup" />')
  throw Error("unexpected read")
})
const caps = index.rows.filter((row) => row.kind === "Capability" && row.label && !row.visibility)
const cap = index.find("Files").find((row) => caps.includes(row))
if (!cap?.detail || catalog(parse(summary)).revision !== index.revision) throw Error("discovery")
if (!(await index.detail(cap.id, async (id) => id === cap.id)).some((row) => row.kind === "Lookup"))
  throw Error("detail")
const context = index.context("/files", [{ id: 0, version: 1, label: "Hidden", privateNote: true }], {
  allowed: ["archive"],
  disclose: ["due"],
})
if (!context.controls.some((row) => row.kind === "Action" && row.ref === "file" && row.confirm === "required"))
  throw Error("action")
if ("label" in context.targets[0] || "privateNote" in context.targets[0]) throw Error("disclosure")
const frame = parse('<Live seq="1" />\n<Item id="x" version="2" />\n<Delta base="1" />', true)
if (!frame.some((row) => row.kind === "Delta" && row.base === "1")) throw Error("delta")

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
if (more.status !== "more" || more.next.toFixed() !== "0") throw Error("cursor")
if ((await search(index, cap.id, filters, {})).status !== "navigate") throw Error("navigation")

function invalid(index: InterfaceIndex, response: SearchResult) {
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
