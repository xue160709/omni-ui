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
  let startedAt = 0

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
    current.onresult = (event) => emitResults(event, sessionId, startedAt, listeners)
    current.onerror = (event) => {
      const error = createVoiceError(event.error ?? "recognition-failed", event.message)
      emitError(error)
      if (!error.retryable) {
        started = false
      }
    }
    current.onend = () => {
      recognition = undefined
      if (stopRequested || !started || !shouldAutoRestart(options, restartAttempts)) {
        started = false
        return
      }
      restartAttempts += 1
      restartTimer = getWindow()?.setTimeout(() => {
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
    current.start()
  }

  return {
    isSupported: () => Boolean(getRecognition()),
    start: (startOptions = {}) => {
      if (startOptions.signal?.aborted) {
        throw createVoiceError("aborted", "Voice recognition start was aborted.")
      }
      stopRequested = false
      started = true
      restartAttempts = 0
      sessionId = resolveSessionId(options.sessionId)
      startedAt = Date.now()
      abortCleanup?.()
      if (startOptions.signal) {
        const signal = startOptions.signal
        const abort = () => {
          void stop()
        }
        signal.addEventListener("abort", abort, { once: true })
        abortCleanup = () => signal.removeEventListener("abort", abort)
      } else {
        abortCleanup = undefined
      }
      recognition?.abort?.()
      clearRestartTimer()
      startRecognition()
    },
    stop,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }

  function stop() {
    stopRequested = true
    started = false
    clearRestartTimer()
    abortCleanup?.()
    abortCleanup = undefined
    const current = recognition
    recognition = undefined
    current?.stop()
  }
}

function emitResults(
  event: SpeechRecognitionEventLike,
  sessionId: string,
  startedAt: number,
  listeners: Set<(input: VoiceInput) => void>
): void {
  const receivedAt = Date.now()
  const start = event.resultIndex ?? 0
  for (let index = start; index < event.results.length; index += 1) {
    const result = event.results[index]
    const primary = result[0]
    const text = primary?.transcript?.trim()
    if (!text) continue
    listeners.forEach((listener) =>
      listener({
        kind: result.isFinal === false ? "partial" : "final",
        text,
        confidence: normalizeConfidence(primary.confidence),
        nBest: Array.from({ length: result.length }, (_, alternativeIndex) => result[alternativeIndex])
          .map((alternative) => ({
            text: alternative.transcript.trim(),
            confidence: normalizeConfidence(alternative.confidence),
          }))
          .filter((alternative) => alternative.text),
        locale: undefined,
        sessionId,
        startedAt,
        endedAt: result.isFinal === false ? undefined : receivedAt,
        receivedAt,
      })
    )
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

function shouldAutoRestart(options: WebSpeechAdapterOptions, attempts: number): boolean {
  if (options.autoRestart === false) return false
  return attempts < (options.maxAutoRestarts ?? 2)
}

function normalizeConfidence(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(1, value))
    : undefined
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
