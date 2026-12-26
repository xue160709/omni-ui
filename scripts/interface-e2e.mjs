import assert from "node:assert/strict"
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
  lstatSync,
  utimesSync,
  existsSync,
  readdirSync,
  cpSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { fork, execFileSync } from "node:child_process"
import { once } from "node:events"
import { chromium } from "playwright-core"
import { preview } from "vite"
import { serve } from "../examples/interface-host/server.mjs"
import { desktopView } from "../skills/omniui/scripts/month.mjs"
import { liveContext } from "../skills/omniui/scripts/session.mjs"
import { tasks } from "../examples/interface-host/host.mjs"
import { parse, discover, search, catalog } from "../skills/omniui/scripts/interface.mjs"
import { capture } from "../skills/omniui/scripts/collect.mjs"
import { build } from "../skills/omniui/scripts/build.mjs"
import { scan } from "../skills/omniui/scripts/scan.mjs"
if (!process.env.npm_execpath) throw Error("Run npm run verify:interface from the repository root")
const dir = mkdtempSync(join(tmpdir(), "interface-evidence-"))
console.log("Interface evidence:", dir)
const read = (p) => readFileSync(p, "utf8"),
  json = (p) => JSON.parse(read(p))
const save = (name, data) => writeFileSync(join(dir, name + ".json"), JSON.stringify(data, null, 2))
const config = "examples/interface-host/interface.json"
const records = [
  ["A", "O7", "显示器"],
  ["A", "O8", "键盘"],
  ["B", "O9", "显示器"],
].map(([owner, id, product]) => ({ owner, id, product, eligible: true }))
let account = "A",
  fault = false
const web = await serve(dir, records, { account: () => account, fault: () => fault })
const origin = "http://127.0.0.1:" + web.address().port
const chrome =
  process.env.CHROME_PATH ||
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/google-chrome")
const browser = await chromium.launch({ executablePath: chrome })
const page = await (await browser.newContext()).newPage()
page.setDefaultTimeout(5000)
const errors = [],
  trace = []
