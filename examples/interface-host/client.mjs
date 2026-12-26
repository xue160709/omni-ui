import { discover, search } from "/skills/omniui/scripts/interface.mjs"
import { tasks, reschedule } from "./host.mjs"
const $ = (s) => document.querySelector(s)
const print = (text) => ($("output").textContent = text)
async function get(path) {
  const res = await fetch(path, { redirect: "error" })
  if (!res.ok) throw Object.assign(Error("读取失败"), { code: res.status === 403 ? "denied" : "failed" })
  return res
}
const index = await discover(async (path) => (await get(path)).text())
const page = location.pathname
const button = (container, text, click) => {
  const node = document.createElement("button")
  node.textContent = text
  node.onclick = click
  $(container).append(node)
  return node
}
const windowId = crypto.randomUUID()
let epoch = 0,
  seq = 0,
  selected = [],
  generation = 0
const scope = () => ({ window: windowId, revision: index.revision, epoch, seq, page, selected })
const canShare = () => localStorage.getItem("collaboration") === "allowed"
const authorize = ({ action }) =>
  localStorage.getItem("activeWindow") === windowId &&
  (action === "share.send" ? canShare() : ["todo.archive", "todo.move", "notify"].includes(action))
const host = tasks(localStorage, scope, authorize, () => {
  if (sessionStorage.getItem("receiptFault") === "timeout") throw Error("未收到回执")
})
let reverse = false
addEventListener("storage", (e) => {
  if (["collaboration", "task-records", "activeWindow"].includes(e.key)) {
    epoch++
    reset()
    render()
  }
})
function activate() {
  if (page === "/tasks") localStorage.setItem("activeWindow", windowId)
}
activate()
addEventListener("focus", activate)
const rights = ["todo.archive", "todo.move", "notify"]
const context = (intent) => index.context(page, host.live.read().targets, { intent, allowed: rights })
function reset() {
  host.recording.cancel()
  host.ops.cancel()
  generation++
  $("aside").replaceChildren()
  print("")
}
addEventListener("pagehide", reset)
addEventListener("blur", () => {
  epoch++
  reset()
})
addEventListener("popstate", () => {
  epoch++
  reset()
  location.reload()
})
function render() {
  $("section").replaceChildren()
  if (page !== "/tasks") return
  button("section", "重排", () => {
    epoch++
    reset()
    reverse = !reverse
    render()
  })
  button("section", canShare() ? "撤回协作权限" : "授予协作权限", (e) => {
    if (!e.isTrusted) return
    localStorage.setItem("collaboration", canShare() ? "denied" : "allowed")
    epoch++
    reset()
    render()
  })
  for (const item of reverse ? host.read().items.reverse() : host.read().items) {
    const b = button(
      "section",
      item.label + " " + item.due + (item.archived ? " 已归档" : "") + (item.access.length ? " 已分享" : ""),
      () => {
        reset()
        const base = seq++
        selected = selected.includes(item.id) ? selected.filter((x) => x !== item.id) : [...selected, item.id]
        host.live.read({ base, seq, window: windowId, epoch, revision: index.revision, selected })
        render()
      },
    )
    b.dataset.id = item.id
    b.setAttribute("aria-pressed", String(selected.includes(item.id)))
  }
}
render()
async function show(result, g) {
  if (g !== generation) return
  $("aside").replaceChildren()
  if (result.status === "needs_confirmation") {
    const p = result.preview
    print(
      p.targets.map((t) => t.label + " (" + t.id + ")").join("、") +
        " · " +
        p.action +
        " " +
        (p.due ?? "") +
        " " +
        (p.recipient?.org ?? "") +
        (p.recipient?.name ?? p.recipient ?? "") +
        " " +
        (p.access ?? ""),
    )
    button("aside", "确认", async (e) => {
      if (e.isTrusted) await show(await result.approve(), g)
    })
    button("aside", "取消", () => {
      result.cancel()
      reset()
      print("已取消")
    })
  } else {
    render()
    print(result.status + " " + (result.requestId ?? ""))
    if (result.status === "unverified")
      button("aside", "核对回执", () => {
        const record = host.receipt(result.requestId)
        print(record?.committed ? "已核实 " + record.requestId : "待核")
        $("aside").replaceChildren()
      })
  }
}
async function task(text, g) {
  const turn = host.ops.begin()
  const last = text.trim()
  if (/^(?:(?:三条归档[，,]?)?不对[，,]?(?:改成)?)?(?:把这个)?(?:只读)?分享给法务[。！!]?$/.test(last)) {
    if (!context("share").controls.some((c) => c.id === "share") || !selected.length) return print("请选择任务")
    if (!canShare()) return print("没有分享权限")
    const details = await index.detail("share", canShare)
    if (g !== generation || !details.some((r) => r.id === "share.send")) return
    const matches = await host.recipients(last.includes("法务") ? "法务" : last)
    if (g !== generation || !canShare()) return
    print("请选择接收方")
    for (const r of matches)
      button("aside", r.org + r.name, async () =>
        show(await turn.propose({ action: "share.send", recipient: r.id }), g),
      )
    return
  }
  const proposal = /^(?:三条归档|归档(?:这项|这条)?)[。！!]?$/.test(last)
    ? { action: "todo.archive" }
    : reschedule(last)
  if (!proposal) {
    turn.cancel()
    return print("clarify · 请明确操作和日期")
  }
  if (!context().controls.some((c) => c.id === proposal.action)) return print("请选择任务")
  await show(await turn.propose(proposal), g)
}
async function commerce(text, g) {
  const orders = index.find("订单")[0],
    support = index.find("售后")[0]
  if (!orders) return print("入口待核")
  if (text.includes("在哪") && !/显示器|键盘|手机/.test(text)) return print(orders.page)
  const product = text.match(/显示器|键盘|手机/)?.[0]
  if (!product) return print("请指定商品")
  const result = await search(
    index,
    orders.id,
    { product },
    {
      policies: { orders: { filters: ["product", "from", "to"], returns: ["product", "eligible"] } },
      scope: () => generation,
      canRead: () => true,
      query: async (id, filters) => (await get("/api/" + id + "?" + new URLSearchParams(filters))).json(),
    },
  )
  if (g !== generation) return
  if (result.status === "choose") {
    print("请选择订单")
    for (const item of result.items) button("aside", item.id + " " + item.product, () => openOrder(item))
    return
  }
  if (result.status !== "found")
    return print(
      {
        choose: "请选择订单",
        denied: "请登录",
        empty: "无匹配",
        more: "此页无匹配，仍有下一页",
        unsupported: "不支持该筛选",
        unavailable: "查询未完成，请重试",
        navigate: orders.page,
      }[result.status] ?? "待核",
    )
  return openOrder(result.items[0])
  async function openOrder(item) {
    if (g !== generation) return
    $("aside").replaceChildren()
    if (!text.includes("售后") || !support) return print(item.id + " " + item.product)
    const answer = await (await get("/api/support?id=" + encodeURIComponent(item.id))).json()
    if (g !== generation) return
    history.pushState(null, "", support.page + "?id=" + encodeURIComponent(answer.id))
    print(answer.id + " " + item.product + " " + answer.service)
  }
}
$("form").onsubmit = async (event) => {
  event.preventDefault()
  reset()
  const g = generation
  try {
    await (page === "/tasks" ? task : commerce)($("input").value, g)
  } catch {
    if (g === generation) print("读取失败，请重试")
  }
}
if (page === "/files") print("请在授权桌面会话中查询文件")

// The local recognizer supplies a monotonic utterance sequence independent of its source.
if (page === "/tasks") {
  let last = 0, handle
  addEventListener("transcript", async ({ detail: event }) => {
    if (!Number.isSafeInteger(event.seq) || event.seq <= 0) return
    if (event.type === "start" && event.seq > last) {
      reset()
      last = event.seq
      handle = host.recording.start(event.source)
      print("收音中")
    } else if (handle && last === event.seq) {
      if (event.type === "partial") {
        const text = handle.interim(event.text)
        if (text !== undefined) print(text)
      }
      if (event.type === "cancel") {
        reset()
        handle = undefined
        print("已取消")
      }
      if (event.type === "stop") {
        handle.stop()
        print("已停止")
      }
      if (event.type === "final") {
        const g = generation
        const pending = handle.final(event.text)
        if (!pending) return
        handle = undefined
        const result = await pending
        if (g === generation && result) await show(result, g)
      }
    }
  })
}
