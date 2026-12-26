// node scripts/benchmark-context.mjs [path-to-built-checkout] [--large] > report.json
// Synthetic UI only. Measures projection including serialization, not ASR, network or model time.
import { performance } from "node:perf_hooks"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

const args = process.argv.slice(2)
const large = args.includes("--large")
const root = resolve(args.find(arg => arg !== "--large") ?? ".")
const load = file => import(pathToFileURL(resolve(root, file)).href)
const { catalog, parse, resolveSelector } = await load("skills/omniui/scripts/interface.mjs")
const { buildTurnContext } = await load("packages/react/dist/ai-bridge/internal.js")
const warmup = large ? 5 : 10, samples = large ? 30 : 100
const report = { node: process.version, warmup, samples, catalog: [], selection: [], bridge: [], collection: [] }
function measure(fn) {
  let last
  for (let i = 0; i < warmup; ++i) last = fn()
  const times = []
  for (let i = 0; i < samples; ++i) {
    const start = performance.now()
    last = fn()
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  const p = n => Number(times[Math.ceil(samples * n) - 1].toFixed(6))
  return { ms: { p50: p(0.5), p95: p(0.95) }, last }
}
const header = '<Interface version="1" revision="r"/>\n'
for (const n of large ? [] : [92, 500, 1071, 2000]) {
  const doc = header + Array.from({ length: n }, (_, i) =>
    '<Capability id="a' + i + '" page="/p' + i + '" visibility="demand"/>').join("\n")
  const { ms: parseAndIndex, last } = measure(() => catalog(parse(doc)))
  const { ms: context } = measure(() => last.context("/p0", []))
  const { ms: search } = measure(() => last.find("a" + (n - 1)))
  report.catalog.push({ n, parseAndIndex, context, search })
}
const index = catalog(parse(header + '<Capability id="open" label="打开" page="/p"/>'))
for (const n of large ? [] : [0, 1, 20, 1000]) {
  const rows = Array.from({ length: n }, (_, id) => ({ id: String(id), version: 1 }))
  const { ms, last } = measure(() => JSON.stringify(index.context("/p", rows)))
  report.selection.push({ n, ms, bytes: Buffer.byteLength(last), text: last })
}
const action = "task.archive"
const spec = { id: action, title: "归档任务", executeScope: "object", risk: "medium",
  modelCallable: true, attachTo: { role: "listitem" }, execute() {} }
for (const n of large ? [1000, 10000, 50000] : [20, 1000]) {
  const rows = Array.from({ length: n }, (_, i) => ({
    id: "task." + (i + 1), type: "composite", role: "listitem", parent: "list",
    label: i === n - 1 ? "提交月报" : "任务" + (i + 1), aliases: ["第" + (i + 1) + "条"], actions: [action],
  }))
  const inputs = [
    ["归档这个", [rows.at(-1).id], n - 1],
    ["归档第20条", [], 19],
    ["归档提交月报", [], n - 1],
    ["归档全部选中项", rows.map(r => r.id), -1],
  ]
  for (const [utterance, selectedObjectIds, idx] of inputs) {
    const snapshot = { contextStack: [], visibleObjects: rows, actionSpecs: { [action]: spec },
      unifiedFocus: { selectedObjectIds, recentTargets: [] }, page: { id: "tasks", title: "任务" } }
    const { ms, last: text } = measure(() => JSON.stringify(buildTurnContext(snapshot, utterance, {}, "turn1").context))
    const context = JSON.parse(text)
    report.bridge.push({ n, utterance, ms, targets: context.targets.length, bytes: Buffer.byteLength(text),
      containsExpected: idx >= 0 ? context.targets.some(t => t.id === rows[idx].id) : undefined, text })
  }
  if (resolveSelector) {
    const catalogText = header + '<Collection id="tasks" page="/tasks" resolve="selected,ordinal,query,all" />\n' +
      '<Action id="archive" ref="tasks" effect="移入存档" confirm="required" />'
    const local = catalog(parse(catalogText))
    const full = rows.map(({ id, label }) => ({ id, label, version: 1 }))
    const view = { scope: "demo", revision: 1, selectedIds: full.map(x => x.id), rows: full, complete: true }
    const opts = { collection: "tasks", total: n, allowed: ["archive"] }
    const asMdx = local.describe("/tasks", full, opts)
    const asJson = JSON.stringify(local.context("/tasks", full, opts))
    const { ms, last: outcome } = measure(() => local.resolve("tasks", view, { kind: "selected" }))
    if (outcome.proof?.members.length !== n) throw Error("Partial selection")
    report.collection.push({ n, ms, members: outcome.proof.members.length,
      mdx: { bytes: Buffer.byteLength(asMdx), text: asMdx },
      json: { bytes: Buffer.byteLength(asJson), text: asJson } })
  }
}
console.log(JSON.stringify(report, null, 2))
