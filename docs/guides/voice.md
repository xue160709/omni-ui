# Voice

Voice support is optional. The first Quick Start uses local text commands and does not require microphone permission.

ASR integrations should use a voice adapter that emits partial and final `VoiceInput` events. Partials should remain previews; only final events should be submitted through the normal Turn and Dispatcher flow.

The same local validation, policy, confirmation, and executor path applies to voice, text, and model-assisted commands.

## Web Speech adapter

Browser projects can use the official Web Speech adapter:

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

`createWebSpeechAdapter()` detects both `SpeechRecognition` and Safari's `webkitSpeechRecognition`, emits interim transcripts as `partial`, emits final transcripts as `final`, and classifies browser errors as `OMNI_VOICE_*` codes:

- `OMNI_VOICE_UNSUPPORTED`
- `OMNI_VOICE_PERMISSION_DENIED`
- `OMNI_VOICE_NO_SPEECH`
- `OMNI_VOICE_ABORTED`
- `OMNI_VOICE_RECOGNITION_FAILED`
