import { afterEach, describe, expect, it, vi } from "vitest"
import { createWebSpeechAdapter } from "../src/voice-web"
import type { VoiceInput } from "@xue160709/omni-ui-core/advanced"

const result = (transcript: string, isFinal = true) =>
  Object.assign([{ transcript, confidence: 0.9 }], { isFinal })

function fixture() {
  const instances: Recognition[] = []
  class Recognition {
    onresult?: (event: { results: ReturnType<typeof result>[]; resultIndex?: number }) => void
    onend?: () => void
    onerror?: (event: { error: string }) => void
    onspeechstart?: () => void
    onspeechend?: () => void
    start = () => { instances.push(this) }
    stop = vi.fn()
    abort = vi.fn()
  }
  const inputs: VoiceInput[] = []
  const onError = vi.fn()
  vi.stubGlobal("SpeechRecognition", Recognition)
  const adapter = createWebSpeechAdapter({ window, onError, continuous: true })
  adapter.subscribe(input => inputs.push(input))
  return { adapter, instances, inputs, onError }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("Web Speech recognition boundaries", () => {
  it("does not execute late events from a replaced recognizer or restart it", () => {
    vi.useFakeTimers()
    const { adapter, instances, inputs, onError } = fixture()
    adapter.start()
    const old = instances[0]
    adapter.start()
    old.onresult?.({ results: [result("旧指令")] })
    old.onerror?.({ error: "network" })
    old.onend?.()
    vi.advanceTimersByTime(500)
    instances[1].onresult?.({ results: [result("新指令")] })
    expect(inputs.map(input => input.text)).toEqual(["新指令"])
    expect(instances).toHaveLength(2)
    expect(onError).not.toHaveBeenCalled()
    adapter.stop()
    expect(instances[1].stop).toHaveBeenCalledOnce()
  })

  it("drops aborted results while allowing a normal stop to flush the last final", () => {
    const { adapter, instances, inputs } = fixture()
    const controller = new AbortController()
    adapter.start({ signal: controller.signal })
    controller.abort()
    instances[0].onresult?.({ results: [result("取消的指令")] })
    adapter.start()
    adapter.stop()
    instances[1].onresult?.({ results: [result("完整指令")] })
    expect(inputs.map(input => input.text)).toEqual(["完整指令"])
    expect(instances[0].abort).toHaveBeenCalledOnce()
  })

  it("only emits each final result index once while allowing interim revisions and repeated words", () => {
    const { adapter, instances, inputs } = fixture()
    adapter.start()
    const instance = instances[0]
    instance.onresult?.({ results: [result("打", false)] })
    instance.onresult?.({ results: [result("打开", false)] })
    instance.onresult?.({ results: [result("打开")] })
    instance.onresult?.({ resultIndex: 0, results: [result("打开"), result("打开")] })
    expect(inputs.map(input => [input.kind, input.text])).toEqual([
      ["partial", "打"], ["partial", "打开"], ["final", "打开"], ["final", "打开"],
    ])
    adapter.stop()
  })

  it("isolates speech segments and preserves actual speech end before a delayed result", () => {
    vi.useFakeTimers()
    vi.setSystemTime(100)
    const { adapter, instances, inputs } = fixture()
    adapter.start()
    const instance = instances[0]
    vi.setSystemTime(1000)
    instance.onspeechstart?.()
    vi.setSystemTime(1500)
    instance.onspeechend?.()
    vi.setSystemTime(2800)
    instance.onresult?.({ results: [result("一")] })
    vi.setSystemTime(4000)
    instance.onspeechstart?.()
    instance.onresult?.({ resultIndex: 1, results: [result("一"), result("二")] })
    expect(inputs[0]).toMatchObject({ startedAt: 1000, endedAt: 1500, receivedAt: 2800 })
    expect(inputs[1]).toMatchObject({ startedAt: 4000, endedAt: 4000 })
    adapter.stop()
  })
})
