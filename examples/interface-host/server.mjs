import { createServer } from "node:http"
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { resolve, join } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "../../skills/omniui/scripts/build.mjs"
import { safePath, supports } from "../../skills/omniui/scripts/interface.mjs"
const here = fileURLToPath(new URL(".", import.meta.url))
export function serve(dir, orders, { port = 0, account = () => "A", fault = () => false } = {}) {
  mkdirSync(dir, { recursive: true })
  const db = join(dir, "orders.json")
  if (!existsSync(db)) writeFileSync(db, JSON.stringify(orders))
  build(join(here, "interface.json"), dir)
  const server = createServer((req, res) => {
    const { pathname, searchParams: q } = new URL(req.url, "http://localhost")
    const send = (status, type, data) => {
      res.writeHead(status, { "Content-Type": type + "; charset=utf-8", "Cache-Control": "no-store" })
      res.end(data)
    }
    if (req.method !== "GET") return send(405, "text/plain", "read only")
    if (["/api/orders", "/api/support"].includes(pathname)) {
      const owner = account(req)
      if (!owner) return send(403, "text/plain", "denied")
      if (fault()) return send(503, "text/plain", "unavailable")
      const visible = JSON.parse(readFileSync(db, "utf8")).filter((x) => x.owner === owner)
      if (pathname === "/api/orders") {
        const filters = ["product", "from", "to"]
        if (!supports(Object.fromEntries(q), filters.join(","), { filters }) || new Set(q.keys()).size !== q.size)
          return send(400, "text/plain", "unsupported")
        const items = visible
          .filter(
            (x) =>
              x.product.includes(q.get("product") ?? "") &&
              (!q.has("from") || x.purchased >= q.get("from")) &&
              (!q.has("to") || x.purchased < q.get("to")),
          )
          .map(({ id, product, eligible }) => ({ id, product, eligible }))
        return send(200, "application/json", JSON.stringify({ items }))
      }
      const order = visible.find((x) => x.id === q.get("id"))
      return order
        ? send(
            200,
            "application/json",
            JSON.stringify({ id: order.id, service: order.eligible === true ? "可申请维修" : "资格待核" }),
          )
        : send(404, "text/plain", "missing")
    }
    try {
      if (["/", "/tasks", "/files", "/account/orders", "/support"].includes(pathname))
        return send(200, "text/html", readFileSync(join(here, "index.html")))
      if (
        [
          "/client.mjs",
          "/host.mjs",
          "/skills/omniui/scripts/session.mjs",
          "/skills/omniui/scripts/selection.mjs",
          "/skills/omniui/scripts/vocabulary.mjs",
          "/skills/omniui/scripts/interface.mjs",
        ].includes(pathname)
      )
        return send(
          200,
          "text/javascript",
          readFileSync(pathname.startsWith("/skills/") ? join(here, "../..", pathname) : join(here, pathname)),
        )
      if (pathname === "/llms.txt" || (pathname.startsWith("/interface/") && safePath(pathname).endsWith(".md")))
        return send(200, "text/plain", readFileSync(join(dir, pathname)))
    } catch {}
    send(404, "text/plain", "missing")
  })
  return new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", () => ok(server)))
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await serve(join(here, "dist"), [{ owner: "A", id: "O7", product: "显示器", eligible: true }], { port: 5197 })
  console.log("http://127.0.0.1:5197")
}
