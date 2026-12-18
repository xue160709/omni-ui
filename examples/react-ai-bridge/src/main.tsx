import * as React from "react"
import { createRoot } from "react-dom/client"
import { App } from "./App"
import "./styles.css"
import "@xue160709/omni-ui-react/styles.css"

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
