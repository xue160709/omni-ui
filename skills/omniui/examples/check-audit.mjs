// Portable, synthetic host. Replay a final event, then account for it using a checked receipt.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { analyze } from "../scripts/audit.mjs"
import { inspectSource } from "../scripts/collect.mjs"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { discover, search } from "../scripts/interface.mjs"
import { voice } from "../scripts/session.mjs"

const cli = fileURLToPath(new URL("../scripts/cli.mjs", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "omni-audit-"))
const run = (...args) =>
  JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd: dir, encoding: "utf8", stdio: "pipe" }))
const save = (p, x) => writeFileSync(join(dir, p), typeof x === "string" ? x : JSON.stringify(x))
const read = (p) => readFileSync(join(dir, p), "utf8")
const audit = (...flags) => run("audit", "inventory.json", "adapter.json", "private/report.json", ...flags)
const layers = (...flags) => run("layers", "inventory.json", "adapter.json", "dist", ...flags)
const report = () => JSON.parse(read("private/report.json"))
try {
  mkdirSync(join(dir, "src"))
  const source = `const routes=[{path:"/home"},{path:"/settings"},{path:"/files"}]
const open = defineAction<Params>({id:"settings.open"})
function Panel(){return <>
<a href="#/settings">Settings</a>
<a href="/settings" download>Download</a>
<a href="/settings" target="_blank">New tab</a>
<a href="/settings" target={windowName}>Unknown target</a>
<a href="/settings" {...props}>Spread</a>
<a { ...props } href="/settings">Spread before href</a>
<a href="/settings" onClick={intercept}>Handler</a>
<a href="/settings" onClickCapture={intercept}>Capture</a>
<a href={row.path}>Dynamic</a>
<a href="/settings?view=PRIVATE_QUERY">Filtered</a>
<button onClick={()=>open('a')}>A</button>
<button onClick={()=>open('b')}>B</button>
<button onClick={save}>Save</button>
<button onClick={save}>Save too</button>
<button onClick={remove}>Remove</button>
<input type="password" value="NEVER_EXPORT"/>
<input type="hidden" />
{rows.map(row=><button onClick={()=>select(row)}>Select</button>)}
<SemanticButton id="settings-button" semantic={{meta:{id:'nested'},id:'control.settings'}} />
<SemanticButton id="dynamic-button" semantic={{id:row.id}} />
</>}`
  save("src/Panel.tsx", source)
  save("src/Other.tsx", '<a href="/settings">Other entry</a>')
  save(
    "src/Handlers.html",
    '<a href="/settings" onclick="event.preventDefault()">Inline</a><a href="/settings" PING="/trace">Ping</a>',
  )
  const original = run("scan", "src", "inventory.json")
  const proof = { reviewed: true }
  save("base.json", {
    sources: ["src/Panel.tsx"],
    public: [
      {
        kind: "Capability",
        id: "files",
        label: "Files",
        page: "/files",
        search: "query",
        returns: "title",
        proof,
        detailRows: [{ kind: "Lookup", id: "lookup", input: "query", returns: "title" }],
      },
      { kind: "Template", id: "file", page: "/files", proof },
      {
        kind: "Action",
        id: "file.remove",
        ref: "file",
        effect: "Remove one",
        confirm: "required",
        visibility: "conditional",
        proof,
      },
    ],
  })
  const reviewed = { reviewed: true, basis: "PRIVATE_REGISTRY", requires: [] }
  const adapter = {
    version: 1,
    baseConfig: "base.json",
    revision: "host-v1",
    wrappers: [{ name: "SemanticButton", tag: "button", id: "semantic.id" }],
    registry: [
      {
        ...reviewed,
        id: "settings",
        label: "Settings",
        page: "/settings",
        mode: "direct",
        action: "settings.open",
        destination: true,
        sdk: true,
        params: { view: "PRIVATE_PARAMETER" },
        layer: "L0",
        controlIds: ["control.settings"],
        handlers: ["open"],
      },
      {
        ...reviewed,
        id: "files",
        label: "Files",
        page: "/files",
        mode: "navigate",
        destination: true,
        layer: "L1",
      },
      {
        ...reviewed,
        id: "save",
        label: "Save",
        page: "/settings",
        mode: "context",
        action: "edit.save",
        layer: "L2",
        handlers: ["save"],
      },
      {
        ...reviewed,
        id: "remove",
        label: "Remove",
        page: "/files",
        mode: "confirm",
        action: "edit.remove",
        layer: "L3",
        requires: ["selection", "trusted confirmation"],
        handlers: ["remove"],
      },
    ],
    rules: [
      { match: { keys: ["route:/home"] }, reason: "No registered destination", remedy: "Review the router" },
    ],
    evidence: [],
  }
  save("adapter.json", adapter)
  const first = audit()
  adapter.inventorySha256 = first.inventorySha256
  assert.equal(first.summary.voiceDirect, 0)
  const draft = report()
  assert.deepEqual(draft.rows.map((x) => x.key).sort(), original.public.map((x) => x.id).sort())
  assert.equal(draft.additional.length, 2)
  assert(
    draft.additional.some(
      (x) => x.domId === "settings-button" && x.id === "control.settings" && x.feature === "settings",
    ),
  )
  assert(!draft.additional.some((x) => x.id === "nested" || x.id === "row.id"))
  assert.equal(draft.rows.filter((r) => r.feature === "save").length, 2)
  assert.equal(draft.rows.filter((r) => r.category === "dynamic").length, 2)
  assert.equal(draft.rows.filter((r) => r.repeated).length, 1)
  assert.equal(draft.rows.filter((r) => r.status === "forbidden").length, 2)
  assert.equal(draft.rows.find((r) => r.page === "/settings").paths.length, 3)
  assert(!read("private/report.json").includes("NEVER_EXPORT"))
  layers()
  const index = await discover((path) => read("dist" + path))
  assert.deepEqual(
    index.summary().map((c) => c.id),
    ["settings"],
  )
  assert.deepEqual(run("summary", "dist"), index.summary())
  assert.equal(index.find("Save").length, 1)
  assert.equal(index.find("Remove").length, 0)
  assert((await index.detail("save", () => true)).some((r) => r.kind === "Control"))
  assert((await index.detail("files", () => true)).some((r) => r.kind === "Lookup"))
  await assert.rejects(
    index.detail("files", () => false),
    /denied/,
  )
  const context = (targets) => index.context("/files", targets, { allowed: ["file.remove"] })
  assert(!context([]).controls.some((r) => r.kind === "Action"))
  assert(context([{ id: 1, version: 1 }]).controls.some((r) => r.kind === "Action" && r.confirm === "required"))
  const result = await search(
    index,
    "files",
    { query: "note" },
    {
      policies: { files: { filters: ["query"], returns: ["title"] } },
      scope: () => 1,
      canRead: () => true,
      query: () => ({ items: [{ id: 0, title: "note", private: "hidden" }] }),
    },
  )
  assert.deepEqual(result.items, [{ id: 0, title: "note" }])
  const body =
    readdirSync(join(dir, "dist/interface"))
      .map((p) => read("dist/interface/" + p))
      .join("") + read("dist/llms.txt")
  assert(!/PRIVATE_|NEVER_EXPORT|Panel.tsx|edit.remove|control.settings|control-|wrapper-/.test(body))
  // Receipt from a simulated final going through session.mjs, a live catalog and a host allowlist.
  let current = "/home",
    writes = 0
  const speech = voice((source) => ({
    source,
    cancel() {},
    submit(term) {
      const hits = index.find(term)
      if (hits.length !== 1 || hits[0].id !== "settings" || current !== "/home") return
      current = "/settings"
      return "test-navigation-" + ++writes
    },
  }))
  speech.start("window")
  const receipt = await speech.final("window", "Settings")
  await speech.final("window", "Settings")
  assert.equal(current, "/settings")
  assert.equal(writes, 1)
  const binding = draft.features.find((f) => f.id === "settings").binding
  const evidence = {
    feature: "settings",
    binding,
    via: "voice-final",
    passed: true,
    receipt,
    assertion: "only once from home",
  }
  adapter.evidence.push(evidence)
  save("adapter.json", adapter)
  audit()
  assert.equal(audit("--check").changed, false)
  assert.deepEqual(layers("--check").changed, [])
  const verified = report()
  const calls = verified.rows.filter((r) => r.handler === "open")
  assert.equal(calls.length, 2)
  assert.notEqual(calls[0].callHash, calls[1].callHash)
  assert(calls.every((r) => r.status === "pending"))
  assert(verified.rows.filter((r) => r.category === "dynamic").every((r) => !r.feature))
  assert(!read("private/report.json").includes("PRIVATE_QUERY"))
  const modified = verified.rows.filter((r) => r.category === "modified-link")
  assert.deepEqual(modified.map((r) => r.linkEffect).sort(), [
    "download",
    "handler",
    "handler",
    "handler",
    "ping",
    "spread",
    "spread",
    "target",
    "target",
  ])
  assert(modified.every((r) => r.status === "pending" && !r.feature && !r.voiceDirect))
  assert.equal(verified.rows.filter((r) => r.tag === "a" && r.voiceDirect).length, 2)
  assert.equal(verified.summary.voiceDirect, 3)
  assert.equal(verified.summary.features.voiceDirect, 1)
  assert.equal(verified.summary.additional.voiceDirect, 1)
  assert(!verified.rows.some((row) => row.tag === "button" && row.voiceDirect))
  console.log("PASS frozen keys, wrapper split, reviewed layers, legacy details, voice receipt and deduplication")
  const contextual = structuredClone(adapter)
  Object.assign(contextual.registry[0], { layer: "L3", requires: ["current selection"] })
  contextual.evidence = []
  save("adapter.json", contextual)
  audit()
  const scoped = report().features.find((f) => f.id === "settings")
  contextual.evidence = [{ ...evidence, binding: scoped.binding, assertion: "only in current selection" }]
  save("adapter.json", contextual)
  audit()
  audit("--check")
  const session = report()
  assert.equal(session.summary.voiceDirect, 0)
  assert.equal(session.summary.features.voiceDirect, 0)
  assert.equal(session.summary.additional.voiceDirect, 0)
  const sessionFeature = session.features.find((f) => f.id === "settings")
  assert.equal(sessionFeature.status, "verified")
  assert.equal(sessionFeature.public, false)
  assert.equal(sessionFeature.mode, "context")
  assert.equal(sessionFeature.outcome, "context")
  assert.equal(sessionFeature.declaredMode, "direct")
  assert(session.rows.filter((r) => r.feature === "settings").every((r) => r.mode === "context" && !r.voiceDirect))
  save("adapter.json", adapter)
  audit()
  console.log("PASS navigation effects, inline handlers, spreads and L3 context-only receipt")
  const reject = (patch, pattern) => {
    save("adapter.json", { ...adapter, ...patch })
    assert.throws(() => audit("--check"), pattern)
  }
  reject({ rules: [{ match: { href: "/settings" }, feature: "settings" }] }, /parameterized effects require/)
  reject({ rules: [{ match: { handler: "open" }, feature: "settings" }] }, /parameterized effects require/)
  reject(
    { rules: [{ match: { keys: calls.map((r) => r.key) }, feature: "settings" }] },
    /distinct parameterized effects/,
  )
  reject({ revision: "stale" }, /stale evidence/)
  reject({ inventorySha256: "wrong" }, /checksum mismatch/)
  reject({ evidence: [evidence, evidence] }, /duplicate evidence/)
  reject({ rules: [...adapter.rules, ...adapter.rules] }, /overlapping/)
  reject({ rules: [{ ...adapter.rules[0], match: { keys: ["no-such-key"] } }] }, /orphan rule/)
  reject({ rules: [{ match: { component: "Panel" }, feature: "settings" }] }, /does not prove/)
  reject({ registry: [...adapter.registry, { ...adapter.registry[0], id: "alias" }] }, /duplicate action/)
  reject({ requireReviewed: true }, /unresolved review/)
  save("adapter.json", { ...adapter, evidence: [{ ...evidence, via: "tool" }] })
  assert.equal(audit().summary.voiceDirect, 0)
  save("adapter.json", adapter)
  assert.throws(() => run("audit", "inventory.json", "adapter.json", "dist/report.json"), /private audit/)
  run("audit", "inventory.json", "adapter.json", "stage/nested/ledger.json")
  assert.throws(() => run("layers", "inventory.json", "adapter.json", "stage"), /private audit in public stage/)
  assert.throws(() => read("stage/llms.txt"), /ENOENT/)
  save("src/Other.tsx", '<a href="/settings">Other entry</a><button>New</button>')
  assert.throws(() => layers("--check"), /source drift/)
  assert.equal(audit().summary.added, 1)
  save("src/Panel.tsx", source.replace("defineAction", "someOtherAPI"))
  assert.throws(() => audit(), /missing defineAction/)
  console.log("PASS stale, missing, duplicate, broad mapping, unmeasured, stage privacy and source drift guards")

  // Privacy must survive an alias, a wrapper, a stale review or a broad registry selector.
  save("src/Other.tsx", '<input id="bare" data-mm-sensitive />')
  save(
    "src/Panel.tsx",
    `function Panel(){ return <>
    <button id="literal" data-mm-sensitive="true">Action</button>
    <textarea id="expr" data-mm-sensitive={true} />
    <input id="unknown" data-mm-sensitive={policy} />
    <button id="ordinary" data-mm-sensitive="false">Plain</button>
    <input id="ordinary2" data-mm-sensitive={false} />
    <input id="password" type="password" data-mm-sensitive={false} />
    <SemanticButton id="wrapped" semantic={{id:"inner"}} data-mm-sensitive={true} />
    <SemanticButton semantic={{id:"wrapped.literal"}} data-mm-sensitive="true" />
    <SemanticButton semantic={{id:"wrapped.dynamic"}} data-mm-sensitive={flag} />
    <SemanticButton semantic={{id:"wrapped.false"}} data-mm-sensitive={false} />
    <div data-mm-sensitive><div><button id="inside" data-mm-sensitive={false}/></div><input id="inside2"/></div>
    <button id="after" />
    <a href="/protected" data-mm-sensitive="true">Hidden link</a>
  </>}`,
  )
  run("scan", "src", "privacy.json")
  const privacy = { version: 1, wrappers: adapter.wrappers }
  save("privacy-adapter.json", privacy)
  run("audit", "privacy.json", "privacy-adapter.json", "private/sensitive.json")
  const guarded = JSON.parse(read("private/sensitive.json"))
  const observed = [...guarded.rows, ...guarded.additional]
  for (const id of [
    "literal",
    "expr",
    "bare",
    "unknown",
    "password",
    "inner",
    "wrapped.literal",
    "wrapped.dynamic",
    "inside",
    "inside2",
  ]) {
    const row = observed.find((r) => r.id === id)
    assert.equal(row?.category, "sensitive", id)
    assert(row.forbidden && !row.voiceDirect && row.status === "forbidden" && row.layer === "private")
  }
  for (const id of ["ordinary", "ordinary2", "after", "wrapped.false"])
    assert.equal(observed.find((r) => r.id === id)?.status, "pending", id)
  const leak = {
    ...reviewed,
    id: "unrelated",
    mode: "direct",
    layer: "L0",
    label: "Unsafe alias",
    action: "unsafe",
    standalone: true,
  }
  const blocked = (patch) => {
    save("privacy-adapter.json", { ...privacy, registry: [leak], ...patch })
    assert.throws(() => run("layers", "privacy.json", "privacy-adapter.json", "stage-private"), /forbidden source/)
    assert.throws(() => read("stage-private/llms.txt"), /ENOENT/)
  }
  for (const id of ["literal", "wrapped", "inner", "unknown"])
    blocked({ registry: [{ ...leak, controlIds: [id] }] })
  blocked({ rules: [{ match: { keys: [observed.find((r) => r.id === "expr").key] }, feature: leak.id }] })
  blocked({ registry: [{ ...leak, detailRows: [{ kind: "Lookup", id: "inner" }] }] })
  blocked({ registry: [{ ...leak, destination: true, page: "/protected" }] })
  save("bad-base.json", {
    sources: ["src/Panel.tsx"],
    public: [{ kind: "Capability", id: "other", label: "Unsafe", proof: { reviewed: true, sourceId: "literal" } }],
  })
  blocked({ baseConfig: "bad-base.json" })
  console.log(
    "PASS native and wrapped sensitivity, dynamic deny, explicit false, inheritance and registry bypasses",
  )
  await checkFixedLinks()
} finally {
  rmSync(dir, { recursive: true, force: true })
}

