import gc
from pathlib import Path

import soundfile as sf
from kokoro_onnx import Kokoro

ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / "models" / "kokoro-v1.0.onnx"
VOICES = ROOT / "models" / "voices-v1.0.bin"
OUT = ROOT / "04_Output" / "kokoro_voice_test"
TEXT = (
    "I never thought a simple conversation could turn into something that would stay with me for so long. "
    "The conversations came effortlessly. Hours passed like minutes. And somewhere along the way, "
    "I started to believe that maybe I had found something special."
)


def main():
    if not MODEL.exists() or not VOICES.exists():
        raise FileNotFoundError("Kokoro model files are missing. Run setup_kokoro.bat first.")
    OUT.mkdir(parents=True, exist_ok=True)
    tts = Kokoro(str(MODEL), str(VOICES))
    try:
        for voice in ["af_sarah", "af_nicole", "af_heart"]:
            print(f"Creating sample: {voice}", flush=True)
            audio, sample_rate = tts.create(TEXT, voice=voice, speed=0.96, lang="en-us")
            target = OUT / f"{voice}.wav"
            sf.write(str(target), audio, sample_rate, subtype="PCM_16")
            print(f"Saved: {target}", flush=True)
    finally:
        try:
            tts.voices.close()
        except Exception:
            pass
        del tts
        gc.collect()
    print(f"\nDone. Listen to the three WAV files in: {OUT}")


if __name__ == "__main__":
    main()
