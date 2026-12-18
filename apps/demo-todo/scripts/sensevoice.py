"""Read mono 16 kHz float32 PCM from stdin. No audio is saved."""
import re
import sys
from pathlib import Path
import numpy as np
import sherpa_onnx

directory = Path(sys.argv[1])
samples = np.frombuffer(sys.stdin.buffer.read(), dtype="<f4")
if not 0 < len(samples) <= 16000 * 30 or not np.isfinite(samples).all():
    raise ValueError("Invalid audio")
recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
    model=str(directory / "model.int8.onnx"), tokens=str(directory / "tokens.txt"),
    language="zh", use_itn=True, num_threads=3,
)
stream = recognizer.create_stream()
stream.accept_waveform(16000, samples)
recognizer.decode_stream(stream)
print(re.sub(r"<\|[^|]+\|>", "", stream.result.text).strip())
