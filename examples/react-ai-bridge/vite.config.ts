import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { todoModel } from "./server/todo-model"

export default defineConfig(({ command }) => {
  const port = command === "serve" ? process.env.OMNI_MLX_PORT : undefined
  if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    throw new Error("OMNI_MLX_PORT 必须是可用的本机端口。")
  }
  return {
    plugins: [react(), port ? todoModel(Number(port)) : undefined],
    define: {
      __TODO_MODEL__: JSON.stringify(port ? process.env.OMNI_MODEL_LABEL || "本机 MLX" : ""),
    },
    server: {
      host: "127.0.0.1",
      fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.omni-local/**"] },
    },
  }
})
