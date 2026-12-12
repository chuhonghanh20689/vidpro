import gc
import json
import re
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro


def split_sentences(text: str):
    # Split at sentence-ending punctuation, keeping punctuation attached.
    parts = re.split(r'(?<=[.!?…])\s+', text.strip())
    return [part.strip() for part in parts if part.strip()]


def pause_after(sentence: str) -> float:
    value = sentence.rstrip()
    if value.endswith("...") or value.endswith("…"):
        return 0.58
    if value.endswith("?") or value.endswith("!"):
        return 0.42
    return 0.32


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: kokoro_worker.py request.json")

    request_path = Path(sys.argv[1])
    request = json.loads(request_path.read_text(encoding="utf-8"))
    model_path = Path(request["modelPath"])
    voices_path = Path(request["voicesPath"])
    voice = request.get("voice", "af_heart")
    speed = float(request.get("speed", 0.96))
    jobs = request["jobs"]

    if not model_path.is_file():
        raise FileNotFoundError(f"Kokoro model not found: {model_path}")
    if not voices_path.is_file():
        raise FileNotFoundError(f"Kokoro voice pack not found: {voices_path}")

    print(f"Loading Kokoro once: voice={voice}, speed={speed}", flush=True)
    tts = Kokoro(str(model_path), str(voices_path))
    try:
        for index, job in enumerate(jobs, start=1):
            text = job["text"].strip()
            output = Path(job["output"])
            output.parent.mkdir(parents=True, exist_ok=True)
            sentences = split_sentences(text) or [text]
            print(
                f"Generating narration {index}/{len(jobs)} "
                f"({len(sentences)} sentence segments)...",
                flush=True,
            )

            pieces = []
            sample_rate = None
            for sentence_index, sentence in enumerate(sentences):
                audio, current_rate = tts.create(
                    sentence,
                    voice=voice,
                    speed=speed,
                    lang="en-us",
                )
                if sample_rate is None:
                    sample_rate = current_rate
                elif current_rate != sample_rate:
                    raise RuntimeError("Kokoro returned inconsistent sample rates.")

                audio = np.asarray(audio, dtype=np.float32).reshape(-1)
                pieces.append(audio)

                if sentence_index < len(sentences) - 1:
                    pieces.append(
                        np.zeros(int(sample_rate * pause_after(sentence)), dtype=np.float32)
                    )

            # A small breath at the end of each paragraph/scene.
            pieces.append(np.zeros(int(sample_rate * 0.42), dtype=np.float32))
            combined = np.concatenate(pieces)
            sf.write(str(output), combined, sample_rate, subtype="PCM_16")

            if not output.is_file() or output.stat().st_size < 2048:
                raise RuntimeError(f"Kokoro did not create a valid WAV: {output}")
    finally:
        try:
            tts.voices.close()
        except Exception:
            pass
        del tts
        gc.collect()

    print("Kokoro voice generation complete.", flush=True)


if __name__ == "__main__":
    main()
