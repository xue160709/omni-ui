import { readFileSync, readdirSync, writeFileSync, existsSync, lstatSync, renameSync, unlinkSync } from "node:fs"
import { join, relative, dirname, resolve } from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { source } from "./collect.mjs"

export function checkOutput(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat?.isSymbolicLink()) throw Error("unsafe output link")
  return stat
}

// Draft only. Do not publish labels inferred from source or runtime text.
export function scan(root, config, write = true) {
  checkOutput(dirname(resolve(config)))
  const previous = checkOutput(config) ? JSON.parse(readFileSync(config, "utf8")) : { public: [] }
  const sources = [],
    inventory = []
  function visit(dir) {
    for (const file of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = join(dir, file.name)
      if (file.name.startsWith(".") || file.isSymbolicLink()) continue
      if (file.isDirectory()) {
        if (!["node_modules", "dist", "build", "coverage", "vendor"].includes(file.name)) visit(name)
        continue
      }
      if (!/\.(?:html|tsx?|jsx?|vue|svelte|mjs)$/.test(name) || /\.(test|spec)\./.test(name)) continue
      const path = relative(dirname(resolve(config)), resolve(name))
      const { routes, declarations } = source(name)
      const code = readFileSync(name, "utf8")
      if (file.name === "index.html") routes.push("/" + relative(root, dir))
      const controls = []
      for (const match of code.matchAll(/<(button|input|select|textarea|a|MultimodalGroup)\b([^>]*)>/g)) {
        const [, tag, attrs] = match
        const component =
          [...code.slice(0, match.index).matchAll(/(?:function|const)\s+([A-Z]\w*)/g)].at(-1)?.[1] ?? file.name
        const id = attrs.match(/(?:data-capability|id|name)=["']([\w.-]+)["']/)?.[1]
        const effect =
          tag === "a"
            ? "导航"
            : tag === "button"
              ? "触发操作"
              : tag === "MultimodalGroup"
                ? "业务对象"
                : tag === "select"
                  ? "选择"
                  : "输入"
        controls.push({ component, tag, id, effect, review: "待核" })
      }
      if (!routes.length && !controls.length && !declarations.length) continue
      sources.push(path)
      inventory.push({ path, routes: [...new Set(routes)], controls, declarations })
    }
  }
  visit(root)
  const routes = new Set(inventory.flatMap((i) => i.routes))
  const rows = previous.public.filter((r) => !r.generated || (r.kind === "Capability" && routes.has(r.page)))
  const hash = (key) => createHash("sha256").update(key).digest("hex").slice(0, 12)
  // Literal destinations describe navigation, not necessarily the page containing a control.
  for (const item of inventory) {
    const page = item.path.endsWith("index.html")
      ? "/" + relative(resolve(root), dirname(resolve(dirname(config), item.path)))
      : item.routes.length === 1
        ? item.routes[0]
        : undefined
    const seen = new Set()
    for (const control of item.controls) {
      const signature = JSON.stringify([item.path, page, control])
      if (seen.has(signature)) continue
      seen.add(signature)
      const id = "control-" + hash(signature)
      const old = previous.public.find((r) => r.generated && r.id === id)
      rows.push(
        old ?? {
          kind: "Control",
          id,
          component: control.component,
          role: control.tag,
          effect: control.effect,
          page,
          generated: true,
          proof: { reviewed: false, ...(control.id ? { sourceId: control.id } : {}) },
        },
      )
    }
  }
  for (const page of routes)
    if (!rows.some((x) => x.page === page && x.kind === "Capability"))
      rows.push({
        kind: "Capability",
        id: "page-" + hash(page),
        page,
        label: page,
        generated: true,
        proof: { reviewed: false },
      })
  const removed = previous.public.filter((x) => x.generated && !rows.some((r) => r.id === x.id)).map((x) => x.id)
  const result = {
    ...previous,
    scanRoot: relative(dirname(resolve(config)), resolve(root)) || ".",
    sources,
    public: rows.sort(
      (a, b) => Number(!!a.generated) - Number(!!b.generated) || (a.generated ? a.id.localeCompare(b.id) : 0),
    ),
    inventory,
    removed,
  }
  if (write) {
    const temp = config + "." + randomUUID()
    writeFileSync(temp, JSON.stringify(result, null, 2) + "\n", { flag: "wx", mode: 0o600 })
    try {
      checkOutput(config)
      renameSync(temp, config)
    } finally {
      if (existsSync(temp)) unlinkSync(temp)
    }
  }
  return result
}
