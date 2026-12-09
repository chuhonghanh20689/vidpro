{
  "output": {
    "width": 1080,
    "height": 1920,
    "fps": 30,
    "videoCodec": "libx264",
    "preset": "slow",
    "crf": 17
  },
  "voice": {
    "enabled": true,
    "engine": "kokoro",
    "pythonPath": ".venv-kokoro/Scripts/python.exe",
    "modelPath": "models/kokoro-v1.0.onnx",
    "voicesPath": "models/voices-v1.0.bin",
    "voiceName": "af_heart",
    "speed": 0.96,
    "piperCommand": "piper",
    "speaker": null,
    "lengthScale": 1.08
  },
  "audio": {
    "musicVolume": 0.38,
    "voiceVolume": 1.0
  },
  "subtitles": {
    "enabled": true,
    "fontName": "Arial",
    "fontSize": 10,
    "marginV": 50
  },
  "media": {
    "selection": "cycle",
    "imageDurationFallback": 5,
    "videoAudio": false
  },
  "render": {
    "transitionSeconds": 0.45,
    "keepTempFiles": false
  }
}
