"""Optional macOS synthetic speech probe. No microphone, playback, or network.

Run with the local demo interpreter, a synthetic fixture [{id,text},...], the
SenseVoice directory and a fresh output directory. Does not grade app actions.
"""
from hashlib import sha256
from pathlib import Path
from time import perf_counter
import json
import math
import re
import subprocess
import sys
import tempfile
import unicodedata

import numpy as np
import sherpa_onnx


def normalized(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text).lower()
                   if not c.isspace() and not unicodedata.category(c).startswith("P"))


def distance(a, b):
    prev = list(range(len(b) + 1))
    for i, left in enumerate(a, 1):
        row = [i]
        for j, right in enumerate(b, 1):
            row.append(min(prev[j] + 1, row[-1] + 1, prev[j - 1] + (left != right)))
        prev = row
    return prev[-1]


def stats(values):
    values = sorted(values)
    return {"p50": values[math.ceil(len(values) * .5) - 1],
            "p95": values[math.ceil(len(values) * .95) - 1]}


def main():
    fixture, model, root = map(Path, sys.argv[1:])
    body = fixture.read_bytes()
    data = json.loads(body)
    if not data or len({r["id"] for r in data}) != len(data):
        raise ValueError("Expected a non-empty fixture with unique IDs")
    root.mkdir(parents=True, exist_ok=False)
    started = perf_counter()
    recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(model / "model.int8.onnx"), tokens=str(model / "tokens.txt"),
        language="zh", use_itn=True, num_threads=3,
    )
    load_ms = round((perf_counter() - started) * 1000, 2)
    rows = []
    aggregate = sha256()
    for i, item in enumerate(data, 1):
        text = item["text"]
        if not isinstance(text, str) or not text.strip() or len(text) > 200 or text.startswith("-"):
            raise ValueError("Expected short synthetic test phrases")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "speech.aiff"
            subprocess.run(["/usr/bin/say", "-v", "Tingting", "-o", str(path), text], check=True)
            pcm = subprocess.check_output(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
                                           "-i", str(path), "-ar", "16000", "-ac", "1", "-f", "f32le", "pipe:1"])
        samples = np.frombuffer(pcm, dtype="<f4")
        if not 0 < len(samples) <= 16000 * 30 or not np.isfinite(samples).all():
            raise ValueError("Invalid audio")
        aggregate.update(pcm)
        started = perf_counter()
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, samples)
        recognizer.decode_stream(stream)
        transcript = re.sub(r"<\|[^|]+\|>", "", stream.result.text).strip()
        ms = round((perf_counter() - started) * 1000, 3)
        expected = normalized(text)
        rows.append({"id": item["id"], "transcript": transcript,
                     "pcmSha256": sha256(pcm).hexdigest(), "samples": len(samples),
                     "asrMs": ms, "characters": len(expected), "edits": distance(expected, normalized(transcript))})
        if i % 10 == 0:
            print(i, "utterances", flush=True)
    summary = {"n": len(rows), "fixtureSha256": sha256(body).hexdigest(), "voice": "Tingting",
               "engine": "sherpa-onnx " + sherpa_onnx.__version__ + " SenseVoice int8 zh ITN",
               "modelSha256": sha256((model / "model.int8.onnx").read_bytes()).hexdigest(),
               "format": "16000 Hz mono float32 little endian", "pcmSha256": aggregate.hexdigest(),
               "seconds": sum(r["samples"] for r in rows) / 16000, "loadMs": load_ms,
               "decodeMs": stats([r["asrMs"] for r in rows]),
               "normalizedExact": sum(r["edits"] == 0 for r in rows),
               "edits": sum(r["edits"] for r in rows), "characters": sum(r["characters"] for r in rows)}
    for name, result in [("transcripts", rows), ("summary", summary)]:
        (root / (name + ".json")).write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
