# VidPro — Local Story Video Maker

VidPro is a standalone, local-first Windows video maker. It reads story `.txt` files, creates narration with Piper TTS, combines local photos/videos, burns subtitles, optionally adds background music, and exports MP4 files.

## Folder layout

Keep this folder on your Desktop:

```text
Desktop/
└── VidPro/
    ├── 01_Media/       # .mp4 .mov .mkv .jpg .png .webp ...
    ├── 02_Music/       # .mp3 .wav .m4a ...
    ├── 03_Content/     # one .txt file per story/video
    ├── 04_Output/      # rendered MP4 files
    ├── config/
    │   └── settings.json
    ├── src/
    │   └── run.ts
    ├── install.bat
    ├── run.bat
    ├── package.json
    └── tsconfig.json
```

## One-time setup (Windows)

1. Install **Node.js LTS**: https://nodejs.org/
2. Install **FFmpeg** and make sure both `ffmpeg` and `ffprobe` work in Command Prompt:
   - `ffmpeg -version`
   - `ffprobe -version`
3. Install **Piper TTS** locally. The `piper` command must be available in PATH.
   - Piper project: https://github.com/rhasspy/piper
   - Download a compatible English voice model (`.onnx`) and its matching `.onnx.json` config.
   - Put the model in `VidPro/models/`, for example `models/en_US-lessac-medium.onnx`.
   - Check the voice model's license and intended use before commercial publishing.
4. Double-click `install.bat` once.
5. Double-click `run.bat` to use VidPro.

No cloud rendering or paid API is used. Initial installation may require internet access to download the free tools and voice model.

## Add content

Create a plain UTF-8 text file in `03_Content`, e.g. `dating_diaries_ep01.txt`.

Use a blank line between narration paragraphs. Each paragraph becomes one scene and one subtitle block:

```text
She thought she had finally met someone different.

He remembered the little things. Her favorite coffee. The songs she liked.

But slowly, she started noticing something wasn't quite right.
```

## Add media and music

- Put images and videos into `01_Media`.
- Put background music into `02_Music`.
- The first music file alphabetically is used when the folder contains music.
- VidPro cycles through media files in alphabetical order, one item per story paragraph.
- Use only media you own or are licensed to use. Music must be cleared for the platform where you publish.

## Output

Each selected text file creates a same-named `.mp4` in `04_Output`.

Default export: 1080x1920, 30 fps, H.264, AAC.

## Settings

Edit `config/settings.json` to change output resolution, music volume, subtitle style, or Piper model path.

Important: set `voice.modelPath` to the relative path of your downloaded `.onnx` model. The default model filename is only an example.

## Current MVP limitations

- Scene assignment is deterministic (alphabetical cycle), not semantic AI matching.
- Each blank-line-separated paragraph maps to one media item.
- Subtitles are paragraph-level, not word-by-word karaoke captions.
- The current MVP renders vertical 9:16 videos.
- For reliable output, use short paragraphs and portrait-friendly source media.
- Piper and FFmpeg must be installed locally; the app does not download models or binaries automatically.
- The program does not upload or post videos anywhere.

## Privacy

Stories, media, narration, and rendered files remain on your computer. VidPro does not send content to an external API.
