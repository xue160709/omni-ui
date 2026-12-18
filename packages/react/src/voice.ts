import type { InteractionTurn, VoiceInput } from "@xue160709/omni-ui-core/advanced"
import * as React from "react"
import { useInteractionApi } from "./runtime"

export interface VoiceAdapter {
  start(options?: { signal?: AbortSignal }): Promise<void> | void
  stop(): Promise<void> | void
  subscribe(listener: (input: VoiceInput) => void): () => void
}

export type UseVoiceAdapterOptions = {
  autoStart?: boolean
  submitFinal?: boolean
  onInput?: (input: VoiceInput) => void
  onTurn?: (turn: InteractionTurn) => void
  onError?: (error: unknown) => void
}

export type VoiceAdapterController = {
  start: (options?: { signal?: AbortSignal }) => Promise<void>
  stop: () => Promise<void>
}

// 中文：VoiceAdapter 是 ASR 厂商与 Runtime 的 seam；partial 只预览，final 默认提交。
// English: VoiceAdapter is the seam between ASR vendors and the runtime; partial previews, final submits by default.
export function useVoiceAdapter(
  adapter: VoiceAdapter | undefined,
  options: UseVoiceAdapterOptions = {}
): VoiceAdapterController {
  const interaction = useInteractionApi()
  const optionsRef = React.useRef(options)
  const interactionRef = React.useRef(interaction)
  optionsRef.current = options
  interactionRef.current = interaction
  const activeAdapter = React.useRef(adapter)
  const session = React.useRef<{
    owner: VoiceAdapter
    cancel: () => void
    stopping: boolean
  } | null>(null)

  const release = React.useCallback(() => {
    const current = session.current
    if (!current || current.owner !== adapter) return
    session.current = null
    current.cancel()
    if (!current.stopping) {
      // Also stop adapters that do not implement signal cancellation.
      const stop = async () => current.owner.stop()
      void stop().catch(() => {})
    }
  }, [adapter])

  const controls = React.useMemo<VoiceAdapterController>(() => ({
    start: async ({ signal } = {}) => {
      if (!adapter || activeAdapter.current !== adapter) return
      session.current?.cancel()
      const controller = new AbortController()
      const abort = () => controller.abort()
      if (signal?.aborted) abort()
      else signal?.addEventListener("abort", abort, { once: true })
      const current = {
        owner: adapter,
        stopping: false,
        cancel() {
          signal?.removeEventListener("abort", abort)
          controller.abort()
        },
      }
      session.current = current
      try {
        await adapter.start({ signal: controller.signal })
      } catch (error) {
        current.cancel()
        if (session.current === current) session.current = null
        throw error
      }
    },
    stop: async () => {
      if (!adapter || activeAdapter.current !== adapter) return
      // A normal stop can flush a final. Keep the signal live until disposal.
      if (session.current?.owner === adapter) session.current.stopping = true
      await adapter.stop()
    },
  }), [adapter])

  React.useEffect(() => {
    if (!adapter) return undefined
    activeAdapter.current = adapter
    let subscribed = true
    const unsubscribe = adapter.subscribe(input => {
      if (!subscribed) return
      optionsRef.current.onInput?.(input)
      const shouldSubmit = input.kind === "final" && optionsRef.current.submitFinal !== false
      const api = interactionRef.current
      const work = shouldSubmit ? api.submitVoice(input) : api.resolveVoice(input)
      void work
        .then(turn => {
          if (subscribed) optionsRef.current.onTurn?.(turn)
        })
        .catch(error => {
          if (subscribed) optionsRef.current.onError?.(error)
        })
    })
    return () => {
      subscribed = false
      activeAdapter.current = undefined
      unsubscribe()
      release()
    }
  }, [adapter, release])

  React.useEffect(() => {
    if (!adapter || !options.autoStart) return undefined
    let active = true
    void controls.start().catch(error => {
      if (active) optionsRef.current.onError?.(error)
    })
    return () => {
      active = false
      release()
    }
  }, [adapter, options.autoStart, controls, release])

  return controls
}
