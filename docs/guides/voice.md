# Voice

Voice support is optional. The first Quick Start uses local text commands and does not require microphone permission.

ASR integrations should use a voice adapter that emits partial and final `VoiceInput` events. A partial only previews the turn. Submit a final through the normal turn and dispatcher flow. Keep a stable session id across revisions of an utterance and start a fresh session when replacing a cancelled recognizer.

Pass `startedAt`, `endedAt` and `receivedAt` in milliseconds on the same clock as the GUI events. The fusion window uses the speech interval when available. A click made while waiting for a delayed result may belong to a different task. When a later click has displaced the live focus, the runtime can reconstruct the earlier pointer from time-stamped events in the speech window. This leaves the live focus unchanged.

Each N-best transcript carries its own recognition confidence. A score below `0.60` prevents automatic execution. If the recognizer supplies no score, omit the field. The threshold is an engineering default and should be measured with speech from your intended devices, languages and environments. A negative primary transcript cannot be overridden by a lower alternative. When a negative or questioning alternative is within 0.12 of an affirmative primary score, ask the user to repeat the command. A second guess about the target cannot resolve this conflict.

The same local validation, policy, confirmation, and executor path applies to voice, text, and model-assisted commands.

## Direct navigation in the Todo example

With an empty chat draft, speak “打开设置” or “进入配置”. The application checks the label against a unique registered route and submits only a matching local navigation decision. The target view need not be mounted. Other commands remain drafts. See [the navigation regression](interface-validation.zh-CN.md#voice).

## Web Speech adapter

Browser projects can use the Web Speech adapter.

```tsx
import { createWebSpeechAdapter } from "@xue160709/omni-ui-react/voice-web"
import { useVoiceAdapter } from "@xue160709/omni-ui-react"

const adapter = createWebSpeechAdapter({
  lang: "zh-CN",
  continuous: false,
  interimResults: true,
})

function VoiceBridge() {
  const voice = useVoiceAdapter(adapter, { submitFinal: true })
  return <button onClick={() => void voice.start()}>Start voice</button>
}
```

`createWebSpeechAdapter()` detects `SpeechRecognition` and `webkitSpeechRecognition`. It reads the [cumulative results list](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognitionEvent/results) from the [first changed index](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognitionEvent/resultIndex). Previously delivered finals are skipped and interim text can be revised. Auto-restarts default to a maximum of two per start.

Use `stop()` to finish listening and accept a possible [final result](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/stop). To abandon a session, pass an `AbortSignal` to `start({ signal })` and abort that signal on cancellation. The adapter then discards late callbacks, even for engines without [abort support](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/abort).

When the hook starts a session, manually or via `autoStart`, it cancels that session on adapter replacement or unmount. The Web Speech adapter calls `onEnd` when recognition finishes with no further restart scheduled. Use it to clear the listening state even if there was no transcript.

The to-do demo uses speech as editable dictation. The user reviews the draft and sends it as a text message. Closing the chat cancels listening and pending model requests while keeping the current draft. The `useVoiceAdapter` example above shows direct voice submission.

The adapter classifies browser errors with these `OMNI_VOICE_*` codes.

- `OMNI_VOICE_UNSUPPORTED`
- `OMNI_VOICE_PERMISSION_DENIED`
- `OMNI_VOICE_NO_SPEECH`
- `OMNI_VOICE_ABORTED`
- `OMNI_VOICE_RECOGNITION_FAILED`