// Independent synthetic router. The caller reviews each source and the actual
// navigation separately. The scanner never imports the fixture's helper.
async function checkFixedLinks() {
  mkdirSync(join(dir, "views"))
  const file = "views/Panel.tsx"
  const builder = "export const tab = view => '/desk?view=' + view"
  save("views/routes.ts", builder)
  const panel = `import { tab } from './routes'
  function Panel(){return <>
    <a id="literal" href="/desk?view=grid">Cards</a>
    <a id="first" href={tab('grid')}>Grid</a>
    <a id="second" className="other" href={tab('grid')}>Again</a>
    <a id="other" href={tab('list')}>Other</a>
    <a id="filter" href="/desk?sort=grid">Different field</a>
    <a id="external" href="https://example.invalid/desk?view=grid">External</a>
    <a id="multi" href="/desk?view=grid&extra=1">Extra</a>
    <a id="dynamic" href={tab(row.id)}>Dynamic</a>
    <a id="download" href={tab('grid')} download>Download</a>
    <a id="window" href="/desk?view=grid" target="_blank">New tab</a>
    <a id="spread" href={tab('grid')} {...props}>Spread</a>
    <a id="duplicate" href="/desk?view=list" href="/desk?view=grid">Duplicate</a>
    <a id="click" href={tab('grid')} onClick={intercept}>Click</a>
    <a id="protected" href={tab('grid')} data-mm-sensitive>Private</a>
    <button id="button" onClick={()=>open('grid')}>Open</button>
  </>}`
  save(file, panel)
  save("views/links.html", '<a id="html" href="/desk?view=grid" onclick="intercept()">Inline</a>')
  run("scan", "views", "views.json")
  const config = "view-adapter.json"
  const inspect = (a) => {
    save(config, a)
    return analyze(join(dir, "views.json"), join(dir, config)).report
  }
  const raw = inspect({ version: 1 })
  const rows = new Map(raw.rows.map((r) => [r.id, r]))
  const address = "/desk?view=grid"
  const sha = (s) => createHash("sha256").update(s).digest("hex")
  const nodes = inspectSource(join(dir, file), true).controls
  const fixedLinks = ["literal", "first", "second"].map((id) => {
    const { key, ordinal, sourceHash, targetHash } = rows.get(id)
    const node = nodes[ordinal - 1]
    const href = node.attrs.get("href")
    const view = /^tab\('([a-z]+)'\)$/.exec(node.expressions.get("href"))?.[1]
    const resolved = href ?? (view && "/desk?view=" + view)
    assert.equal(resolved, address)
    return { key, sourceHash, targetHash, destinationHash: sha(resolved) }
  })
  const feature = {
    id: "desk.cards",
    page: "/desk",
    label: "Cards",
    action: "desk.open",
    params: { id: "cards" },
    mode: "direct",
    layer: "L1",
    reviewed: true,
    readOnly: true,
    basis: "reviewed subview router",
    fixedLinks,
  }
  const rules = [{ match: { keys: fixedLinks.map((p) => p.key) }, feature: feature.id }]
  const adapter = { version: 1, registry: [feature], rules }
  const draft = inspect(adapter)
  assert.equal(draft.summary.voiceDirect, 0)
  assert.equal(draft.features[0].status, "untested")
  const project = (...flags) => run("layers", "views.json", config, "view-dist", ...flags)
  project()
  const index = await discover((p) => read("view-dist" + p))
  assert.equal(index.find("Cards")[0].page, "/desk")
  const publicData =
    readdirSync(join(dir, "view-dist/interface"))
      .map((p) => read("view-dist/interface/" + p))
      .join("") + read("view-dist/llms.txt")
  assert(!/\?view|grid|fixedLinks|sourceHash|targetHash|destinationHash|control-/.test(publicData))
  assert(!publicData.includes(sha(address)))
  let route = "/home",
    count = 0
  const router = new Map([["desk.cards", "/desk?view=grid"]])
  const speech = voice((source) => ({
    source,
    cancel() {},
    submit(text) {
      const hits = index.find(text)
      if (hits.length !== 1 || !router.has(hits[0].id)) return
      route = router.get(hits[0].id)
      return "fixed-nav-" + ++count
    },
  }))
  speech.start("window")
  const receipt = await speech.final("window", "Cards")
  await speech.final("window", "Cards")
  assert.equal(count, 1)
  assert.equal(route, address)
  const proof = {
    feature: feature.id,
    binding: draft.features[0].binding,
    receipt,
    via: "voice-final",
    assertion: "full route and subview once",
    passed: true,
    destinationHash: sha(route),
  }
  adapter.evidence = [proof]
  const verified = inspect(adapter)
  assert.equal(verified.summary.voiceDirect, 3)
  assert.equal(verified.summary.features.voiceDirect, 1)
  assert.equal(verified.rows.find((r) => r.page === "/desk").voiceDirect, false)
  run("audit", "views.json", config, "private/views.json")
  run("audit", "views.json", config, "private/views.json", "--check")
  assert(!read("private/views.json").includes("?view="))
  assert.deepEqual(project("--check").changed, [])
  for (const wrong of [undefined, sha("/desk"), sha("/desk?view=list")])
    assert.throws(
      () => inspect({ ...adapter, evidence: [{ ...proof, destinationHash: wrong }] }),
      /full destination/,
    )
  for (const changes of [{ passed: false }, { via: "tool" }])
    assert.equal(inspect({ ...adapter, evidence: [{ ...proof, ...changes }] }).summary.voiceDirect, 0)
  const reject = (changes, pattern = /fixed link/) =>
    assert.throws(
      () => inspect({ ...adapter, evidence: [], registry: [{ ...feature, ...changes }] }),
      pattern,
    )
  reject({ fixedLinks: undefined, equivalent: true }, /distinct parameterized effects/)
  reject({ fixedLinks: true })
  reject({ readOnly: false })
  reject({ destination: true })
  reject({ requires: ["selection"] })
  reject({ page: "/other" })
  reject({ fixedLinks: fixedLinks.slice(1) })
  reject({ fixedLinks: [fixedLinks[0], fixedLinks[0], fixedLinks[2]] })
  for (const field of ["key", "sourceHash", "targetHash", "destinationHash"]) {
    for (const value of [undefined, sha("stale")])
      reject({ fixedLinks: fixedLinks.map((p, i) => (i === 1 ? { ...p, [field]: value } : p)) })
  }
  assert.throws(
    () =>
      inspect({
        ...adapter,
        rules: [{ feature: feature.id, match: { id: ["literal", "first", "second"] } }],
      }),
    /fixed link/,
  )
  // Forging the address hash cannot normalize an unrelated effect.
  for (const id of [
    "other",
    "filter",
    "multi",
    "external",
    "dynamic",
    "download",
    "window",
    "spread",
    "duplicate",
    "click",
    "html",
    "protected",
    "button",
  ]) {
    const { key, sourceHash, targetHash } = rows.get(id)
    const group = [fixedLinks[0], { key, sourceHash, targetHash, destinationHash: sha(address) }]
    assert.throws(
      () =>
        inspect({
          version: 1,
          registry: [{ ...feature, fixedLinks: group }],
          rules: [{ match: { keys: group.map((p) => p.key) }, feature: feature.id }],
        }),
      /fixed link|forbidden source/,
      id,
    )
  }
  const same = fixedLinks.slice(1)
  const single = {
    ...adapter,
    registry: [{ ...feature, fixedLinks: undefined }],
    evidence: [],
    rules: [{ match: { keys: same.map((p) => p.key) }, feature: feature.id }],
  }
  assert.throws(
    () => inspect({ ...single, registry: [{ ...feature, fixedLinks: same }] }),
    /matching local literal/,
  )
  const previous = inspect(single).features[0].binding
  single.evidence = [{ ...proof, binding: previous, destinationHash: undefined }]
  assert.equal(inspect(single).summary.voiceDirect, 2)
  save("views/routes.ts", builder.replace("view=", "sort="))
  assert.throws(() => inspect(adapter), /stale evidence/)
  assert.equal(inspect(single).features[0].binding, previous)
  save("views/routes.ts", builder)
  save(file, panel.replace('className="other"', 'className="changed"'))
  assert.throws(() => inspect(adapter), /stale fixed link proof/)
  console.log(
    "PASS fixed link proofs, full voice destination, private projection, stale and incompatible effects",
  )
}