page.on("pageerror", (e) => {
  errors.push(e.message)
  console.error(e.message)
})
page.on("request", (req) => trace.push(new URL(req.url()).pathname + new URL(req.url()).search))
const index = await discover((path) => read(join(dir, path)))
const results = []
async function run(id, fn) {
  const from = trace.length
  console.log("Running", id)
  const evidence = await fn()
  assert.deepEqual(errors, [])
  save(id, { id, evidence, requests: trace.slice(from) })
  results.push(id)
  console.log(id, "PASS")
}
const click = (text) => page.getByRole("button", { name: text, exact: true }).click()
const input = async (text) => {
  await page.locator("input").fill(text)
  await click("查找")
}
const output = async (text) => page.locator("output").filter({ hasText: text }).waitFor()
const state = () => page.evaluate(() => JSON.parse(localStorage.getItem("task-records")))
const init = async (path) => {
  await page.goto(origin + path, { waitUntil: "networkidle" })
}
const resetTasks = async () => {
  await init("/")
  await page.evaluate(() => {
    localStorage.clear()
    sessionStorage.clear()
  })
  await init("/tasks")
}
const current = () => ({
  window: "W1",
  epoch: 1,
  page: "/tasks",
  seq: 10,
  selected: ["todo.report"],
  revision: index.revision,
})
function local(authorize = () => true, afterWrite) {
  const file = join(dir, randomUUID() + ".json")
  const storage = {
    getItem: () => (existsSync(file) ? read(file) : null),
    setItem: (_, value) => writeFileSync(file, value),
  }
  const frame = current()
  return { ...tasks(storage, () => structuredClone(frame), authorize, afterWrite), frame }
}
let vite, todoPreview
async function voiceNavigation() {
  todoPreview = await preview({ root: "apps/demo-todo", preview: { host: "127.0.0.1", port: 0 } })
  const todo = await browser.newPage()
  try {
    await todo.addInitScript(() => {
      window.SpeechRecognition = class {
        start() {
          const row = Object.assign([{ transcript: "打开设置", confidence: 0.98 }], { isFinal: true })
          this.onspeechstart?.()
          this.onspeechend?.()
          for (let i = 0; i < 2; i++) this.onresult?.({ resultIndex: 0, results: [row] })
          this.onresult?.({ resultIndex: 1, results: [row, row] })
        }
        abort() {}
        stop() {}
      }
      const push = history.pushState.bind(history)
      window.navigations = []
      history.pushState = (state, title, url) => {
        window.navigations.push(url)
        push(state, title, url)
      }
    })
    const url = "http://127.0.0.1:" + todoPreview.httpServer.address().port
    await todo.goto(url, { waitUntil: "networkidle" })
    const catalog = await discover(async (path) => (await fetch(url + path)).text())
    assert.equal(catalog.find("设置")[0].page, "/settings")
    await todo.getByRole("button", { name: "设置", exact: true }).evaluate((button) => button.remove())
    await todo.getByRole("button", { name: "Chatbot" }).click()
    assert.equal(await todo.getByRole("button", { name: "设置", exact: true }).count(), 0)
    await todo.getByRole("button", { name: "语音输入" }).click()
    await todo.getByRole("heading", { level: 1, name: "设置", exact: true }).waitFor({ timeout: 5000 })
    assert.equal(todo.url(), url + "/settings")
    const navigations = await todo.evaluate(() => window.navigations)
    assert.deepEqual(navigations, ["/settings"])
    await todo.getByRole("button", { name: "Chatbot" }).click()
    assert.equal(await todo.getByText(/未打开页面/).count(), 0)
    return { transcript: "打开设置", navigations, recognition: "event replay" }
  } finally {
    await todo.close()
  }
}
try {
  await run("EX-01", async () => {
    await init("/")
    assert.equal(await page.locator("section button").count(), 0)
    await input("在哪看历史订单")
    await output("/account/orders")
    assert(!trace.some((x) => x.startsWith("/api/")))
    await input("在哪看历史订单？帮我找买过的显示器，看看怎么售后")
    await output("O7 显示器 可申请维修")
    assert.equal(page.url(), origin + "/support?id=O7")
    assert.equal((await fetch(origin + "/api/support?id=O9")).status, 404)
    assert(!trace.some((x) => x.includes("O9") || x.includes("share-")))
    assert.deepEqual(json(join(dir, "orders.json")), records)
    return { result: await page.locator("output").innerText(), revision: index.revision }
  })
  await run("EX-02", async () => {
    const root = join(dir, "files")
    mkdirSync(root)
    for (const [id, date] of Object.entries({
      F1: "11-01T00:00:00",
      F2: "11-30T23:59:59",
      F3: "12-01T00:00:00",
    })) {
      const file = join(root, id),
        d = new Date("2026-" + date + "+08:00")
      writeFileSync(file, id)
      utimesSync(file, d, d)
    }
    writeFileSync(join(dir, "F4"), "private")
    symlinkSync(join(dir, "F4"), join(root, "F4"))
    const proc = fork("skills/omniui/scripts/desktop.mjs", [dir])
    const send = async (data) => {
      const id = randomUUID()
      proc.send({ id, ...data })
      const [response] = await once(proc, "message", { signal: AbortSignal.timeout(4000) })
      assert.equal(response.id, id)
      return response.result
    }
    const grant = { window: "W1", account: "A", revision: index.revision, token: randomUUID() }
    const query = (extra = {}) =>
      send({
        request: {
          ...grant,
          method: "files",
          filters: { from: "2026-11-01T00:00:00+08:00", to: "2026-12-01T00:00:00+08:00", limit: 1 },
          ...extra,
        },
      })
    try {
      assert.equal((await query()).status, "denied")
      assert.equal(await send({ ...grant, root, control: "grant", expires: Date.now() + 30000 }), "granted")
      for (const bad of [null, 42, "hello", []]) {
        proc.send(bad)
        const [reply] = await once(proc, "message", { signal: AbortSignal.timeout(3000) })
        assert.equal(reply.result.status, "denied")
      }
      for (const invalid of [
        { token: 1 },
        { token: "short" },
        { window: [] },
        { account: {} },
        { expires: "never" },
        { expires: 0 },
        { root: join(root, "F1") },
        { root: join(root, "missing") },
        { revision: "wrong" },
      ]) {
        assert.equal(
          (await send({ ...grant, root, control: "grant", expires: Date.now() + 30000, ...invalid })).status,
          "denied",
        )
        assert.equal((await query()).status, "denied")
        assert.equal(await send({ ...grant, root, control: "grant", expires: Date.now() + 30000 }), "granted")
      }
      assert.equal((await query({ filters: { unknown: true } })).status, "unsupported")
      assert.deepEqual(
        (await query({ method: "describe" })).map((c) => c.id),
        ["files"],
      )
      const pages = []
      await init("/files")
      const view = desktopView(
        async (input) => {
          const response = await query(input)
          pages.push(response)
          return response
        },
        (items) => {
          display = items.map((x) => x.title).join(" ")
        },
      )
      let display = ""
      const find = () => view.find("找上月修改的文件", new Date("2026-12-15T00:00:00+08:00"), "Asia/Shanghai", 1)
      const range = await find()
      assert.equal(range.from, "2026-10-31T16:00:00.000Z")
      assert.equal(range.to, "2026-11-30T16:00:00.000Z")
      const [first, second] = pages
      assert.equal(display, "F1 F2")
      assert.deepEqual(
        [...first.items, ...second.items].map((x) => x.id),
        ["F1", "F2"],
      )
      assert.equal(second.next, null)
      for (const override of [
        { method: "write" },
        { account: "B" },
        { window: "W2" },
        { revision: "old" },
        { token: "x" },
      ])
        assert.equal((await query(override)).status, "denied")
      let rendered = []
      const broken = desktopView(
        async () => ({ items: [], next: 0 }),
        (items) => {
          rendered = items
        },
      )
      await assert.rejects(broken.find("找上月修改的文件", new Date(), "Asia/Shanghai"), /bad cursor/)
      const interrupted = desktopView(
        async () => {
          interrupted.clear()
          return { items: [{ id: 1 }], next: null }
        },
        (items) => {
          rendered = items
        },
      )
      assert.equal(await interrupted.find("找上月修改的文件", new Date(), "Asia/Shanghai"), "denied")
      assert.deepEqual(rendered, [])
      await send({ control: "revoke" })
      assert.equal(await find(), "denied")
      assert.equal(display, "")
      assert.equal((await query()).status, "denied")
      for (const id of ["F1", "F2", "F3"]) assert.equal(read(join(root, id)), id)
      return { first, second, range, display, revoked: true }
    } finally {
      proc.kill()
    }
  })
  await run("EX-03", async () => {
    vite = await preview({ root: "examples/react-ai-bridge", preview: { host: "127.0.0.1", port: 0 } })
    await page.goto("http://127.0.0.1:" + vite.httpServer.address().port + "/?extended", {
      waitUntil: "networkidle",
    })
    const rows = page.locator(".todo-row")
    assert.equal(await rows.count(), 20)
    await rows.first().click()
    await click("改到周五")
    await rows.first().getByText("周五").waitFor()
    const data = () => page.evaluate(() => JSON.parse(localStorage.getItem("bridge.todos")))
    const before = await data()
    assert.equal(before.filter((t) => t.due === "周五").length, 1)
    assert.equal(before[0].id, "report")
    const receipt = async () => JSON.parse(await page.locator("pre").textContent()).receipt
    const move = await receipt()
    assert.equal(move.status, "committed")
    await rows.first().click()
    await click("归档这项")
    await click("取消")
    assert.deepEqual(await data(), before)
    await rows.first().click()
    await click("归档这项")
    await click("确认归档")
    await rows.first().getByText("已归档").waitFor()
    const archive = await receipt()
    assert.equal(archive.status, "committed")
    await page.reload({ waitUntil: "networkidle" })
    assert.deepEqual(
      await data(),
      before.map((r, i) => (i ? r : { ...r, archived: true })),
    )
    await resetTasks()
    await page.locator('[data-id="todo.report"]').click()
    await input("改到周一")
    await output("clarify")
    await input("改到周五并通知参与人")
    await output("参与人")
    await click("取消")
    assert.equal((await state()).receipts.length, 0)
    await input("改到周五并通知参与人")
    await click("确认")
    await output("changed")
    assert.equal((await state()).outbox.length, 1)
    return { move, archive, notification: (await state()).outbox }
  })
  await run("EX-04", async () => {
    await resetTasks()
    await page.locator('[data-id="todo.report"]').click()
    await input("归档这项")
    await output("todo.archive")
    await click("重排")
    assert.equal(await page.locator("aside button").count(), 0)
    await input("归档这项")
    await output("todo.archive")
    const other = await page.context().newPage()
    await other.goto(origin + "/tasks", { waitUntil: "networkidle" })
    await other.bringToFront()
    await page.locator("aside button").first().waitFor({ state: "detached" })
    await other.close()
    await page.bringToFront()
    assert.equal((await state()).receipts.length, 0)
    let blocked = 0
    for (const change of [
      { selected: ["todo.milk"] },
      { seq: 11 },
      { page: "/files", epoch: 2 },
      { window: "W2" },
    ]) {
      for (const phase of ["model", "authorize", "approve", "confirming"]) {
        const gate = Promise.withResolvers()
        let attempts = 0
        const h = local(() =>
          ++attempts === (phase === "authorize" ? 1 : phase === "confirming" ? 2 : 0) ? gate.promise : true,
        )
        const turn = h.ops.begin()
        if (phase === "model") Object.assign(h.frame, change)
        let result = turn.propose({ action: "todo.archive" })
        if (["approve", "confirming"].includes(phase)) {
          const pending = await result
          if (phase === "approve") Object.assign(h.frame, change)
          result = pending.approve()
        }
        Object.assign(h.frame, change)
        gate.resolve(true)
        assert.equal((await result).status, "stale")
        assert.equal(h.read().receipts.length, 0)
        blocked++
      }
    }
    const gate = Promise.withResolvers(),
      h = local(
        () => true,
        () => gate.promise,
      )
    const pending = await h.ops.begin().propose({ action: "todo.archive" })
    const late = pending.approve()
    await new Promise((ok) => setImmediate(ok))
    h.frame.window = "W2"
    gate.resolve()
    assert.equal((await late).status, "detached")
    assert.equal(h.read().receipts.length, 1)
    const frame = h.live.read().snapshot
    h.frame.seq++
    h.frame.selected = ["todo.milk"]
    assert(
      h.live.read({
        ...{ window: frame.window, epoch: frame.epoch, revision: frame.revision },
        base: frame.seq,
        seq: h.frame.seq,
        selected: h.frame.selected,
      }).delta,
    )
    assert(h.live.read({ base: 2 }).snapshot)
    const privateItem = { id: "a", version: 1, label: "private", due: "今天", secret: "hidden" }
    assert.deepEqual(index.context("/tasks", [privateItem]).targets, [{ id: "a", version: 1 }])
    assert.deepEqual(index.context("/tasks", [privateItem], { disclose: ["due"] }).targets, [
      { id: "a", version: 1, due: "今天" },
    ])
    const selection = { ...current(), selected: ["a", "b", "c"] }
    const versions = new Map([
      ["a", 1],
      ["b", 1],
      ["c", 1],
    ])
    const feed = liveContext(
      () => selection,
      (id) => ({ id, version: versions.get(id) }),
    )
    const step = () => {
      const { window, revision, epoch, selected } = selection
      const base = selection.seq++
      return feed.read({ window, revision, epoch, base, seq: selection.seq, selected })
    }
    assert.equal(feed.read().targets.length, 3)
    versions.set("b", 2)
    const diff = step()
    assert.deepEqual(
      diff.targets.map((t) => t.id),
      ["b"],
    )
    selection.selected = ["a", "b"]
    const removed = step()
    assert.deepEqual(removed.removed, ["c"])
    assert.equal(removed.targets.length, 0)
    versions.delete("b")
    assert.throws(step, /target missing/)
    versions.set("b", 3)
    const recovered = step()
    assert(recovered.snapshot)
    assert.equal(recovered.targets.length, 2)
    selection.seq++
    assert(step().snapshot)
    return { blocked, late: h.read().receipts, diff, removed, recovered }
  })
  await run("EX-05", async () => {
    await resetTasks()
    const select = async (id) => page.locator('[data-id="todo.' + id + '"]').click()
    await select("report")
    assert(!trace.some((x) => x.includes("share-")))
    await input("只读分享给法务")
    await output("没有分享权限")
    assert(!trace.some((x) => x.includes("share-")))
    await click("授予协作权限")
    for (const text of [
      "别分享给法务",
      "分享给法务和财务",
      "不要归档，分享给法务还是财务",
      "分享给法务，算了",
      "别归档",
    ]) {
      await input(text)
      await output("clarify")
      assert.equal(await page.locator("aside button").count(), 0)
      assert.equal((await state()).receipts.length, 0)
    }
    await input("只读分享给法务")
    await click("总部法务")
    await output("read")
    await click("撤回协作权限")
    assert.equal((await state()).outbox.length, 0)
    await click("授予协作权限")
    await input("只读分享给法务")
    await click("总部法务")
    await output("read")
    await select("milk")
    assert.equal(await page.locator("aside button").count(), 0)
    await select("milk")
    assert.equal((await state()).outbox.length, 0)
    await input("只读分享给法务")
    await click("总部法务")
    await output("read")
    await click("确认")
    await output("changed")
    assert.equal((await state()).items[0].access[0].id, "L1")
    await select("milk")
    await select("plan")
    await input("三条归档")
    await output("todo.archive")
    await input("不对，改成只读分享给法务")
    await output("请选择接收方")
    assert.equal((await state()).outbox.length, 1)
    assert.equal(await page.locator("aside button").count(), 2)
    await click("总部法务")
    await output("todo.plan")
    await click("确认")
    await output("changed")
    const saved = await state()
    assert.deepEqual(
      saved.outbox.at(-1).plan.targets.map((t) => t.id),
      ["todo.report", "todo.milk", "todo.plan"],
    )
    assert(saved.items.every((t) => !t.archived))
    assert.equal(saved.outbox.length, 2)
    assert.equal(trace.filter((x) => x.includes("share-")).length, 1)
    const h = local()
    const old = await h.ops.begin().propose({ action: "todo.archive" })
    const plan = await h.ops.begin().propose({ action: "share.send", recipient: "L1" })
    assert.equal((await old.approve()).status, "stale")
    h.directory[0].org = "其他"
    assert.equal((await plan.approve()).status, "stale")
    assert.equal(h.read().outbox.length, 0)
    assert.equal(
      (
        await local(() => false)
          .ops.begin()
          .propose({ action: "share.send", recipient: "L1" })
      ).status,
      "denied",
    )
    await assert.rejects(index.detail("share", () => false))
    return { outbox: saved.outbox, writes: saved.receipts.length }
  })
  await run("EX-06", async () => {
    await resetTasks()
    await page.locator('[data-id="todo.report"]').click()
    let speechSeq = 0
    const emit = (type, source, text, seq = type === "start" ? ++speechSeq : speechSeq) =>
      page.evaluate((detail) => window.dispatchEvent(new CustomEvent("transcript", { detail })), {
        type,
        source,
        text,
        seq,
      })
    const invalid = ["改到周五，算了", "别改到周五", "周五再说", "周五还是周六", "改到周六吗", "周五，不对，周六"]
    for (const text of invalid) {
      await input(text)
      await output("clarify")
      await emit("start", text)
      await emit("final", text, text)
      await output("clarify")
    }
    assert.equal((await state()).receipts.length, 0)
    const cancelled = []
    for (const event of ["cancel", "new", "window"]) {
      const gate = Promise.withResolvers()
      const delayed = local(() => gate.promise)
      const old = delayed.recording.start("old")
      const result = old.final("改到周五")
      if (event === "cancel") old.cancel()
      if (event === "new") delayed.recording.start("new")
      if (event === "window") delayed.frame.window = "W2"
      gate.resolve(true)
      assert.equal((await result).status, "stale")
      assert.equal(delayed.read().receipts.length, 0)
      assert.equal(delayed.read().items[0].due, "今天")
      cancelled.push(event)
    }
    const gate = Promise.withResolvers()
    const submitted = local(
      () => true,
      () => gate.promise,
    )
    const late = submitted.recording.start("late")
    const result = late.final("改到周五")
    await new Promise((ok) => setImmediate(ok))
    late.cancel()
    gate.resolve()
    assert.equal((await result).status, "detached")
    assert.equal(submitted.read().receipts.length, 1)
    await emit("start", "one")
    await emit("partial", "one", "周五")
    await output("周五")
    assert.equal((await state()).receipts.length, 0)
    await emit("final", "one", "改到周五，不对，周六")
    await emit("final", "one", "改到周五，不对，周六")
    await output("changed")
    await page.locator('[data-id="todo.report"]').filter({ hasText: "周六" }).waitFor()
    await emit("start", "two")
    await emit("stop", "two")
    await output("已停止")
    await emit("cancel", "two")
    await emit("final", "two", "改到周五")
    await output("已取消")
    await emit("start", "mic")
    const beforeRestart = speechSeq
    await emit("start", "mic")
    await emit("final", "mic", "改到周五", beforeRestart)
    await output("收音中")
    assert.equal((await state()).receipts.length, 1)
    const h = local(),
      v = h.recording
    const s1 = v.start("mic")
    assert.equal(s1.interim("周五"), "周五")
    assert.equal(h.read().receipts.length, 0)
    s1.stop()
    const first = s1.final("改到周五，不对，周六")
    assert.equal(s1.final("改到周五，不对，周六"), undefined)
    assert.equal((await first).status, "changed")
    const s2 = v.start("mic")
    s2.stop()
    const s3 = v.start("mic")
    assert.equal(s2.final("周五"), undefined)
    h.frame.seq++
    assert.equal((await s3.final("改到周五")).status, "stale")
    assert.equal(h.read().items[0].due, "周六")
    assert.equal(h.read().receipts.length, 1)
    return { invalid, cancelled, receipts: h.read().receipts, navigation: await voiceNavigation() }
  })
  await run("EX-07", async () => {
    await init("/")
    account = null
    await input("查显示器")
    await output("请登录")
    account = "A"
    fault = true
    await input("查显示器")
    await output("查询未完成")
    fault = false
    await input("查手机")
    await output("无匹配")
    save("orders", [...records, { ...records[0], id: "O10", eligible: null }])
    await input("查显示器售后")
    await output("请选择订单")
    await click("O10 显示器")
    await output("资格待核")
    await resetTasks()
    await page.evaluate(() => sessionStorage.setItem("receiptFault", "timeout"))
    await page.locator('[data-id="todo.report"]').click()
    await input("改到周五")
    await output("unverified")
    const rid = (await state()).receipts[0].requestId
    await click("核对回执")
    await output("已核实 " + rid)
    assert.equal((await state()).receipts.length, 1)
    save("orders", records)
    const host = {
      policies: { orders: { filters: ["product"], returns: ["product", "secret"], allowEmpty: true } },
      scope: () => account,
      canRead: () => true,
      query: async () => ({ items: [{ id: "O7", secret: "hidden" }] }),
    }
    const withFields = (search, returns) =>
      catalog(index.rows.map((row) => (row.id === "orders" ? { ...row, search, returns } : row)))
    let calls = 0
    const probe = {
      ...host,
      query: async () => {
        calls++
        return { items: [{ id: 0, product: "显示器", secret: "private", other: "private" }] }
      },
    }
    for (const flag of ["false", "0", "none", "unknown", "true", " "])
      assert.equal((await search(withFields(flag), "orders", {}, probe)).status, "navigate")
    assert.equal((await search(index, "orders", { unsupported: 1 }, probe)).status, "unsupported")
    assert.equal((await search(index, "orders", { from: "2026" }, probe)).status, "unsupported")
    assert.equal((await search(index, "orders", { product: " " }, probe)).status, "unsupported")
    assert.equal(
      (await search(index, "orders", { product: "x" }, { ...probe, canRead: () => false })).status,
      "denied",
    )
    assert.equal(calls, 0)
    assert.deepEqual(
      (await search(withFields("product", "product,secret,other"), "orders", { product: "显示器" }, probe)).items,
      [{ id: 0, product: "显示器" }],
    )
    for (const id of ["", false, null, " "])
      assert.equal(
        (await search(index, "orders", {}, { ...host, query: () => ({ items: [{ id }] }) })).status,
        "unavailable",
      )
    assert.equal(
      (
        await search(
          index,
          "orders",
          {},
          {
            ...host,
            query: () => {
              throw null
            },
          },
        )
      ).status,
      "unavailable",
    )
    assert.equal(
      (await search(index, "orders", {}, { ...host, query: () => ({ items: [], next: 1 }) })).status,
      "more",
    )
    assert.equal(
      (await search(index, "orders", {}, { ...host, query: () => ({ items: [], next: -1 }) })).status,
      "unavailable",
    )
    assert.equal((await fetch(origin + "/api/orders?bogus=1")).status, 400)
    const without = catalog(index.rows.map((r) => ({ ...r, search: undefined })))
    assert.equal((await search(without, "orders", {}, host)).status, "navigate")
    assert.equal((await search(index, "unknown", {}, host)).status, "unknown")
    assert.deepEqual((await search(index, "orders", {}, host)).items, [{ id: "O7" }])
    assert.equal(
      (
        await search(
          index,
          "orders",
          {},
          {
            ...host,
            query: () => {
              account = "B"
              return { items: [] }
            },
          },
        )
      ).status,
      "denied",
    )
    const h = local(
      () => true,
      () => {
        throw Error("timeout")
      },
    )
    const result = await h.ops.begin().propose({ action: "todo.move", due: "周五" })
    assert.equal(result.status, "unverified")
    assert.deepEqual(
      h.read().receipts.map((r) => r.requestId),
      [result.requestId],
    )
    return { result, confirmed: h.read().receipts }
  })
  await run("EX-08", async () => {
    const prefix = '<Interface version="1" revision="r1" />\n'
    assert.throws(() => parse(prefix + '<Capability id="x" visibility="" />'))
    for (const id of [".", "..", "a..b"]) assert.throws(() => parse(prefix + '<Capability id="' + id + '" />'))
    const dotted = json(config)
    dotted.sources = dotted.sources.map((x) => resolve("examples/interface-host", x))
    const dottedCap = dotted.public.find((x) => x.id === "share")
    dottedCap.id = "orders.list"
    dottedCap.detailRows.unshift({kind:"Capability", id:dottedCap.id, purpose:"为选中的任务设置共享范围"})
    save("dotted", dotted)
    const dotDir = join(dir, "dotted"),
      dotConfig = join(dir, "dotted.json")
    build(dotConfig, dotDir)
    const loaded = await discover((path) => read(join(dotDir, path)))
    const dottedPart = await loaded.detail("orders.list", () => true)
    assert(dottedPart.some((x) => x.id === "share.send"))
    assert.equal(dottedPart.find(x=>x.id==="orders.list")?.purpose, "为选中的任务设置共享范围")
    const indexBefore = read(join(dotDir, "interface/index.md"))
    const taskPage = indexBefore.match(/\]\(([^)]+\/tasks\/[^)]+)\)/)[1]
    const branch = read(join(dotDir, taskPage))
    assert(!branch.includes("历史订单") && branch.includes('id="todo.archive"'))
    const detailLink = branch.match(/\[orders.list 详情\]\(([^)#]+)#orders.list\)/)[1]
    assert.deepEqual(parse(read(join(dotDir, detailLink))), dottedPart)
    assert(!indexBefore.includes("todo.archive"))
    assert(!read(join(dotDir,"llms.txt")).includes("/tasks"))
    assert(!indexBefore.includes("purpose="))
    const inlinePurpose = structuredClone(dotted)
    inlinePurpose.public.find(x=>x.id==="orders.list").purpose="不能发布到索引"
    save("inline-purpose", inlinePurpose)
    assert.throws(()=>build(join(dir,"inline-purpose.json"),dotDir), /purpose requires a detail/)
    assert.equal(read(join(dotDir, "interface/index.md")), indexBefore)
    for (const conflict of ["hidden", "todo.archive", "files"]) {
      const bad = structuredClone(dotted)
      bad.public.push({kind:"Capability",id:"hidden",visibility:"forbidden"})
      bad.public.find(x=>x.id==="orders.list").detailRows.push({kind:"Lookup",id:conflict})
      save("invalid-owner",bad)
      assert.throws(()=>build(join(dir,"invalid-owner.json"),dotDir), /wrong detail owner/)
      assert.equal(read(join(dotDir, "interface/index.md")), indexBefore)
    }
    dotted.public = dotted.public.filter((x) => x.id !== "orders.list")
    save("dotted", dotted)
    const retired = build(dotConfig, dotDir)
    assert.equal(retired.removed.filter(p => p.startsWith("interface/detail-")).length, 1)
    assert(retired.removed.some(p => p.includes("browse-")))
    for (const path of retired.removed) assert(!existsSync(join(dotDir, path)))
    for (const path of ["llms.txt", "interface/index.md", "draft.json"]) {
      const root = mkdtempSync(join(dir, "links-"))
      mkdirSync(join(root, "interface"))
      const link = join(root, path),
        dest = join(root, "absent")
      symlinkSync(dest, link)
      assert.throws(() => (path === "draft.json" ? scan(root, link) : build(config, root)), /unsafe output/)
      assert(lstatSync(link).isSymbolicLink())
      assert(!existsSync(dest))
    }
    const fixture = join(dir, "site"),
      cfg = join(fixture, "interface.json")
    mkdirSync(fixture)
    const src = join(fixture, "index.html")
    writeFileSync(src, '<a href="/orders">orders</a><button data-capability="search">Search</button>')
    const draft = scan(fixture, cfg)
    assert(draft.inventory[0].controls.some((c) => c.effect === "触发操作"))
    assert(build(cfg, fixture).pending.length)
    for (const row of draft.public) row.proof.reviewed = true
    writeFileSync(cfg, JSON.stringify(draft))
    const reviewed = build(cfg, fixture)
    assert.deepEqual(reviewed.pending, [])
    assert(parse(read(join(fixture, reviewed.catalogPath))).some((r) => r.kind === "Control" && r.effect === "触发操作"))
    writeFileSync(src, '<a href="/purchases">orders</a>')
    const change = scan(fixture, cfg)
    assert(!change.public.some((r) => r.page === "/orders"))
    assert(change.public.some((r) => r.page === "/purchases"))
    assert(change.removed.some((id) => id.startsWith("control-")))
    const ax = await capture(origin, chrome)
    assert(ax.roles.includes("button"))
    save("capture", ax)
    save("review", {
      sources: ["site/index.html"],
      captures: ["capture.json"],
      entry: "/custom/menu.md",
      public: [
        {
          kind: "Capability",
          id: "find",
          label: "查找",
          page: "/",
          proof: { reviewed: true, dom: "search", role: "button" },
        },
        { kind: "Capability", id: "orders", label: "旧订单", page: "/purchases", proof: { reviewed: true } },
      ],
    })
    const switching = join(dir, "switching")
    build(config, switching)
    const withoutShare = json(config)
    withoutShare.sources = withoutShare.sources.map((src) => resolve("examples/interface-host", src))
    withoutShare.public = withoutShare.public.filter((r) => r.id !== "share")
    save("no-share", withoutShare)
    const updated = build(join(dir, "no-share.json"), switching)
    assert.equal(updated.removed.filter(p => p.startsWith("interface/share-")).length, 1)
    assert(updated.removed.some(p => p.includes("browse-")))
    for (const path of updated.removed) assert(!existsSync(join(switching, path)))
    const review = join(dir, "review.json"),
      out = join(dir, "out")
    mkdirSync(out)
    const manual = "# 业务说明\n\n- [界面能力](/custom/menu.md)\n"
    writeFileSync(join(out, "llms.txt"), manual)
    const a = build(review, out)
    assert.deepEqual(a.pending, [])
    assert.deepEqual(build(review, out, { check: true }).changed, [])
    const edited = json(review)
    edited.public.pop()
    edited.public[0].search = "文件名"
    save("review", edited)
    assert.throws(() => build(review, out, { check: true }))
    assert.throws(() =>
      build(review, out, {
        beforeSwitch() {
          throw Error("interrupt")
        },
      }),
    )
    assert.equal((await discover((p) => read(join(out, p)))).revision, a.revision)
    const b = build(review, out)
    assert.notEqual(a.revision, b.revision)
    assert.equal(read(join(out, "llms.txt")), manual)
    const clean = join(dir, "clean")
    build(review, clean)
    assert.equal(read(join(clean, b.path)), read(join(out, b.path)))
    const body = read(join(out, b.path))
    assert(!body.includes("旧订单"))
    for (const bad of [
      "import x",
      '<Action id="x" ref="missing" effect="x" confirm="none" />',
      "<x a={1} />",
      '<Live window="w" />',
      "<script>alert(1)</script>",
    ])
      assert.throws(() => parse(body + bad))
    assert.deepEqual(parse(body + "<Unknown />"), parse(body))
    await assert.rejects(discover(() => "- [界面能力](/../bad.md)"))
    const mixed = await discover((path) =>
      path.includes("share-") ? read(join(dir, path)).replace(index.revision, "old") : read(join(dir, path)),
    )
    await assert.rejects(mixed.detail("share", () => true))
    build("apps/demo-todo/interface.json", "apps/demo-todo/dist", { check: true })
    return { a, b, roles: ax.roles }
  })
} finally {
  // EX-09 performs synchronous offline installs and compiler invocations.
  // Dispose all interactive resources before blocking the event loop.
  const closing = new Promise((resolve, reject) =>
    web.close(error => error ? reject(error) : resolve()),
  )
  web.closeAllConnections()
  await Promise.all([browser.close(), vite?.close(), todoPreview?.close(), closing])
}

