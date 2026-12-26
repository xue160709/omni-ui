// Optional offline smoke. Uses the host's existing MLX environment and synthetic example records.
import { spawn } from "node:child_process"
import { chromium } from "playwright-core"
import assert from "node:assert/strict"
import { once } from "node:events"
import { setTimeout as wait } from "node:timers/promises"
import { createServer } from "node:net"
const probe = createServer()
probe.listen(0, "127.0.0.1")
await once(probe, "listening")
const port = probe.address().port
await new Promise((ok) => probe.close(ok))
const demo = spawn(process.execPath, ["apps/demo-todo/scripts/local-demo.mjs", "--bridge"], {
  env: { ...process.env, OMNI_DEMO_PORT: String(port), HF_HUB_OFFLINE: "1" },
  stdio: "inherit",
})
const base = "http://127.0.0.1:" + port
let browser
try {
  const deadline = Date.now() + 95000
  while (!(await fetch(base).catch(() => null))?.ok) {
    if (demo.exitCode !== null || Date.now() > deadline) throw Error("MLX preview failed")
    await wait(500)
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  })
  const page = await browser.newPage()
  await page.goto(base, { waitUntil: "networkidle" })
  const click = (name) => page.getByRole("button", { name }).click()
  await click(/写周报/)
  await click("改到周五")
  await page.locator(".metrics").waitFor({ timeout: 50000 })
  const result = JSON.parse(await page.locator("pre").textContent())
  console.log(JSON.stringify({ proposal: result.proposal, status: result.receipt?.status,
    elapsedMs: result.elapsedMs, usage: result.usage, contextBytes:Buffer.byteLength(JSON.stringify(result.context)) }))
  assert.equal(result.receipt?.status, "committed")
  assert.equal(result.proposal.target, "todo.report")
  assert.equal(result.proposal.params.due, "周五")
  await page.locator(".todo-row").first().getByText("周五").waitFor()
} finally {
  await browser?.close()
  if (demo.exitCode === null) demo.kill("SIGTERM")
}
