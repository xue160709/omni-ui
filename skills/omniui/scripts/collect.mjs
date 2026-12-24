import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"

// Keep evidence local. No form values, free text, HTML or session storage in the report.
export function source(file) {
  const code = readFileSync(file, "utf8")
  const matches = (pattern) => [...new Set([...code.matchAll(pattern)].map((x) => x[1]))].sort()
  return {
    routes: matches(/(?:path|href|to)\s*[:=]\s*["'](\/[\w/-]*)["']/g),
    declarations: matches(/(?:data-capability=|actionId:\s*|^\s*)["']([\w.-]+)["'](?:\s*[:>,]|\s*$)/gm),
    controlIds: matches(/(?:data-capability|id|name)=["']([\w.-]+)["']/g),
    controls: matches(/<(button|input|a|select|textarea|MultimodalGroup)\b/g),
  }
}

export async function capture(url, executablePath) {
  const base = new URL(url)
  if (base.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname))
    throw Error("use a local preview")
  const { chromium } = createRequire(resolve("package.json"))("playwright-core")
  const browser = await chromium.launch({
    executablePath:
      executablePath ||
      process.env.CHROME_PATH ||
      (process.platform === "darwin"
        ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        : "/usr/bin/google-chrome"),
  })
  try {
    const page = await browser.newPage({ serviceWorkers: "block" })
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === base.origin && route.request().method() === "GET"
        ? route.continue()
        : route.abort(),
    )
    await page.goto(url, { waitUntil: "networkidle" })
    const dom = await page
      .locator("[data-capability],a,button,input,select,textarea,[role]")
      .evaluateAll((nodes) =>
        nodes.map((n) => ({
          tag: n.localName,
          id: n.getAttribute("data-capability"),
          role: n.getAttribute("role"),
          visible: n.getClientRects().length > 0,
        })),
      )
    const cdp = await page.context().newCDPSession(page)
    const { nodes } = await cdp.send("Accessibility.getFullAXTree")
    const roles = nodes.filter((n) => !n.ignored).map((n) => n.role.value)
    return { route: new URL(page.url()).pathname, dom, roles }
  } finally {
    await browser.close()
  }
}
