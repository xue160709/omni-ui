// Run from any directory with Node 22+. All inputs and outputs are synthetic and temporary.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "../scripts/interface.mjs"

const cli = fileURLToPath(new URL("../scripts/cli.mjs", import.meta.url))
const root = mkdtempSync(join(tmpdir(), "interface-scan-"))
const src = join(root, "src"),
  cfg = join(root, "draft.json"),
  out = join(root, "dist")
const read = (p) => readFileSync(p, "utf8")
const draft = () => JSON.parse(read(cfg))
const save = (data) => writeFileSync(cfg, JSON.stringify(data))
const run = (...args) =>
  JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", stdio: "pipe" }))
const update = () => run("update", cfg, out)
const check = () => run("check", cfg, out)
const published = () => parse(read(join(out, "interface/index.md"))).filter((row) => row.kind === "Control")
const scan = () => run("scan", src, cfg)
try {
  mkdirSync(src)
  const jsx = join(src, "Panel.tsx"),
    html = join(src, "index.html")
  writeFileSync(
    jsx,
    `const bait='id="raw"'
const markup='<button data-capability="textOnly"/>'
// <input name="comment" />
const options = {actionId: "task.run"}
const actions = {
  "task.move": {},
}
function Screen(){return <>
<button data-testid="test" data-name="alias" aria-labelledby="aria" data-mm-label="title" />
<button title='id="quoted"' onClick={() => { if (n > 1) log('name="handler"') }} id="ordinary" data-capability="real" disabled />
<input name = 'field' />
<input onChange={e => update(e.target.value)} data-capability="single"/>
{rows.map(row=><button key={row.key} id="stable">Item</button>)}
</>}`,
  )
  writeFileSync(
    html,
    `<!-- <input name="fake" /> -->
<a href="/orders" data-name="wrong" name="fallback" id="orders" data-capability="orders.list" title="link">Go</a>
<button aria-labelledby="title">OK</button>`,
  )
  const evidence = run("source", jsx)
  assert.deepEqual(evidence.controlIds, ["field", "real", "single", "stable"])
  assert.deepEqual(evidence.declarations, ["real", "single", "task.move", "task.run"])
  assert.deepEqual(run("source", html).controlIds, ["orders.list"])
  const scanned = scan()
  const controls = scanned.inventory.find((item) => item.path.endsWith("Panel.tsx")).controls
  assert.deepEqual(
    controls.map((c) => c.id),
    [undefined, "real", "field", "single", "stable"],
  )
  assert(controls.every((c) => scanned.public.some((r) => r.id === c.draftId)))
  assert.equal(controls.filter((c) => c.id === "stable").length, 1)
  const proof = join(root, "proof.json")
  const configure = (sourceId, sdk) =>
    writeFileSync(
      proof,
      JSON.stringify({
        sources: [html, jsx],
        public: [{ kind: "Capability", id: "lookup", page: "/orders", proof: { reviewed: true, sourceId, sdk } }],
      }),
    )
  configure("real", "single")
  run("generate", proof, out)
  run("check", proof, out)
  for (const bad of [
    "raw",
    "textOnly",
    "test",
    "quoted",
    "comment",
    "handler",
    "ordinary",
    "alias",
    "aria",
    "fake",
    "wrong",
  ]) {
    configure(bad, "single")
    assert.throws(() => run("check", proof, out), /pending review/)
  }
  configure("real", "textOnly")
  assert.throws(() => run("check", proof, out), /pending review/)
  assert.throws(() => run("bogus"), /expected scan,/)

  // Keep proof.sdk tied to the declaration, not a similarly named object or nested target.
  const definitions = `
const a = defineAction /* type */ <{ tab: Tab; opts: Map<Key, Value> }> ( {
  meta: { id: 'nested' }, id /* key */ : "panel.open", run() { return {id:'also.nested'} }
} )
const b = defineAction<OptionalParams>({ ...defaults, id: 'compose.send' })
const c = defineAction( // no generic
  { "id": "panel.close", title: "Close" },
)
const unrelated = { id: "unrelated" }
const quoted = "defineAction({id:'quoted.fake'})"
// defineAction({id:'comment.fake'})
/* defineAction({id:'block.fake'}) */
other. /* ignored */ defineAction({id:'method.fake'})
redefineAction({id:'wrong.name'})
defineAction({meta:{id:'nested.only'}})
defineAction({meta:{
  "id":
    "nested.multiline",
}})
const otherText =
  'unrelated.text'

defineAction({id: dynamic})
defineAction({id: "dynamic.prefix" + suffix})
defineAction({id: "overridden", ...options})
defineAction({id: "duplicate", id: other})
defineAction({id: "computed.override", [key]: value})
defineAction({id: "conditional"} || fallback)
`
  const panel = read(jsx)
  writeFileSync(jsx, panel + definitions)
  const expected = [...evidence.declarations, "panel.open", "compose.send", "panel.close"].sort()
  assert.deepEqual(run("source", jsx).declarations, expected)
  const withActions = scan()
  assert.deepEqual(withActions.inventory.find((i) => i.path.endsWith("Panel.tsx")).declarations, expected)
  assert(!withActions.public.some((row) => row.kind === "Action"))
  configure("real", "panel.open")
  run("generate", proof, out)
  run("check", proof, out)
  writeFileSync(jsx, panel + '\nconst unrelated = {id:"panel.open"}')
  assert.throws(() => run("check", proof, out), /pending review/)
  assert.deepEqual(run("generate", proof, out).pending, [{ id: "lookup", missing: ["sdk"] }])
  console.log("PASS defineAction literal SDK proof, generic parameters, shadowing and removal")

  // Exercise the same scan → edit → generate → check → update path as an installed Skill.
  const view = (body) => writeFileSync(jsx, "function Screen(){return <>" + body + "</>}")
  const a = "<button>Sample</button>",
    b = "<button>New</button>"
  const stable = '<input name="stable" value="private-value" />'
  writeFileSync(html, "")
  view(a + stable)
  const start = scan()
  const hidden = start.public.find((row) => row.role === "button")
  hidden.visibility = "forbidden"
  const known = start.public.find((row) => row.role === "input")
  known.page = "/"
  for (const row of start.public) if (row !== hidden) row.proof.reviewed = true
  save(start)
  run("generate", cfg, out)
  check()
  assert.deepEqual(
    published().map((x) => x.id),
    [known.id],
  )
  view(b + a + stable)
  assert.throws(check, /source drift/)
  const inserted = update()
  assert.equal(inserted.pending.length, 1)
  const added = inserted.pending[0].id
  assert.notEqual(added, hidden.id)
  assert.equal(draft().public.find((x) => x.id === hidden.id).visibility, "forbidden")
  assert.deepEqual(
    published().map((x) => x.id),
    [known.id],
  )
  assert.throws(check, /pending review/)
  assert(!/Sample|New|private-value/.test(read(cfg)))
  const edited = draft()
  const accepted = edited.public.find((x) => x.id === added)
  accepted.proof.reviewed = true
  accepted.page = "/"
  save(edited)
  view(stable + a + b)
  assert.deepEqual(update().pending, [])
  check()
  assert.deepEqual(
    published()
      .map((x) => x.id)
      .sort(),
    [known.id, added].sort(),
  )
  view(a + stable)
  assert.deepEqual(update().removedDraftIds, [added])
  assert.deepEqual(
    published().map((x) => x.id),
    [known.id],
  )
  view("")
  const gone = update()
  assert.deepEqual(gone.removedDraftIds.sort(), [known.id, hidden.id].sort())
  assert.deepEqual(gone.removedFiles, [])
  check()
  view(a + a)
  const repeated = update()
  assert.equal(new Set(repeated.pending.map((row) => row.id)).size, 2)
  assert.deepEqual(update().pending, repeated.pending)
  assert.throws(check, /pending review/)
  console.log("PASS source, scan, proof, forbidden, update, removal, reorder, duplicate and map")
  const multiline = "<button\n  disabled\n>Sample</button>"
  view(multiline)
  update()
  const lf = draft()
  const anonymous = (data) => data.inventory.find((item) => item.path.endsWith("Panel.tsx")).controls[0]
  lf.public.find((row) => row.id === anonymous(lf).draftId).visibility = "forbidden"
  save(lf)
  check()
  view(multiline.replaceAll("\n", "\r\n"))
  const original = read(jsx)
  check()
  const normalized = update()
  assert.deepEqual(normalized.pending, [])
  assert.deepEqual(normalized.removedDraftIds, [])
  assert.deepEqual(anonymous(draft()), anonymous(lf))
  assert.equal(read(jsx), original)
  view(multiline.replace("Sample", "Different"))
  assert.throws(check, /source drift/)
  assert.equal(update().pending.length, 1)
  console.log("PASS LF/CRLF identity, retained review, unchanged source and material edit")

  const site = join(root, "site"),
    homeCfg = join(site, "draft.json"),
    homeOut = join(site, "dist")
  mkdirSync(join(site, "src"), { recursive: true })
  const homeFile = join(site, "src/home.ts")
  for (const path of ["/home", "/home/", "/home?token=SECRET", "#/home", "#/home/?token=SECRET"]) {
    writeFileSync(homeFile, "const route = { path:'" + path + "' }")
    assert.deepEqual(run("source", homeFile).routes, ["/home"])
  }
  writeFileSync(
    homeFile,
    `const routes = [{path:'/home'}, {path:'#home'}, {path:'/home/person'}, {path:'/home/person/SECRET'}, {path:'#/home/person/SECRET?key=SECRET'}, {path:'/home/person/.ssh/id_rsa'}, {path:'file:///home/person/SECRET'}]`,
  )
  assert.deepEqual(run("source", homeFile).routes, ["/home"])
  const home = run("scan", "--config", homeCfg, "src")
  assert.deepEqual(
    home.public.map((r) => r.page),
    ["/home"],
  )
  assert(!read(homeCfg).includes("SECRET"))
  home.public[0].proof.reviewed = true
  writeFileSync(homeCfg, JSON.stringify(home))
  assert.deepEqual(run("generate", homeCfg, homeOut).pending, [])
  run("check", homeCfg, homeOut)
  assert.deepEqual(
    run("read", homeOut)
      .filter((r) => r.kind === "Capability")
      .map((r) => r.page),
    ["/home"],
  )
  const legacy = JSON.parse(
    execFileSync(process.execPath, [cli, "scan", "site/src", "site/draft.json"], { cwd: root, encoding: "utf8" }),
  )
  assert.deepEqual(legacy.public, home.public)
  assert.equal(legacy.scanRoot, "src")
  assert.deepEqual(run("update", homeCfg, homeOut).pending, [])
  run("check", homeCfg, homeOut)
  console.log("PASS /home, hash and query aliases, local path exclusion and root resolution")
  const multi = join(root, "multi")
  mkdirSync(multi)
  const roots = ["one", "two", "three", "four", "five", "six"]
  for (const name of roots) {
    mkdirSync(join(multi, name))
    writeFileSync(join(multi, name, "Panel.tsx"), `const Panel=()=> <button data-capability="${name}" />`)
  }
  for (const name of [
    "tests",
    "__tests__",
    "release",
    "dist",
    "out",
    "coverage",
    "build",
    "node_modules",
    "e2e",
  ]) {
    mkdirSync(join(multi, "one", name))
    writeFileSync(join(multi, "one", name, "Hidden.js"), '<button id="artifact" />')
  }
  const nested = join(multi, "one", "nested")
  mkdirSync(nested)
  const routeFile = join(nested, "Routes.tsx")
  writeFileSync(
    routeFile,
    `const settings = "#/settings?token=NEVER_SAVE"
  const links = <><a href="#/files">Open</a><a href="#anchor">skip</a>
    <a href="file:///users/test/index.html#/private">skip</a>
    <a href="/Users/user/documents">skip</a>
    <a href="#//other">skip</a>
    <a href="https://example.org/#/outside">skip</a></>`,
  )
  const config = join(multi, "draft.json"),
    dest = join(multi, "dist")
  const proposal = run("scan", "--config", config, ...roots, "one", "one/nested")
  assert.equal(proposal.sources.length, 7)
  assert.equal(new Set(proposal.sources).size, 7)
  assert.deepEqual(proposal.inventory.flatMap((i) => i.routes).sort(), ["/files", "/settings"])
  assert(!/NEVER_SAVE|artifact|file:|https:|anchor/.test(read(config)))
  for (const row of proposal.public) {
    if (row.kind === "Control") row.visibility = "forbidden"
    else row.proof.reviewed = true
  }
  proposal.captures = ["local.json"]
  const evidenceFile = join(multi, "local.json")
  const snapshot = (route) =>
    writeFileSync(
      evidenceFile,
      JSON.stringify({ route, dom: [{ tag: "button", id: "open", visible: true }], roles: ["button"] }),
    )
  snapshot("#/settings?secret=NEVER_SAVE")
  Object.assign(proposal.public.find((r) => r.kind === "Capability" && r.page === "/settings").proof, {
    dom: "open",
    role: "button",
  })
  writeFileSync(config, JSON.stringify(proposal))
  run("generate", config, dest)
  run("check", config, dest)
  snapshot("#anchor")
  assert.throws(() => run("check", config, dest), /unsupported capture route/)
  snapshot("#/settings")
  const index = read(join(dest, "interface/index.md"))
  assert(!/NEVER_SAVE|artifact|file:|https:|anchor/.test(index))
  writeFileSync(join(multi, "six", "New.tsx"), '<button data-capability="added" />')
  assert.throws(() => run("check", config, dest), /source drift/)
  const changed = run("update", config, dest)
  assert.equal(changed.pending.length, 1)
  assert.equal(JSON.parse(read(config)).public.find((r) => r.id === changed.pending[0].id).proof.sourceId, "added")
  assert.throws(() => run("check", config, dest), /pending review/)
  assert.throws(() => run("capture", "file:///app/index.html#/settings"), /local preview/)
  assert.throws(() => run("capture", "https://example.org/"), /local preview/)
  console.log("PASS six roots, overlap, exclusions, hash routing, drift and capture limits")
} finally {
  rmSync(root, { recursive: true, force: true })
}
