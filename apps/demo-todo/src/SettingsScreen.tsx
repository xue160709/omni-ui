import * as React from "react"
import { chatEndpoint, defaultApiUrl, defaultEndpoint, defaultModel, type ChatConfig } from "./chat-config"

export function SettingsScreen(props: {
  config: ChatConfig
  serverModel: string
  localModel: boolean
  onSave: (config: ChatConfig) => void
}) {
  const [draft, setDraft] = React.useState(props.config)
  const [saved, setSaved] = React.useState(false)
  const [error, setError] = React.useState("")
  const endpoint = chatEndpoint(draft.url)
  const serverKey = !!props.serverModel && endpoint === defaultEndpoint
  const dirty =
    draft.url !== props.config.url || draft.model !== props.config.model || draft.apiKey !== props.config.apiKey
  const configured =
    props.localModel ||
    !!props.config.apiKey ||
    (!!props.serverModel && chatEndpoint(props.config.url) === defaultEndpoint)

  function edit(field: keyof ChatConfig, value: string) {
    const changedEndpoint = field === "url" && chatEndpoint(value) !== endpoint
    setDraft({ ...draft, [field]: value, ...(changedEndpoint ? { apiKey: "" } : {}) })
    setSaved(false)
    setError("")
  }

  function save(event: React.FormEvent) {
    event.preventDefault()
    if (!endpoint) return setError("请输入有效的 HTTPS 地址。本机 localhost 或 127.0.0.1 可使用 HTTP。")
    if (!draft.model.trim()) return setError("请填写模型名称。")
    const config = { url: draft.url.trim(), model: draft.model.trim(), apiKey: draft.apiKey.trim() }
    try {
      props.onSave(config)
      setDraft(config)
      setError("")
      setSaved(true)
    } catch {
      setError("保存失败，请检查浏览器是否允许本地存储。")
    }
  }

  return (
    <div className="page-flow" data-mm-ignore="true">
      <section className="panel">
        <div className="section-header">
          <h2>{props.localModel ? "本机 MLX" : "模型服务"}</h2>
          <span className={configured ? "status-dot active" : "status-dot"} />
        </div>
        {props.localModel ? (
          <p>当前模型在本机运行，无需 API Key。</p>
        ) : (
          <form className="settings-form" onSubmit={save} noValidate>
            <label htmlFor="api-url">API URL</label>
            <input
              id="api-url"
              type="url"
              value={draft.url}
              placeholder={defaultApiUrl}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              onChange={(event) => edit("url", event.target.value)}
              aria-describedby="url-hint"
            />
            <p className="muted-copy" id="url-hint">
              支持 OpenAI 兼容接口，可填基础地址或完整的 /chat/completions 地址。
            </p>
            <label htmlFor="api-model">模型</label>
            <input
              id="api-model"
              value={draft.model}
              placeholder={defaultModel}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              onChange={(event) => edit("model", event.target.value)}
            />
            <label htmlFor="api-key">API Key</label>
            <input
              id="api-key"
              type="password"
              autoComplete="off"
              value={draft.apiKey}
              placeholder={serverKey ? "留空使用服务端硅基流动密钥" : "输入 API Key"}
              aria-describedby="key-hint"
              onChange={(event) => edit("apiKey", event.target.value)}
            />
            <p className="muted-copy" id="key-hint">
              密钥保存在当前浏览器。更换接口地址后请重新填写。
            </p>
            <button type="submit" className="button button-primary">
              保存
            </button>
            {error ? (
              <p role="alert" className="settings-error">
                {error}
              </p>
            ) : (
              <p className="form-status" aria-live="polite">
                {dirty ? "有改动，尚未保存" : saved ? "已保存到本机" : configured ? "已配置" : "未配置"}
              </p>
            )}
          </form>
        )}
      </section>
      <section className="panel">
        <dl className="settings-list">
          <div>
            <dt>当前模型</dt>
            <dd>{props.localModel ? props.serverModel : props.config.model}</dd>
          </div>
          <div>
            <dt>请求地址</dt>
            <dd>{props.localModel ? "/api/chat" : chatEndpoint(props.config.url)}</dd>
          </div>
        </dl>
      </section>
    </div>
  )
}
