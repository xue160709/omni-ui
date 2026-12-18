export async function transcribe(blob: Blob, signal: AbortSignal): Promise<string> {
  if (!blob.size || blob.size > 12_000_000) throw new Error("请选择不超过 12 MB 的音频。")
  const decoder = new OfflineAudioContext(1, 1, 16000)
  const audio = await decoder.decodeAudioData(await blob.arrayBuffer())
  signal.throwIfAborted()
  if (audio.duration > 30) throw new Error("每次语音最多 30 秒。")
  const pcm = new Float32Array(audio.length)
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const channel = audio.getChannelData(c)
    for (let i = 0; i < pcm.length; i++) pcm[i] += channel[i] / audio.numberOfChannels
  }
  const response = await fetch("/api/speech", {
    signal, method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: pcm,
  })
  const result = await response.json()
  if (!response.ok || !result.text?.trim()) throw new Error(result.error || "没有听清，请重试。")
  return result.text.trim()
}

export async function recordSpeech(signal: AbortSignal, ready: (finish: () => void) => void) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  let timer: number | undefined
  try {
    signal.throwIfAborted()
    const recorder = new MediaRecorder(stream)
    const chunks: Blob[] = []
    return await new Promise<Blob>((resolve, reject) => {
      const stop = () => { if (recorder.state === "recording") recorder.stop() }
      recorder.ondataavailable = e => chunks.push(e.data)
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType }))
      recorder.onerror = () => reject(new Error("录音失败，请重试。"))
      recorder.start()
      timer = window.setTimeout(stop, 29000)
      signal.addEventListener("abort", stop, { once: true })
      ready(stop)
    })
  } finally {
    clearTimeout(timer)
    stream.getTracks().forEach(track => track.stop())
  }
}
