import type { InteractionTurn, VoiceInput } from "@xue160709/omni-ui-core/advanced"
import * as React from "react"
import { useInteractionApi } from "./runtime"

export interface VoiceAdapter {
  start(options?: { signal?: AbortSignal; onSpeechStart?: () => void }): Promise<void> | void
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
  cancel: () => void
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
  const subscribeAgain = React.useRef<(() => void) | undefined>(undefined)
  const session = React.useRef<{
    signal: AbortSignal
    revision?: number
    owner: VoiceAdapter
    cancel: () => void
    stopping: boolean
    drained: boolean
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
        signal: controller.signal,
        revision: interactionRef.current.getSnapshot().voiceRevision,
        owner: adapter,
        stopping: false,
        drained: false,
        cancel() {
          signal?.removeEventListener("abort", abort)
          controller.abort()
        },
      }
      session.current = current
      try {
        subscribeAgain.current?.()
        await adapter.start({
          signal: controller.signal,
          onSpeechStart: () => {
            if (session.current === current && !current.stopping && !controller.signal.aborted) {
              current.revision = interactionRef.current.getSnapshot().voiceRevision
            }
          },
        })
      } catch (error) {
        current.cancel()
        // Keep the aborted generation closed until the next start.
        throw error
      }
    },
    cancel: release,
    stop: async () => {
      if (!adapter || activeAdapter.current !== adapter) return
      // A normal stop can flush a final. Keep the signal live until disposal.
      if (session.current?.owner === adapter) {
        if (session.current.stopping) return
        session.current.stopping = true
      }
      await adapter.stop()
    },
  }), [adapter, release])

  React.useEffect(() => {
    if (!adapter) return undefined
    activeAdapter.current = adapter
    let generation = 0
    let unsubscribe: (() => void) | undefined
    const listen = () => {
      const id = ++generation
      unsubscribe?.()
      const current = session.current
      const valid = () => id === generation && current === session.current && !current?.signal.aborted
      unsubscribe = adapter.subscribe(input => {
        if (!valid()) return
        if (current) {
          if (current.stopping) {
            if (current.drained || input.kind !== "final") return
            current.drained = true
          }
          input = { ...input, voiceRevision: current.revision }
          if (input.kind === "final") current.revision = interactionRef.current.getSnapshot().voiceRevision
        }
        optionsRef.current.onInput?.(input)
        if (!valid()) return
        const shouldSubmit = input.kind === "final" && optionsRef.current.submitFinal !== false
        const api = interactionRef.current
        const work = api.resolveVoice(input).then(async turn => {
          if (!valid()) {
            if (turn.status === "ready" || turn.status === "listening") api.cancelTurn(turn.id)
            return turn
          }
          if (!shouldSubmit || turn.status !== "ready") return turn
          const cancel = () => {
            if (api.getTurn(turn.id)?.status === "validating") api.cancelTurn(turn.id)
          }
          current?.signal.addEventListener("abort", cancel, { once: true })
          try { return await api.submitTurn(turn.id) }
          finally { current?.signal.removeEventListener("abort", cancel) }
        })
        void work
          .then(turn => {
            if (valid()) optionsRef.current.onTurn?.(turn)
          })
          .catch(error => {
            if (valid()) optionsRef.current.onError?.(error)
          })
      })
    }
    subscribeAgain.current = listen
    listen()
    return () => {
      generation++
      subscribeAgain.current = undefined
      activeAdapter.current = undefined
      unsubscribe?.()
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
