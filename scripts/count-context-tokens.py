"""Read the synthetic benchmark report and count tokens with a local tokenizer.json.

No provider calls. Counts omit special tokens, tool wrappers and chat templates.
"""
import hashlib
import json
import sys
from pathlib import Path

from tokenizers import Tokenizer


def main():
    source, tokenizer = map(Path, sys.argv[1:])
    engine = Tokenizer.from_file(str(tokenizer))
    report = json.loads(source.read_text())

    def count(value):
        if isinstance(value, dict):
            if "text" in value:
                text = value.pop("text")
                if len(text.encode("utf-8")) != value["bytes"]:
                    raise ValueError("Size mismatch")
                value["tokens"] = len(engine.encode(text, add_special_tokens=False).ids)
            for sub in value.values():
                count(sub)
        elif isinstance(value, list):
            for sub in value:
                count(sub)

    count(report)
    report["tokenizerSha256"] = hashlib.sha256(tokenizer.read_bytes()).hexdigest()
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
