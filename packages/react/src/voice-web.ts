import { omniErrorCodes, type OmniError, type VoiceInput } from "@xue160709/omni-ui-core/advanced"
import type { VoiceAdapter } from "./voice"

export type WebSpeechAdapterOptions = {
  window?: Window
  lang?: string
  continuous?: boolean
  interimResults?: boolean
  maxAlternatives?: number
  sessionId?: string | (() => string)
  autoRestart?: boolean
  maxAutoRestarts?: number
  restartDelayMs?: number
  onError?: (error: OmniError) => void
  /** Called when recognition ends without scheduling another automatic restart. */
  onEnd?: () => void
}

export type WebSpeechAdapter = VoiceAdapter & {
  isSupported: () => boolean
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike

type SpeechRecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  start: () => void
  stop: () => void
  abort?: () => void
  onspeechstart?: () => void
  onspeechend?: () => void
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null
  onend: (() => void) | null
}

type SpeechRecognitionAlternativeLike = {
  transcript: string
  confidence?: number
}

type SpeechRecognitionResultLike = ArrayLike<SpeechRecognitionAlternativeLike> & {
  isFinal?: boolean
}

type SpeechRecognitionEventLike = {
  resultIndex?: number
  results: ArrayLike<SpeechRecognitionResultLike>
}

type SpeechRecognitionErrorEventLike = {
  error?: string
  message?: string
}

type SpeechWindow = Window &
  typeof globalThis & {
    SpeechRecognition?: SpeechRecognitionConstructor
    webkitSpeechRecognition?: SpeechRecognitionConstructor
  }

export function createWebSpeechAdapter(
  options: WebSpeechAdapterOptions = {}
): WebSpeechAdapter {
  const listeners = new Set<(input: VoiceInput) => void>()
  let recognition: SpeechRecognitionLike | undefined
  let started = false
  let stopRequested = false
  let restartAttempts = 0
  let restartTimer: number | undefined
  let abortCleanup: (() => void) | undefined
  let sessionId = ""
  let onSpeechStart: (() => void) | undefined

  const getWindow = () => resolveSpeechWindow(options.window)
  const getRecognition = () => getSpeechRecognitionConstructor(getWindow())

  const clearRestartTimer = () => {
    if (restartTimer === undefined) return
    getWindow()?.clearTimeout(restartTimer)
    restartTimer = undefined
  }

  const emitError = (error: OmniError) => {
    options.onError?.(error)
  }

  const startRecognition = () => {
    const Recognition = getRecognition()
    if (!Recognition) {
      throw createVoiceError("unsupported", "This browser does not support Web Speech recognition.")
    }

    const current = new Recognition()
    current.lang = options.lang ?? "zh-CN"
    current.continuous = options.continuous ?? false
    current.interimResults = options.interimResults ?? true
    current.maxAlternatives = Math.max(1, options.maxAlternatives ?? 3)
    const session = sessionId
    let nextFinalIndex = 0
    let speechStart: number | undefined
    let speechEnd: number | undefined
    let retryableError = false
    current.onspeechstart = () => {
      if (recognition !== current || stopRequested) return
      onSpeechStart?.()
      speechStart = Date.now()
      speechEnd = undefined
    }
    current.onspeechend = () => {
      if (speechStart !== undefined) speechEnd = Date.now()
    }
    current.onresult = (event) => {
      // Results are cumulative. Finals form an immutable prefix, interims can be revised.
      const receivedAt = Date.now()
      const start = Math.max(nextFinalIndex, event.resultIndex ?? 0)
      for (let index = start; index < event.results.length; index += 1) {
        if (recognition !== current) return
        const result = event.results[index]
        if (!result) continue
        const final = result.isFinal !== false
        if (stopRequested && !final) continue
        speechStart ??= receivedAt
        const timing = { startedAt: speechStart, endedAt: final ? speechEnd ?? receivedAt : undefined, receivedAt }
        if (final) {
          nextFinalIndex = index + 1
          speechStart = undefined
          speechEnd = undefined
        }
        const input = voiceInputFromResult(result, session, timing)
        if (input) listeners.forEach(listener => listener(input))
      }
    }
    current.onerror = (event) => {
      if (recognition !== current || stopRequested) return
      const error = createVoiceError(event.error ?? "recognition-failed", event.message)
      retryableError = error.retryable === true
      if (!retryableError) started = false
      emitError(error)
    }
    current.onend = () => {
      if (recognition !== current) return
      recognition = undefined
      const restart = options.autoRestart ?? (current.continuous || retryableError)
      if (stopRequested || !started || !restart || restartAttempts >= (options.maxAutoRestarts ?? 2)) {
        started = false
        abortCleanup?.()
        abortCleanup = undefined
        options.onEnd?.()
        return
      }
      restartAttempts += 1
      restartTimer = getWindow()?.setTimeout(() => {
        restartTimer = undefined
        if (stopRequested || !started) return
        try {
          startRecognition()
        } catch (error) {
          started = false
          emitError(
            error && typeof error === "object" && "code" in error
              ? (error as OmniError)
              : createVoiceError("recognition-failed", error instanceof Error ? error.message : undefined)
          )
        }
      }, options.restartDelayMs ?? 250)
    }
    recognition = current
    try {
      current.start()
    } catch (error) {
      recognition = undefined
      started = false
      abortCleanup?.()
      abortCleanup = undefined
      throw error
    }
  }

  return {
    isSupported: () => Boolean(getRecognition()),
    start: (startOptions = {}) => {
      if (startOptions.signal?.aborted) {
        throw createVoiceError("aborted", "Voice recognition start was aborted.")
      }
      cancel()
      stopRequested = false
      started = true
      restartAttempts = 0
      onSpeechStart = startOptions.onSpeechStart
      sessionId = resolveSessionId(options.sessionId)
      if (startOptions.signal) {
        const signal = startOptions.signal
        signal.addEventListener("abort", cancel, { once: true })
        abortCleanup = () => signal.removeEventListener("abort", cancel)
      }
      try {
        startRecognition()
      } catch (error) {
        cancel()
        throw error
      }
    },
    stop,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }

  function cancel() {
    stopRequested = true
    started = false
    clearRestartTimer()
    abortCleanup?.()
    abortCleanup = undefined
    const current = recognition
    recognition = undefined
    if (current?.abort) current.abort()
    else current?.stop()
  }

  function stop() {
    if (stopRequested) return
    stopRequested = true
    started = false
    clearRestartTimer()
    // A normal stop may still deliver a final. A signal abort invalidates it immediately.
    recognition?.stop()
    if (!recognition) {
      abortCleanup?.()
      abortCleanup = undefined
    }
  }
}

