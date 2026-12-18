// Replays fixed timestamps and synthetic task records. No executor, network, audio or account is used.
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

const moduleURL = file => file ? pathToFileURL(resolve(file)).href :
  new URL("../packages/core/dist/advanced.js", import.meta.url).href
const current = await import(moduleURL(process.argv[2]))
const baseline = process.argv[3] ? await import(moduleURL(process.argv[3])) : undefined

const cases = [
  { text: "完成第二项", expected: "complete@2" },
  { text: "删除第一项", expected: "delete@1" },
  { text: "把周报标记为未完成", expected: "uncomplete@2" },
  { text: "取消完成第二项", expected: "uncomplete@2" },
  { text: "完成第十一项", count: 11, expected: "complete@11" },
  { text: "完成这个", pointer: 2, expected: "complete@2" },
  { text: "完成这个任务", pointer: 2, expected: "complete@2" },
  { text: "不要完成第一个任务" },
  { text: "先别把第二个任务删除" },
  { text: "怎么删除第一个任务" },
  { text: "取消删除第二项" },
  { text: "完成第十一项", count: 2 },
  { text: "完成第一项和第二项" },
  { text: "完成第一项", pointer: 1, asr: 0.03 },
  { text: "不要完成第一项", asr: 0.93, alternative: "完成第一项" },
  { text: "完成这个", pointer: 1, expired: true },
  { text: "完成这个", pointer: 2, gaze: 0.05 },
  { text: "完成这个", pointer: 2, selected: 1, rank: "deictic", clarify: true },
  { text: "完成这个", pointer: 1, laterPointer: 2, rank: "deictic", expected: "complete@1" },
  { text: "完成这个", pointer: 1, rank: "explicit_id", score: 0.01 },
  { text: "完成第一项", rank: "explicit_id", missing: ["date"], clarify: true },
  { text: "完成第一项", rank: "explicit_id", competitor: 2, clarify: true },
]

function scene(api, sample) {
  const snapshot = api.createInteractionSnapshot({
    stateVersion: 1, contextEpoch: 2,
    actionSpecs: Object.fromEntries(["complete", "uncomplete", "delete"].map(verb => [
      "task." + verb,
      { id: "task." + verb, executeScope: "object", attachTo: { entityType: "task" } },
    ])),
    visibleObjects: Array.from({ length: sample.count ?? 2 }, (_, i) => ({
      id: String(i + 1), type: "composite", role: "list_item",
      label: ["预算", "周报"][i] ?? "任务" + (i + 1),
      entity: { type: "task", id: String(i + 1) }, state: { index: i + 1 },
    })),
  })
  for (const [target, timestamp] of [[sample.pointer, sample.expired ? 1000 : 29990], [sample.laterPointer, 31900]]) {
    if (!target) continue
    const event = {
      id: "p" + timestamp, type: "gui.pointer.activated", modality: sample.gaze === undefined ? "gui" : "gaze",
      timestamp, target: String(target), confidence: sample.gaze, contextEpoch: snapshot.contextEpoch,
      baseStateVersion: snapshot.stateVersion, snapshotId: snapshot.snapshotId,
    }
    snapshot.unifiedFocus = api.reduceFocusEvent(snapshot.unifiedFocus, event, snapshot)
    snapshot.recentEvents.push(event)
  }
  if (sample.selected) snapshot.unifiedFocus.selectedObjectIds = [String(sample.selected)]
  return snapshot
}

async function replay(api, sample) {
  const snapshot = scene(api, sample)
  const anchor = api.createSnapshotAnchor(snapshot, { capturedAt: 30000 })
  const input = sample.asr !== undefined || sample.laterPointer
    ? { kind: "final", text: sample.text, startedAt: 29500, endedAt: 30000,
        receivedAt: sample.laterPointer ? 32000 : 30000, confidence: sample.asr ?? 0.95,
        nBest: sample.alternative ? [{ text: sample.alternative, confidence: 0.91 }] : [] }
    : { kind: "text", text: sample.text, receivedAt: 30000 }
  let result
  if (sample.rank) {
    const context = api.buildFusionContext({
      turnId: "t", resolutionRevision: 0, anchor, snapshot, input, now: input.receivedAt,
    })
    const hypothesis = id => ({
      id: "h" + id, resolverId: "synthetic", source: "rule", intent: "complete", actionHint: "task.complete",
      targetReference: sample.rank === "deictic" ? { kind: "deictic", expression: "这个" } :
        { kind: "explicit_id", objectId: String(id) },
      slots: {}, confidence: sample.score ?? (id === 1 ? 0.95 : 0.88), missingSlots: sample.missing,
    })
    result = api.rankInteractionCandidates(context, sample.competitor ? [hypothesis(1), hypothesis(2)] : [hypothesis(1)])
  } else {
    const turn = api.createInteractionTurn({
      id: "t", source: input.kind === "text" ? "text" : "voice", input, anchor, now: input.receivedAt,
    })
    result = (await api.resolveInteractionTurn({
      turn, snapshot, contextEpoch: snapshot.contextEpoch, now: input.receivedAt,
      resolvers: [api.adaptLegacyIntentResolver(api.ruleResolver)],
    })).fusion
  }
  const d = result.decision
  return result.status === "ready" ? (d.actionId ?? d.primitiveAction).replace(/^task\./, "") + "@" + d.targetId
    : result.status
}

const passes = (sample, actual) => sample.expected ? sample.expected === actual :
  sample.clarify ? actual === "needs_clarification" : ["needs_clarification", "not_found"].includes(actual)
const rows = []
for (const sample of cases) {
  const after = await replay(current, sample)
  const before = baseline && await replay(baseline, sample)
  rows.push({
    sample, before, after, beforeMatched: baseline && passes(sample, before), matched: passes(sample, after),
  })
}

function summarize(key) {
  const matched = key === "before" ? "beforeMatched" : "matched"
  return {
    matched: rows.filter(row => row[matched]).length,
    unexpectedReady: rows.filter(row => !row[matched] && row[key].includes("@")).length,
    missedReady: rows.filter(row => row.sample.expected && !row[key].includes("@")).length,
  }
}
console.log(JSON.stringify({
  total: rows.length, before: baseline && summarize("before"), after: summarize("after"), rows,
}, null, 2))
if (rows.some(row => !row.matched)) process.exitCode = 1