await run("EX-09", async () => {
  const installed = join(dir, "skills", "omniui")
  cpSync("skills/omniui", installed, { recursive: true })
  const entry = readFileSync(join(installed, "SKILL.md"), "utf8")
  assert.ok(entry.includes("(references/voice-validation.md)"))
  for (const [, file] of entry.matchAll(/\]\((references\/[\w.-]+\.md)(?:#[^)]*)?\)/g)) {
    assert.ok(readFileSync(join(installed, file), "utf8").trim(), `Missing Skill reference ${file}`)
  }
  execFileSync(process.execPath, [join(installed, "examples/check-scan.mjs")], { cwd: dir, stdio: "inherit" })
  execFileSync(process.execPath, [join(installed, "examples/check-directory.mjs")], { cwd: dir, stdio: "inherit" })
  execFileSync(process.execPath, [join(installed, "examples/check-vocabulary.mjs")], { cwd: dir, stdio: "inherit" })
  execFileSync(process.execPath, [join(installed, "examples/check-audit.mjs")], { cwd: dir, stdio: "inherit" })
  execFileSync(process.execPath, [join(installed, "examples/check-selection.mjs")], { cwd: dir, stdio: "inherit" })
  const fixture = "scripts/interface-consumer.mts"
  mkdirSync(join(dir, "scripts"), { recursive: true })
  cpSync(fixture, join(dir, fixture))
  const typechecks = []
  for (const [module, resolution] of [["ESNext", "Bundler"], ["NodeNext", "NodeNext"]]) {
    execFileSync(process.execPath, [
      resolve("node_modules/typescript/bin/tsc"), "--strict", "--exactOptionalPropertyTypes",
      "--target", "ES2020", "--module", module, "--moduleResolution", resolution,
      "--typeRoots", "./no-ambient-types", resolution === "Bundler" ? "--noEmit" : "--noEmitOnError", fixture,
    ], { cwd: dir, stdio: "inherit" })
    typechecks.push(resolution)
    console.log("Standalone Skill strict typecheck passed:", resolution)
  }
  execFileSync(process.execPath, ["scripts/interface-consumer.mjs"], { cwd: dir, stdio: "inherit" })
  console.log("Standalone Skill compiled consumer passed")
  const result = JSON.parse(
    execFileSync(process.execPath, [join(installed, "scripts/cli.mjs"), "read", dir, "订单"], {
      cwd: dir,
      encoding: "utf8",
    }),
  )
  assert.equal(result[0].id, "orders")
  for (const path of [
    "packages/shadcn/package.json",
    "public/r/index.json",
    "apps/demo-todo/public/r/index.json",
    ".github/workflows/shadcn-registry-pages.yml",
  ])
    assert(!existsSync(path))
  for (const path of [
    "package.json",
    "package-lock.json",
    ".github/workflows/publish.yml",
    "scripts/pack-release.mjs",
    "docs/release.md",
  ])
    assert(!read(path).includes("shadcn"))
  const log = execFileSync(process.execPath, ["scripts/pack-release.mjs"], { encoding: "utf8" })
  const packed = log.match(/Verified release tarballs: (.*)/)[1]
  const list = readdirSync(packed).filter((x) => x.endsWith(".tgz"))
  assert.equal(list.length, 2)
  assert(log.includes("NodeNext"))
  return { list, isolated: true, typechecks, consumer: log.split("\n").filter((x) => x.includes("typecheck passed")) }
})
assert.equal(results.length, 9)
console.log("Interface E2E: 9/9")
