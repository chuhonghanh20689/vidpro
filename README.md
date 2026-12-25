# VidPro — Local Story Video Maker

VidPro is a standalone, local-first Windows video maker. It reads numbered JSON content files, creates narration with the existing Kokoro voice, combines randomized local photos/videos, burns subtitles, optionally adds background music, exports MP4 files, and can upload them to the existing Google Drive publishing folder.

## Folder layout

Keep this folder on your Desktop:

```text
Desktop/
└── VidPro/
    ├── 01_Media/       # .mp4 .mov .mkv .jpg .png .webp ...
    ├── 02_Music/       # .mp3 .wav .m4a ...
    ├── 03_Content/     # numbered .json content files
    ├── 04_Output/      # rendered MP4 files (safe to clean up)
    ├── 05_Tracking/    # content/video tracking (do not delete)
    ├── config/
    │   ├── settings.json
    │   ├── daily.json
    │   └── video_info.json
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
3. Set up the existing Kokoro voice environment by running `setup_kokoro.bat`. Keep the configured `af_heart` voice and the existing model/voice pack files in `models/`. Check the model license and intended use before commercial publishing.
4. Double-click `install.bat` once.
5. Double-click `run.bat` to use VidPro.

Rendering and voice generation run locally. Google Drive upload is optional and uses the Google OAuth credentials you add later. Initial installation may require internet access to download the local tools and voice model.

## Add content

Create a UTF-8 JSON file in `03_Content`, with the filename matching its `id`, e.g. `001.json`.

Each file contains exactly three fields: `id`, `hook`, and `voiceover`. The hook appears alone for the first 2 seconds; voiceover and subtitles begin after it.

```json
{
  "id": "001",
  "hook": "You can forgive without going back.",
  "voiceover": "She thought she had finally met someone different.\\n\\nHe remembered the little things. Her favorite coffee. The songs she liked.\\n\\nBut slowly, she started noticing something wasn't quite right."
}
```

## Add media and music

- Put images and videos into the media pool folder selected in `config/daily.json`.
- Put background music into `02_Music`; VidPro randomly selects one music file per video.
- Media order is randomized for each video. The opening source is selected randomly and avoids the most recent opening sources when the pool is large enough.
- Media can be reused in later videos; only voice-over content is tracked as used.
- Use only media you own or are licensed to use. Music must be cleared for the platform where you publish.

## Output

Each daily run renders the next pending numbered content file to a `VIDPRO_000001_...mp4` file in `04_Output`. Local output files can be deleted without resetting content tracking.

Default export: 1080x1920, 30 fps, H.264, AAC.

## Daily generation and media pools

Edit `config/daily.json`:
- `activePool`: the media pool to use for this run.
- `mediaPools.<name>.folder`: folder containing images and/or videos.
- `mediaPools.<name>.productUrl`: legacy field retained for compatibility; VidPro no longer uses it for publishing URLs.
- `videosPerRun`: number of pending voice-over scripts to render per run.
- `openingNoRepeatWindow`: number of recent opening sources to avoid reusing where possible.

Add numbered JSON files to `03_Content`, for example `001.json`, `002.json`, `003.json`. The filename must match the `id` field. Legacy `.txt` files remain readable during migration. The lowest pending number is used first. A script is marked used only after its MP4 renders successfully. Tracking is stored in `05_Tracking/tracking.json`, not inferred from `04_Output` or Google Drive.

`config/video_info.json` controls the shared publish metadata. Each uploaded video gets one Google Sheet named `video-info`, with one `Publish Info` tab and exactly one data row using the existing five columns: `title`, `description`, `cta`, `hashtag`, `url`. The content is kept concise for shared use on TikTok, YouTube, and Pinterest.

## Video Info and cross-platform caption limits

`config/video_info.json` keeps the existing Publish Info sheet format unchanged: one header row and one data row with `title`, `description`, `cta`, `hashtag`, and `url` columns. The CTA is `Shop here`; the Product URL comes from the active media pool in `config/daily.json`. The publisher should place `Shop here: <url>` at the beginning of the final caption, then the description and hashtags. VidPro reserves space for that prefix and hashtags so the assembled caption stays within the shared 500-character Pinterest-friendly limit; title is capped at 100 characters. The hashtag set includes bridal, bridesmaid, luxury and wedding nail terms.

## Google Drive upload

VidPro uploads into the existing LCN `autovideo` parent folder, but uses a separate folder prefix so LCN Site's listing-folder detection is unaffected:

`VIDPRO_000001_content-slug/` → `video.mp4` + `video-info` Google Sheet.

Google OAuth credentials are intentionally left blank. When ready, copy `.env.example` to `.env` and fill `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REFRESH_TOKEN`. The Drive parent folder ID defaults to the existing `autovideo` folder and can be overridden with `GOOGLE_DRIVE_FOLDER_ID`. Until credentials are configured, VidPro still renders locally and tracks the voice-over; upload is skipped.

## Settings

Edit `config/settings.json` to change output resolution, music volume, subtitle style, or Kokoro voice settings. Keep `voiceName` as `af_heart` unless you intentionally want to change the established voice.

Important: set `voice.modelPath` to the relative path of your downloaded `.onnx` model. The default model filename is only an example.

## Current MVP limitations

- Media selection is random, not semantic AI matching.
- Each blank-line-separated paragraph maps to one media item.
- Subtitles are paragraph-level, not word-by-word karaoke captions.
- The current MVP renders vertical 9:16 videos.
- For reliable output, use short paragraphs and portrait-friendly source media.
- Kokoro and FFmpeg must be installed locally; the app does not download models or binaries automatically.
- Publishing is handled by the existing LCN publish workflow; VidPro only creates the compatible Drive folder and `video-info` sheet.

## Privacy

Stories, media, narration, and rendered files remain on your computer. VidPro does not send content to an external API.
\n\n## Hook timing\n\nFor JSON content, the hook is shown by itself during the first 2 seconds. Voiceover audio and subtitles begin at 2 seconds, after the hook has disappeared. The hook is visual only and is not spoken.\n

## Description pools

Publishing metadata is selected from `06_Description_Pools/<activePool>/`, matching the exact `activePool` key in `config/daily.json`. Each JSON file contains one `title`, one `description`, and its own `productUrl`. VidPro randomly selects one file without repeating it until the other files in that pool have been selected. The selected title, description, URL, and source filename are saved in tracking; upload retries therefore reuse the same metadata. `mediaPools.<name>.productUrl` is now ignored and may be removed from `daily.json` later if desired.

## Campaign Calendar media source (LCN Page shared library)

VidPro can follow the same monthly Campaign Calendar as LCN Page. Enable `campaignCalendar.enabled` in `config/daily.json` and set `campaignCalendar.pageProjectPath` (or `LCN_PAGE_PROJECT_PATH` in `.env`) to the local LCN Page project folder.

For the section scheduled today, VidPro checks `01_Media/<section-slug>` first. If that folder already contains media, it uses it as-is. Otherwise it copies all images from the Page library at `fbpost/data/etsy-library/<section-slug>/` into the VidPro section folder (flattened with listing-folder prefixes to avoid filename collisions). If the Page library has no images for that section, VidPro reads Listing Management and Campaign Calendar, then fetches only that section's listings from Etsy and stores the first three listing images in the Page library before copying them into VidPro. It does not request Etsy when the VidPro section folder or Page section library already contains images.

The section is resolved using the Page project's `etsy-monthly-plan.json` when available; if there is no matching plan, VidPro computes the same weighted monthly allocation from the two configured Google Sheets. Google Sheets credentials and Etsy credentials are read from VidPro `.env`; Etsy refresh-token rotation is saved in the Page project's `fbpost/data/etsy-oauth-token.json`.
