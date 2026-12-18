import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { createServer } from "node:net"
import { basename, resolve } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const bridge = process.argv.includes("--bridge")
const repo = fileURLToPath(new URL("../../../", import.meta.url))
const root = resolve(repo, bridge ? "examples/react-ai-bridge" : "apps/demo-todo")
const local = resolve(repo, ".omni-local")
const model = process.env.OMNI_MLX_MODEL || (existsSync(local + "/model-path") && readFileSync(local + "/model-path", "utf8").trim())
const python = process.env.OMNI_PYTHON || local + "/env/bin/python"
const speech = process.env.OMNI_SENSEVOICE_DIR || local + "/sensevoice"
if (!model || !existsSync(model + "/config.json") || !existsSync(python)) {
  throw new Error("请按 docs/guides/continuous-interaction.zh-CN.md 配置本地 MLX 模型和 Python 环境。")
}
if (!bridge && ![speech + "/model.int8.onnx", speech + "/tokens.txt"].every(existsSync)) {
  throw new Error("请按 docs/guides/continuous-interaction.zh-CN.md 配置本地 SenseVoice。")
}

const host = "127.0.0.1"
const probe = createServer()
await new Promise((ok, fail) => probe.once("error", fail).listen(0, host, ok))
const port = probe.address().port
await new Promise(ok => probe.close(ok))
const inference = spawn(python, ["-m", "mlx_lm", "server", "--model", model, "--host", host,
  "--port", String(port), "--temp", "0", "--max-tokens", bridge ? "128" : "512"], {
  env: { ...process.env, HF_HUB_OFFLINE: "1" }, stdio: "inherit",
})
let stopping = false
let vite
async function stop(code) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  inference.kill()
  await vite?.close()
}
process.once("SIGINT", () => void stop(0))
process.once("SIGTERM", () => void stop(0))
inference.once("exit", code => void stop(code || 1))
inference.once("error", error => { console.error(error.message); void stop(1) })
try {
  const deadline = Date.now() + 90000
  while (!stopping) {
    if (Date.now() > deadline) throw new Error("本机模型启动超时")
    const response = await fetch("http://" + host + ":" + port + "/health", { signal: AbortSignal.timeout(1500) }).catch(() => undefined)
    if (response?.ok) break
    await wait(350)
  }
  if (!stopping) {
    Object.assign(process.env, { OMNI_MLX_PORT: String(port), OMNI_MODEL_LABEL: basename(model),
      OMNI_SENSEVOICE_DIR: speech, OMNI_PYTHON: python })
    const { createServer: createVite } = await import("vite")
    vite = await createVite({ root, server: { host, port: Number(process.env.OMNI_DEMO_PORT || (bridge ? 5194 : 5173)) } })
    if (stopping) await vite.close()
    else {
      await vite.listen()
      vite.printUrls()
    }
  }
} catch (error) {
  await stop(1)
  throw error
}
