#!/usr/bin/env node
import { performance } from "node:perf_hooks"
import { JSDOM } from "jsdom"

const elementCount = Number(process.env.OMNI_BENCH_ELEMENTS ?? 500)
const inputCount = Number(process.env.OMNI_BENCH_INPUTS ?? 20)

const dom = new JSDOM(`<div id="app"></div>`, {
  pretendToBeVisual: true,
  url: "http://localhost/",
})
const { window } = dom

Object.assign(globalThis, {
  window,
  document: window.document,
  Element: window.Element,
  Event: window.Event,
  FocusEvent: window.FocusEvent,
  HTMLElement: window.HTMLElement,
  HTMLAnchorElement: window.HTMLAnchorElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLSelectElement: window.HTMLSelectElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  MutationObserver: window.MutationObserver,
  Node: window.Node,
})
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: window.navigator,
})
globalThis.IS_REACT_ACT_ENVIRONMENT = true
window.IS_REACT_ACT_ENVIRONMENT = true
window.requestAnimationFrame ??= (callback) => window.setTimeout(callback, 16)
window.cancelAnimationFrame ??= (handle) => window.clearTimeout(handle)

let computedStyleCalls = 0
const originalGetComputedStyle = window.getComputedStyle.bind(window)
window.getComputedStyle = (element, pseudoElement) => {
  computedStyleCalls += 1
  return originalGetComputedStyle(element, pseudoElement)
}
globalThis.getComputedStyle = window.getComputedStyle

const React = await import("react")
const { createRoot } = await import("react-dom/client")
const { MultimodalProvider, useInteractionApi, useInteractionSnapshot } =
  await import("../packages/react/dist/index.js")

const metrics = {
  getSnapshot: undefined,
  snapshotRenderCount: 0,
}

function BenchmarkHarness() {
  const api = useInteractionApi()
  const snapshot = useInteractionSnapshot()
  metrics.getSnapshot = api.getSnapshot
  metrics.snapshotRenderCount += 1

  return React.createElement(
    React.Fragment,
    null,
    React.createElement("div", {
      "data-testid": "snapshot-version",
      "data-snapshot-version": String(snapshot.stateVersion),
    }),
    React.createElement("input", {
      "aria-label": "Bench Input",
      "data-mm-exposure": "value",
      defaultValue: "",
    }),
    ...Array.from({ length: elementCount }, (_, index) =>
      React.createElement(
        "button",
        {
          key: index,
          type: "button",
        },
        `Task ${index + 1}`
      )
    )
  )
}

async function flushRuntime() {
  await Promise.resolve()
  await new Promise((resolve) => window.setTimeout(resolve, 0))
}

const container = window.document.getElementById("app")
if (!container) throw new Error("Benchmark root was not created.")

const root = createRoot(container)
await React.act(async () => {
  root.render(
    React.createElement(
      MultimodalProvider,
      null,
      React.createElement(BenchmarkHarness)
    )
  )
  await flushRuntime()
})
await flushRuntime()

const initialSnapshot = metrics.getSnapshot?.()
if (!initialSnapshot) throw new Error("Runtime snapshot API was not captured.")

const input = window.document.querySelector("input")
if (!input) throw new Error("Benchmark input was not rendered.")

const initialRenderCount = metrics.snapshotRenderCount
computedStyleCalls = 0

const start = performance.now()
await React.act(async () => {
  for (let index = 1; index <= inputCount; index += 1) {
    input.value = "x".repeat(index)
    input.dispatchEvent(new window.Event("input", { bubbles: true }))
  }
  await flushRuntime()
})
const renderCountAfterInput = metrics.snapshotRenderCount
const latestSnapshot = metrics.getSnapshot()
const durationMs = performance.now() - start

const lazySnapshotRebuilds =
  latestSnapshot.snapshotId === initialSnapshot.snapshotId ? 0 : 1
const contextSnapshotRebuilds = renderCountAfterInput - initialRenderCount
const totalSnapshotRebuilds = contextSnapshotRebuilds + lazySnapshotRebuilds
const inputObject = latestSnapshot.visibleObjects.find(
  (object) => object.label === "Bench Input"
)

await React.act(async () => {
  root.unmount()
})

const result = {
  elements: elementCount + 1,
  interactiveObjects: initialSnapshot.visibleObjects.length,
  inputEvents: inputCount,
  totalMs: Number(durationMs.toFixed(2)),
  averageMsPerInput: Number((durationMs / inputCount).toFixed(2)),
  snapshotContextRendersDuringInput: contextSnapshotRebuilds,
  lazySnapshotRebuilds,
  totalSnapshotRebuilds,
  initialStateVersion: initialSnapshot.stateVersion,
  latestStateVersion: latestSnapshot.stateVersion,
  latestEventSequence: latestSnapshot.eventSequence,
  latestInputLength: inputObject?.state?.length,
  getComputedStyleCalls: computedStyleCalls,
  getComputedStyleCallsPerInput: Number((computedStyleCalls / inputCount).toFixed(2)),
}

console.log(JSON.stringify(result, null, 2))

if (totalSnapshotRebuilds > 2) {
  throw new Error(`Expected snapshot rebuilds <= 2, received ${totalSnapshotRebuilds}.`)
}
if (computedStyleCalls > 0) {
  throw new Error(`Expected no per-key getComputedStyle calls, received ${computedStyleCalls}.`)
}
