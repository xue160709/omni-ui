import {
  readdirSync,
  readFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  writeFileSync,
  lstatSync,
  unlinkSync,
} from "node:fs"
import { dirname, resolve, relative, sep } from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { parse, entry, safePath } from "./interface.mjs"
import { scan, checkOutput, configuredRoots } from "./scan.mjs"
import { source, routePath } from "./collect.mjs"

const start = "<!-- interface:start -->",
  end = "<!-- interface:end -->"
const read = (p) => readFileSync(p, "utf8")
const digest = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16)
function serialize(row) {
  const { kind, ...props } = row
  if (!["Control", "Template", "Capability", "Action", "Lookup"].includes(kind))
    throw Error("private or unknown kind")
  const attrs = Object.keys(props)
    .sort()
    .map((key) => {
      if (!/^[a-zA-Z]+$/.test(key) || typeof props[key] !== "string" || /["<>\r\n]/.test(props[key]))
        throw Error("invalid public field")
      return key + '="' + props[key] + '"'
    })
  return "<" + kind + " " + attrs.join(" ") + " />"
}

export function build(config, output, { check = false, beforeSwitch } = {}) {
  const root = resolve(output),
    cfg = JSON.parse(read(config)),
    local = (p) => resolve(dirname(config), p)
  checkOutput(root)
  const roots = configuredRoots(config, cfg)
  if (roots) {
    const fresh = scan(roots, config, false)
    if (JSON.stringify(fresh.inventory) !== JSON.stringify(cfg.inventory))
      throw Error("source drift: rescan and review")
  }
  const evidence = (cfg.sources ?? []).map((p) => source(local(p)))
  const pages = (cfg.captures ?? []).map((p) => {
    const page = JSON.parse(read(local(p)))
    const route = routePath(page.route)
    if (!route) throw Error("unsupported capture route")
    return { ...page, route }
  })
  const pending = [],
    rows = [],
    details = new Map()
  function target(path) {
    const full = resolve(root, "." + safePath(path))
    for (let file = full; file !== root; file = dirname(file)) {
      if (!relative(root, file) || relative(root, file).startsWith(".." + sep)) throw Error("unsafe output")
      checkOutput(file)
    }
    return full
  }
  const llms = resolve(root, "llms.txt")
  checkOutput(llms)
  const original = existsSync(llms)
    ? read(llms)
    : "# Application interface\n\n> 公开功能与页面索引。个人数据只在授权会话内查询。\n\n## Discovery\n"
  const blocks = original.split(start)
  if (
    blocks.length > 2 ||
    original.split(end).length !== blocks.length ||
    (blocks.length === 2 && !blocks[1].includes(end))
  )
    throw Error("invalid managed block")
  const manual = blocks.length === 2 ? blocks[0] + blocks[1].split(end)[1] : original
  const existing = entry(manual)
  const path = safePath(existing ?? cfg.entry ?? "/interface/index.md")
  if (!path.endsWith(".md") || (existing && cfg.entry && existing !== cfg.entry)) throw Error("entry conflict")
  const index = target(path)
  const mark = "<!-- generated interface v1 -->"
  if (existsSync(index) && !read(index).startsWith(mark + "\n")) throw Error("preserve unmanaged file")
  for (const { proof = {}, detailRows, generated, ...row } of cfg.public) {
    if (row.visibility === "forbidden") continue
    const page = pages.find((p) => p.route === row.page)
    const missing = []
    if (row.kind === "Control" && !row.page) missing.push("page")
    if (proof.sourceId && !evidence.some((e) => e.controlIds.includes(proof.sourceId))) missing.push("control")
    if (
      row.page &&
      !evidence.some((e) => e.routes.includes(row.page)) &&
      !page &&
      !cfg.inventory?.some(
        (i) => i.path.endsWith("index.html") && i.routes.includes(row.page) && existsSync(local(i.path)),
      )
    )
      missing.push("route")
    if (proof.sdk && !evidence.some((e) => e.declarations.includes(proof.sdk))) missing.push("sdk")
    if (proof.dom && !page?.dom.some((n) => n.visible && n.id === proof.dom)) missing.push("DOM")
    if (proof.role && !page?.roles.includes(proof.role)) missing.push("AX")
    if (proof.reviewed !== true || missing.length) {
      pending.push({ id: row.id, missing: missing.length ? missing : ["review"] })
      continue
    }
    if (detailRows) {
      if (!/^[\w-]+(?:\.[\w-]+)*$/.test(row.id) || details.has(row.id)) throw Error("bad detail id")
      details.set(row.id, detailRows.filter((r) => r.visibility !== "forbidden").map(serialize))
    }
    rows.push(row)
  }
  const revision = digest(JSON.stringify([rows.map(serialize), [...details]]))
  const head = mark + '\n# Interface\n<Interface version="1" revision="' + revision + '" />\n'
  const files = new Map()
  for (const row of rows) {
    if (row.detail) throw Error("use managed detailRows")
    if (!details.has(row.id)) continue
    // Stable filename encoding keeps dot-separated semantic IDs out of filesystem paths.
    const name = (row.id.includes(".") ? "detail-" + digest(row.id) : row.id) + "-" + revision + ".md"
    row.detail = "./" + name + "#" + row.id
    const file = target(path.slice(0, path.lastIndexOf("/") + 1) + name)
    if (files.has(file) || file === index) throw Error("detail name collision")
    files.set(
      file,
      head.replace(mark, mark + "\n<!-- owner " + path + " -->") +
        "## " +
        row.id +
        "\n" +
        details.get(row.id).join("\n") +
        "\n",
    )
  }
  files.set(index, head + rows.map(serialize).join("\n") + "\n")
  for (const [file, body] of files) {
    parse(body)
    if (file !== index && existsSync(file) && read(file) !== body) throw Error("detail collision or drift")
  }
  const links = rows
    .filter((r) => r.kind === "Capability" && r.page && r.visibility !== "demand")
    .map((r) => "- [" + r.id + "](" + r.page + ")")
  const block =
    start + "\n- [界面能力](" + path + ")\n" + (links.length ? "\n## Pages\n" + links.join("\n") + "\n" : "") + end
  files.set(
    llms,
    existing
      ? manual
      : blocks.length === 2
        ? blocks[0] + block + blocks[1].split(end)[1]
        : original + (original && !original.endsWith("\n") ? "\n" : "") + block + "\n",
  )
  // Only collect owned revision files of this exact index, after the pointer switch.
  const stale = []
  if (existsSync(dirname(index)))
    for (const name of readdirSync(dirname(index))) {
      if (!/^[\w-]+-[a-f0-9]{16}\.md$/.test(name)) continue
      const file = resolve(dirname(index), name)
      if (
        !files.has(file) &&
        lstatSync(file).isFile() &&
        read(file).startsWith(mark + "\n<!-- owner " + path + " -->\n")
      )
        stale.push(file)
    }
  const changed = [...files].filter(([file, body]) => !existsSync(file) || read(file) !== body)
  if (check && (changed.length || pending.length || stale.length))
    throw Error(
      "drift or pending review: " + JSON.stringify({ pending, files: changed.map(([f]) => relative(root, f)) }),
    )
  for (const [file, body] of changed) {
    if (file === index) beforeSwitch?.()
    mkdirSync(dirname(file), { recursive: true })
    const temp = file + "." + randomUUID()
    try {
      writeFileSync(temp, body, { flag: "wx" })
      checkOutput(file)
      renameSync(temp, file)
    } finally {
      if (existsSync(temp)) unlinkSync(temp)
    }
  }
  for (const file of stale) unlinkSync(file)
  return {
    path,
    revision,
    removed: stale.map((f) => relative(root, f)),
    changed: changed.map(([f]) => relative(root, f)),
    pending,
    evidence,
  }
}
