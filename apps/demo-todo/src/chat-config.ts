export const defaultApiUrl = "https://api.siliconflow.cn/v1"
export const defaultModel = "MiniMaxAI/MiniMax-M2.5"
export const defaultEndpoint = defaultApiUrl + "/chat/completions"

export type ChatConfig = {
  url: string
  model: string
  apiKey: string
}

const savedConfig = "omni_todo_chat_config"
const legacyKey = "siliconflow_api_key"

/** Accept an API root, a versioned base URL or the complete Chat Completions endpoint. */
export function chatEndpoint(input: string): string | undefined {
  try {
    const value = input.trim()
    if (!/^https?:\/\/[^/]/i.test(value) || /[\s\\?#]/.test(value)) return
    const url = new URL(value)
    if (url.username || url.password) return
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return
    const path = url.pathname.replace(/\/+$/, "") || "/v1"
    url.pathname = path.endsWith("/chat/completions") ? path : path + "/chat/completions"
    return url.href
  } catch {
    return undefined
  }
}

export function readChatConfig(): ChatConfig {
  const defaults = { url: defaultApiUrl, model: defaultModel, apiKey: "" }
  try {
    const stored = window.localStorage.getItem(savedConfig)
    if (!stored) return { ...defaults, apiKey: window.localStorage.getItem(legacyKey) ?? "" }
    const config = JSON.parse(stored)
    if (
      typeof config.url !== "string" ||
      !chatEndpoint(config.url) ||
      typeof config.model !== "string" ||
      !config.model.trim() ||
      typeof config.apiKey !== "string"
    ) {
      return defaults
    }
    return { url: config.url, model: config.model, apiKey: config.apiKey }
  } catch {
    return defaults
  }
}

export function saveChatConfig(config: ChatConfig) {
  // Keep the original storage format for the unmodified SiliconFlow preset.
  // Custom connections are persisted together so a key never follows an unrelated URL.
  if (config.url === defaultApiUrl && config.model === defaultModel) {
    if (config.apiKey) window.localStorage.setItem(legacyKey, config.apiKey)
    else window.localStorage.removeItem(legacyKey)
    window.localStorage.removeItem(savedConfig)
  } else {
    window.localStorage.setItem(savedConfig, JSON.stringify(config))
    window.localStorage.removeItem(legacyKey)
  }
}