function voiceInputFromResult(
  result: SpeechRecognitionResultLike,
  sessionId: string,
  timing: Pick<VoiceInput, "startedAt" | "endedAt" | "receivedAt">
): VoiceInput | undefined {
  const primary = result[0]
  const text = primary?.transcript?.trim()
  if (!text) return undefined
  return {
    kind: result.isFinal === false ? "partial" : "final",
    text,
    confidence: normalizeConfidence(primary.confidence),
    nBest: Array.from(result, alternative => ({
      text: alternative.transcript.trim(),
      confidence: normalizeConfidence(alternative.confidence),
    })).filter(alternative => alternative.text),
    sessionId,
    ...timing,
  }
}

function resolveSpeechWindow(candidate?: Window): SpeechWindow | undefined {
  if (candidate) return candidate as SpeechWindow
  if (typeof window === "undefined") return undefined
  return window as SpeechWindow
}

function getSpeechRecognitionConstructor(
  speechWindow: SpeechWindow | undefined
): SpeechRecognitionConstructor | undefined {
  return speechWindow?.SpeechRecognition ?? speechWindow?.webkitSpeechRecognition
}

function resolveSessionId(input: WebSpeechAdapterOptions["sessionId"]): string {
  if (typeof input === "function") return input()
  if (input) return input
  return `web-speech-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function normalizeConfidence(value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0
}

function createVoiceError(error: string, message?: string): OmniError {
  if (error === "not-allowed" || error === "service-not-allowed") {
    return {
      code: omniErrorCodes.voicePermissionDenied,
      message: message ?? "Microphone permission was denied.",
      stage: "voice",
      recoverable: true,
      retryable: false,
      details: { error },
    }
  }
  if (error === "no-speech") {
    return {
      code: omniErrorCodes.voiceNoSpeech,
      message: message ?? "No speech was detected.",
      stage: "voice",
      recoverable: true,
      retryable: true,
      details: { error },
    }
  }
  if (error === "aborted") {
    return {
      code: omniErrorCodes.voiceAborted,
      message: message ?? "Voice recognition was aborted.",
      stage: "voice",
      recoverable: true,
      retryable: false,
      details: { error },
    }
  }
  if (error === "unsupported") {
    return {
      code: omniErrorCodes.voiceUnsupported,
      message: message ?? "Web Speech recognition is not supported in this browser.",
      stage: "voice",
      recoverable: false,
      retryable: false,
      details: { error },
    }
  }
  return {
    code: omniErrorCodes.voiceRecognitionFailed,
    message: message ?? "Voice recognition failed.",
    stage: "voice",
    recoverable: true,
    retryable: true,
    details: { error },
  }
}
