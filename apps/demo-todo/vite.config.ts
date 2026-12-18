import { readFileSync, readdirSync, statSync } from "node:fs"
import { spawn } from "node:child_process"
import react from "@vitejs/plugin-react"
import type { IncomingMessage, ServerResponse } from "node:http"
import path from "node:path"
import { defineConfig, loadEnv, type Plugin } from "vite"
import { chatEndpoint, defaultEndpoint, defaultModel } from "./src/chat-config"

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, __dirname, "")
  const apiKey = env.SILICONFLOW_API_KEY || process.env.SILICONFLOW_API_KEY
  const localPort = Number(env.OMNI_MLX_PORT)
  const local = Number.isInteger(localPort) && localPort > 0 && localPort <= 65535
  const speech = env.OMNI_SENSEVOICE_DIR
  const usePackageConsumerMode = process.env.OMNIUI_PACKAGE_CONSUMER === "1"

  return {
    define: {
      __OMNI_MODEL__: JSON.stringify(local ? env.OMNI_MODEL_LABEL || "MLX 本地模型" : apiKey ? defaultModel : ""),
      __OMNI_SPEECH__: JSON.stringify(!!speech),
      __OMNI_MLX__: JSON.stringify(local),
      __OMNI_SAMPLES__: JSON.stringify(command === "serve" && speech && env.OMNI_SAMPLE_DIR ?
        Object.fromEntries(readdirSync(env.OMNI_SAMPLE_DIR, { withFileTypes: true })
          .filter(f => f.isFile() && f.name.endsWith(".wav") && statSync(path.join(env.OMNI_SAMPLE_DIR, f.name)).size <= 2_000_000).slice(0, 12)
          .map(f => [f.name, readFileSync(path.join(env.OMNI_SAMPLE_DIR, f.name)).toString("base64")])) : {}),
    },
    plugins: [react(), todoChatPlugin(() => apiKey, local ? localPort : undefined, speech, env.OMNI_PYTHON || "python3")],
    resolve: usePackageConsumerMode
      ? undefined
      : {
          alias: [
            {
              find: "@xue160709/omni-ui-react/styles.css",
              replacement: path.resolve(__dirname, "../../packages/react/src/styles.css"),
            },
            {
              find: "@xue160709/omni-ui-react/voice-web",
              replacement: path.resolve(__dirname, "../../packages/react/src/voice-web.ts"),
            },
            {
              find: "@xue160709/omni-ui-core/advanced",
              replacement: path.resolve(__dirname, "../../packages/core/src/advanced.ts"),
            },
            {
              find: "@xue160709/omni-ui-core",
              replacement: path.resolve(__dirname, "../../packages/core/src/index.ts"),
            },
            {
              find: "@xue160709/omni-ui-react",
              replacement: path.resolve(__dirname, "../../packages/react/src/index.ts"),
            },
          ],
        },
    server: {
      fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.omni-local/**"] },
      host: "127.0.0.1",
      port: 5173,
    },
  }
})

function todoChatPlugin(getApiKey: () => string | undefined, port: number | undefined, speech: string, python: string): Plugin {
  const middleware = async (
    req: IncomingMessage,
    res: ServerResponse,
    next: (error?: unknown) => void
  ) => {
    if (req.method !== "POST" || !["/api/chat", "/api/speech"].includes(req.url ?? "")) {
      next()
      return
    }

    if (req.headers.origin && req.headers.origin !== "http://" + req.headers.host && req.headers.origin !== "https://" + req.headers.host) {
      return sendJson(res, 403, { error: "仅允许同源请求" })
    }
    if (req.url === "/api/speech") {
      if (!speech || req.headers["content-type"] !== "application/octet-stream") return sendJson(res, 400, { error: "未配置本地识别" })
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 30 * 16000 * 4) return sendJson(res, 413, { error: "音频超过 30 秒" })
        chunks.push(chunk)
      }
      if (!size || size % 4) return sendJson(res, 400, { error: "音频无效" })
      const child = spawn(python, [path.join(__dirname, "scripts/sensevoice.py"), speech], { timeout: 45000 })
      res.on("close", () => { if (!child.killed && child.exitCode === null) child.kill() })
      let text = ""
      child.stdout.on("data", chunk => { text += chunk })
      child.stderr.resume()
      child.stdin.on("error", () => {})
      child.on("error", () => { if (!res.writableEnded) sendJson(res, 500, { error: "无法启动识别服务" }) })
      child.on("close", code => {
        if (!res.writableEnded && !res.destroyed) sendJson(res, code === 0 ? 200 : 500,
          code === 0 ? { text: text.trim() } : { error: "语音识别失败，请检查模型配置" })
      })
      child.stdin.end(Buffer.concat(chunks))
      return
    }
    try {
      const body = await readJsonBody(req)
      const requested = body.endpoint === undefined ? defaultEndpoint : body.endpoint
      const endpoint = port ? "http://127.0.0.1:" + port + "/v1/chat/completions"
        : typeof requested === "string" ? chatEndpoint(requested) : undefined
      if (!endpoint) return sendJson(res, 400, { error: "无效的模型接口地址" })
      if (!port && endpoint !== defaultEndpoint &&
          (!req.headers.origin || req.headers["content-type"]?.split(";")[0] !== "application/json")) {
        return sendJson(res, 403, { error: "自定义接口仅允许同源 JSON 请求" })
      }

      // Never forward the server's SiliconFlow credential to a custom endpoint.
      const requestApiKey = readHeader(req.headers["x-siliconflow-api-key"])?.trim()
      const apiKey = requestApiKey || (endpoint === defaultEndpoint ? getApiKey() : undefined)
      if (!apiKey && !port) return sendJson(res, 400, { error: "请先在设置页填写 API Key。" })
      const messages = Array.isArray(body.messages) ? body.messages : []

      if (messages.length === 0) {
        sendJson(res, 400, { error: "messages 不能为空" })
        return
      }

      const controller = new AbortController()
      res.on("close", () => controller.abort())
      const upstream = await fetch(endpoint, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]),
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          ...(!port ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: port ? "default_model" : typeof body.model === "string" && body.model.trim() ? body.model.trim() : defaultModel,
          messages,
        }),
      })
      const text = await upstream.text()

      res.statusCode = upstream.status
      res.setHeader("Content-Type", "application/json; charset=utf-8")
      res.setHeader("Cache-Control", "no-store")
      res.end(text)
    } catch (error) {
      sendJson(res, 500, {
        error: error instanceof Error ? error.message : "LLM 请求失败",
      })
    }
  }

  return {
    name: "todo-chat-proxy",
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const text = await new Promise<string>((resolve, reject) => {
    let body = ""
    req.setEncoding("utf8")
    req.on("data", (chunk: string) => {
      body += chunk
      if (body.length > 1_000_000) {
        reject(new Error("请求体过大"))
        req.destroy()
      }
    })
    req.on("end", () => resolve(body))
    req.on("error", reject)
  })

  return text ? (JSON.parse(text) as Record<string, unknown>) : {}
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
  res.statusCode = statusCode
  res.setHeader("Content-Type", "application/json")
  res.end(JSON.stringify(payload))
}

function readHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0]
  return value
}
