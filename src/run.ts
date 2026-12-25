import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { deflateSync } from "node:zlib";
import { randomInt } from "node:crypto";
import { generateContentBatch } from "./content_generator.js";
import { resolveCampaignMedia, type CampaignListingMetadata } from "./campaign_media.js";

type Settings = {
  output: { width: number; height: number; fps: number; videoCodec: string; preset: string; crf: number };
  voice: {
    enabled: boolean;
    engine?: "kokoro" | "piper";
    pythonPath?: string;
    modelPath: string;
    voicesPath?: string;
    voiceName?: string;
    speed?: number;
    piperCommand?: string;
    speaker?: number | null;
    lengthScale?: number;
  };
  audio: { musicVolume: number; voiceVolume: number };
  subtitles: { enabled: boolean; fontName: string; fontSize: number; marginV: number };
  media: { selection: string; imageDurationFallback: number; videoAudio: boolean; openingDuration?: number };
  render: { transitionSeconds: number; keepTempFiles: boolean };
};

const ROOT = path.resolve(__dirname, "..");
const DIRS = {
  media: path.join(ROOT, "01_Media"),
  music: path.join(ROOT, "02_Music"),
  content: path.join(ROOT, "03_Content"),
  out: path.join(ROOT, "04_Output"),
  config: path.join(ROOT, "config")
};

const MEDIA_EXT = new Set([".mp4", ".mov", ".m4v", ".mkv", ".webm", ".jpg", ".jpeg", ".png", ".webp", ".bmp"]);
const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp"]);
const MUSIC_EXT = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"]);

function readSettings(): Settings {
  const file = path.join(DIRS.config, "settings.json");
  return JSON.parse(fs.readFileSync(file, "utf8")) as Settings;
}
function ensureFolders() {
  for (const dir of Object.values(DIRS)) fs.mkdirSync(dir, { recursive: true });
}
function listFiles(dir: string, exts: Set<string>): string[] {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(x => x.isFile() && exts.has(path.extname(x.name).toLowerCase()))
    .map(x => path.join(dir, x.name))
    .sort((a, b) => a.localeCompare(b));
}
function runCapture(command: string, args: string[]): string {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (e: any) {
    throw new Error(`${command} failed. ${e?.stderr?.toString?.() || e.message || ""}`);
  }
}
function checkTool(command: string, args: string[]) {
  try { execFileSync(command, args, { stdio: "ignore" }); }
  catch { throw new Error(`Cannot find ${command}. Install it and make sure it is available in PATH.`); }
}
function safeName(name: string) {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").replace(/\s+/g, "_").slice(0, 100);
}
function escapeSubPath(p: string) {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}
function srtTime(seconds: number) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const milli = ms % 1000;
  return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")},${String(milli).padStart(3,"0")}`;
}
function stripIntroHeadings(text: string): string {
  const lines = text.replace(/\r/g, "").split("\n");
  // Remove only known editorial/title lines at the very beginning of the story.
  while (lines.length) {
    const line = lines[0].trim();
    if (!line) { lines.shift(); continue; }
    if (/^(THE LOVE DIARIES\b.*|CHAPTER\s+(ONE|TWO|THREE|\d+|[IVXLC]+)\b.*|EVERYTHING JUST CLICKED)$/i.test(line)) {
      lines.shift();
      continue;
    }
    break;
  }
  return lines.join("\n").trim();
}
function splitStory(text: string): string[] {
  return stripIntroHeadings(text).split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
}

function splitSentences(text: string): string[] {
  // Keep punctuation attached to the sentence so Piper and captions share
  // the same natural pauses.
  return (text.match(/[^.!?…]+(?:[.!?…]+["')\]]*)?|[^.!?…]+$/g) || [text])
    .map(s => s.trim())
    .filter(Boolean);
}

function makeCaptionChunks(paragraph: string, maxLineChars = 34, maxBlockChars = 68): string[] {
  // Keep short neighbouring sentences together so captions read as phrases,
  // rather than flashing one or two words at a time.
  const sentences = splitSentences(paragraph);
  const blocks: string[] = [];
  let block = "";

  for (const sentence of sentences) {
    const clean = sentence.replace(/\s+/g, " ").trim();
    const candidate = block ? `${block} ${clean}` : clean;
    if (block && candidate.length > maxBlockChars) {
      blocks.push(block);
      block = clean;
    } else {
      block = candidate;
    }
  }
  if (block) blocks.push(block);

  return blocks.map(value => {
    const words = value.split(/\s+/);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (next.length > maxLineChars && line) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);
    // At most two lines per subtitle. If an unusually long sentence exceeds
    // this, keep the extra words in subsequent subtitle blocks.
    if (lines.length <= 2) return lines.join("\n");
    const result: string[] = [];
    for (let i = 0; i < lines.length; i += 2) result.push(lines.slice(i, i + 2).join("\n"));
    return result.join("\u0000");
  }).flatMap(value => value.split("\u0000"));
}

function captionEntries(paragraph: string, start: number, duration: number): string[] {
  const chunks = makeCaptionChunks(paragraph);
  if (!chunks.length) return [];

  const weights = chunks.map(chunk => Math.max(1, chunk.replace(/\n/g, " ").split(/\s+/).length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  let cursor = start;
  return chunks.map((chunk, index) => {
    const chunkDuration = duration * weights[index] / totalWeight;
    const entry = `${srtTime(cursor)} --> ${srtTime(cursor + chunkDuration)}\n${chunk}`;
    cursor += chunkDuration;
    return entry;
  });
}
function ffprobeDuration(file: string): number {
  const v = runCapture("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file]);
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`Could not read duration: ${file}`);
  return n;
}
async function makePiperVoice(text: string, outFile: string, settings: Settings) {
  const model = path.resolve(ROOT, settings.voice.modelPath);
  if (!fs.existsSync(model)) {
    throw new Error(`Piper model not found: ${model}`);
  }
  const inputFile = `${outFile}.txt`;
  fs.writeFileSync(inputFile, text, "utf8");
  try {
    const args = [
      "-m", "piper_tts",
      "--model", model,
      "--input_file", inputFile,
      "--output_file", outFile,
      "--length_scale", String(settings.voice.lengthScale ?? 1.0),
      "--sentence_silence", "0.35"
    ];
    if (settings.voice.speaker !== null && settings.voice.speaker !== undefined) {
      args.push("--speaker", String(settings.voice.speaker));
    }
    execFileSync("python", args, { stdio: "inherit", windowsHide: true });
  } finally {
    fs.rmSync(inputFile, { force: true });
  }
}

async function makeVoices(paragraphs: string[], work: string, settings: Settings): Promise<string[]> {
  const voiceFiles = paragraphs.map((_, i) => path.join(work, `voice_${String(i).padStart(3, "0")}.wav`));
  const engine = settings.voice.engine || "piper";

  if (engine === "kokoro") {
    const pythonPath = path.resolve(ROOT, settings.voice.pythonPath || ".venv-kokoro/Scripts/python.exe");
    const modelPath = path.resolve(ROOT, settings.voice.modelPath);
    const voicesPath = path.resolve(ROOT, settings.voice.voicesPath || "models/voices-v1.0.bin");
    const workerPath = path.join(__dirname, "kokoro_worker.py");
    if (!fs.existsSync(pythonPath)) {
      throw new Error(`Kokoro Python environment not found: ${pythonPath}\nRun setup_kokoro.bat first.`);
    }
    if (!fs.existsSync(modelPath)) throw new Error(`Kokoro model not found: ${modelPath}\nRun setup_kokoro.bat first.`);
    if (!fs.existsSync(voicesPath)) throw new Error(`Kokoro voice pack not found: ${voicesPath}\nRun setup_kokoro.bat first.`);
    if (!fs.existsSync(workerPath)) throw new Error(`Kokoro worker not found: ${workerPath}`);

    const requestFile = path.join(work, "kokoro_request.json");
    const request = {
      modelPath,
      voicesPath,
      voice: settings.voice.voiceName || "af_heart",
      speed: settings.voice.speed ?? 0.96,
      jobs: paragraphs.map((text, i) => ({ text, output: voiceFiles[i] }))
    };
    fs.writeFileSync(requestFile, JSON.stringify(request, null, 2), "utf8");
    execFileSync(pythonPath, [workerPath, requestFile], { stdio: "inherit", windowsHide: true });
  } else {
    for (let i = 0; i < paragraphs.length; i++) {
      await makePiperVoice(paragraphs[i], voiceFiles[i], settings);
    }
  }

  for (const file of voiceFiles) {
    if (!fs.existsSync(file) || fs.statSync(file).size < 2048) {
      throw new Error(`Voice engine did not create a valid WAV file: ${file}`);
    }
    const duration = ffprobeDuration(file);
    if (duration < 0.25) throw new Error(`Voice file is too short (${duration.toFixed(2)}s): ${file}`);
  }
  return voiceFiles;
}
function quoteConcat(p: string) {
  return p.replace(/\\/g, "/").replace(/'/g, "'\\''");
}

function pngCrc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(pngCrc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

// Creates one translucent rounded rectangle. A single PNG is overlaid behind
// each subtitle event, avoiding libass's separate square box on every line.
function writeRoundedSubtitleBackground(file: string, width = 920, height = 190, radius = 30, alpha = 153) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const cx = x < radius ? radius : x >= width - radius ? width - radius - 1 : x;
      const cy = y < radius ? radius : y >= height - radius ? height - radius - 1 : y;
      const dx = x - cx, dy = y - cy;
      const insideCorner = (x >= radius && x < width - radius) || (y >= radius && y < height - radius) || dx * dx + dy * dy <= radius * radius;
      if (insideCorner) {
        const i = row + 1 + x * 4;
        raw[i] = 0; raw[i + 1] = 0; raw[i + 2] = 0; raw[i + 3] = alpha;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))
  ]);
  fs.writeFileSync(file, png);
}

function writeRoundedHookBackground(file: string, width: number, height: number, radius = 34, alpha = 218) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const cx = x < radius ? radius : x >= width - radius ? width - radius - 1 : x;
      const cy = y < radius ? radius : y >= height - radius ? height - radius - 1 : y;
      const dx = x - cx, dy = y - cy;
      const insideCorner = (x >= radius && x < width - radius) || (y >= radius && y < height - radius) || dx * dx + dy * dy <= radius * radius;
      if (insideCorner) {
        const i = row + 1 + x * 4;
        raw[i] = 255; raw[i + 1] = 255; raw[i + 2] = 255; raw[i + 3] = alpha;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))
  ]);
  fs.writeFileSync(file, png);
}

function subtitleEnableExpression(entries: string[], offsetSeconds = 0): string {
  const ranges = entries.map(entry => {
    const match = entry.match(/(\d{2}:\d{2}:\d{2},\d{3}) --> (\d{2}:\d{2}:\d{2},\d{3})/);
    if (!match) return null;
    const toSeconds = (value: string) => {
      const [h, m, rest] = value.split(":");
      const [sec, ms] = rest.split(",");
      return Number(h) * 3600 + Number(m) * 60 + Number(sec) + Number(ms) / 1000;
    };
    return `between(t\,${toSeconds(match[1]).toFixed(3)}\,${toSeconds(match[2]).toFixed(3)})`;
  }).filter(Boolean);
  return ranges.length ? ranges.join("+") : "0";
}

async function renderOne(contentFile: string, settings: Settings, media: string[], music: string[], outputName?: string): Promise<string> {
  const content = readStoryContent(contentFile);
  const story = content.voiceover;
  const paragraphs = splitStory(story);
  if (!paragraphs.length) throw new Error(`Empty story: ${path.basename(contentFile)}`);

  const work = path.join(os.tmpdir(), `vidpro_${Date.now()}_${Math.random().toString(16).slice(2)}`);
  fs.mkdirSync(work, { recursive: true });

  const clips: string[] = [];
  const sceneDurations: number[] = [];
  const voiceFiles: string[] = [];
  const voiceDurations: number[] = [];
  const subtitleEntries: string[] = [];
  const transition = Math.min(0.6, Math.max(0.25, settings.render.transitionSeconds || 0.35));

  try {
    let narrationTimeline = content.hook ? 2 : 0;
    // Generate all paragraph WAVs in one Kokoro session; sentence pauses are added by the worker.
    const generatedVoiceFiles = await makeVoices(paragraphs, work, settings);

    for (let i = 0; i < paragraphs.length; i++) {
      const voiceFile = generatedVoiceFiles[i];
      const voiceDuration = ffprobeDuration(voiceFile);
      voiceFiles.push(voiceFile);
      voiceDurations.push(voiceDuration);

      // Captions follow sentence boundaries and never occupy more than two
      // compact lines. Their timing is distributed by word count.
      const entries = captionEntries(paragraphs[i], narrationTimeline, voiceDuration);
      subtitleEntries.push(...entries);
      narrationTimeline += voiceDuration;

      // Visual scenes are generated after narration timing is known. This keeps
      // subtitles/audio paragraph-based while changing the picture every ~3.5s.
    }

    // Keep visuals moving: each media item is shown for about 3.5 seconds.
    // When the media folder has fewer files than visual scenes, cycle from the
    // first file again until the full narration timeline is covered.
    const { width, height, fps } = settings.output;
    const targetSceneSeconds = 3.5;
    const totalNarration = voiceDurations.reduce((sum, value) => sum + value, 0);
    let visualStart = 0;
    let mediaIndex = 0;
    let sceneIndex = 0;
    while (visualStart < totalNarration - 0.001) {
      const sceneTarget = sceneIndex === 0 ? Math.max(2, settings.media.openingDuration || 3) : targetSceneSeconds;
      const sceneDuration = Math.min(sceneTarget, totalNarration - visualStart);
      const source = media[mediaIndex % media.length];
      const clip = path.join(work, `scene_${String(sceneIndex).padStart(3, "0")}.mkv`);
      const isImage = IMAGE_EXT.has(path.extname(source).toLowerCase());
      // xfade consumes one transition-length overlap from every clip after
      // the first. Extend every later clip (including the last) by that overlap
      // so the final picture track covers the full narration timeline.
      const clipDuration = sceneDuration + (sceneIndex > 0 ? transition : 0);
      const inputArgs = isImage
        ? ["-loop", "1", "-framerate", String(fps), "-i", source]
        : ["-stream_loop", "-1", "-i", source];

      if (isImage) {
        // Keep the full photo visible over a static blurred fill. Choose ONE
        // restrained motion per image: a centered zoom OR a gentle pan.
        const clipFrames = Math.max(2, Math.ceil(clipDuration * fps));
        const progress = `min(on/${clipFrames - 1},1)`;
        const motion = randomInt(7);
        let zoomExpr = "1";
        let xExpr = "(iw-iw/zoom)*0.5";
        let yExpr = "(ih-ih/zoom)*0.5";

        if (motion <= 2) {
          // Zoom only: no pan.
          zoomExpr = `1+0.15*${progress}`;
        } else {
          // Pan only: fixed, modest overscan; move in one direction.
          zoomExpr = "1.12";
          if (motion === 3) xExpr = `(iw-iw/zoom)*${progress}`;
          else if (motion === 4) xExpr = `(iw-iw/zoom)*(1-${progress})`;
          else if (motion === 5) yExpr = `(ih-ih/zoom)*${progress}`;
          else yExpr = `(ih-ih/zoom)*(1-${progress})`;
        }

        const imageFilter =
          `[0:v]split=2[bgsrc][fgsrc];` +
          `[bgsrc]scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,` +
          `crop=${width}:${height},boxblur=24:12,setsar=1[bg];` +
          `[fgsrc]scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,` +
          `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black@0,format=rgba,` +
          `zoompan=z='${zoomExpr}':x='${xExpr}':y='${yExpr}':d=1:s=${width}x${height}:fps=${fps},format=rgba[fg];` +
          `[bg][fg]overlay=(W-w)/2:(H-h)/2:format=auto,setsar=1,format=yuv420p[vout]`;
        execFileSync("ffmpeg", [
          "-y", ...inputArgs, "-t", String(clipDuration),
          "-filter_complex", imageFilter, "-map", "[vout]",
          "-an", "-c:v", "ffv1", "-level", "3", "-pix_fmt", "yuv420p",
          "-r", String(fps), clip
        ], { stdio: "inherit" });
      } else {
        const videoFilter =
          `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,` +
          `crop=${width}:${height},setsar=1,fps=${fps},format=yuv420p`;
        execFileSync("ffmpeg", [
          "-y", ...inputArgs, "-t", String(clipDuration), "-vf", videoFilter,
          "-an", "-c:v", "ffv1", "-level", "3", "-pix_fmt", "yuv420p",
          "-r", String(fps), clip
        ], { stdio: "inherit" });
      }
      clips.push(clip);
      sceneDurations.push(sceneDuration);
      visualStart += sceneDuration;
      mediaIndex++;
      sceneIndex++;
    }

    const silentVideo = path.join(work, "silent.mkv");

    if (clips.length === 1) {
      // Keep the intermediate lossless; the final MP4 is encoded only once.
      execFileSync("ffmpeg", ["-y", "-i", clips[0], "-an", "-c:v", "copy", silentVideo], { stdio: "inherit" });
    } else {
      const inputs = clips.flatMap(clip => ["-i", clip]);
      const filters: string[] = [];
      let previous = "[0:v]";
      let accumulated = sceneDurations[0];

      for (let i = 1; i < clips.length; i++) {
        const next = `[${i}:v]`;
        const output = i === clips.length - 1 ? "[vout]" : `[vx${i}]`;
        const offset = Math.max(0, accumulated - transition);
        // Rotate among restrained editorial transitions; avoid flashy effects.
        const transitionStyles = ["fade", "dissolve", "smoothleft", "smoothright", "wipeleft", "wiperight", "fadeblack"];
        const transitionStyle = transitionStyles[randomInt(transitionStyles.length)];
        filters.push(
          `${previous}${next}xfade=transition=${transitionStyle}:duration=${transition.toFixed(3)}:offset=${offset.toFixed(3)}${output}`
        );
        previous = output;
        if (i < sceneDurations.length - 1) accumulated += sceneDurations[i];
      }

      // FFV1 keeps every scene and crossfade lossless until final delivery.
      execFileSync("ffmpeg", [
        "-y", ...inputs,
        "-filter_complex", filters.join(";"),
        "-map", "[vout]", "-an", "-r", String(fps),
        "-c:v", "ffv1", "-level", "3", "-pix_fmt", "yuv420p", silentVideo
      ], { stdio: "inherit" });
    }

    const srtFile = path.join(work, "captions.srt");
    const srt = subtitleEntries.map((entry, i) => `${i + 1}\n${entry}\n`).join("\n");
    fs.writeFileSync(srtFile, srt, "utf8");

    // The hook occupies only the opening 2 seconds. Narration and captions
    // begin afterwards, so the screen never carries both hook and subtitles.
    const hookAssFile = path.join(work, "hook.ass");
    const hookBgFile = path.join(work, "hook_rounded_bg.png");
    const hookFontDir = path.join(ROOT, "assets", "fonts");
    const hookFontFile = path.join(hookFontDir, "NotoSerifDisplay-SemiBold.ttf");
    if (content.hook) {
      fs.mkdirSync(hookFontDir, { recursive: true });
      if (!fs.existsSync(hookFontFile)) {
        throw new Error(`Noto Serif Display hook font not found: ${hookFontFile}\\nPlace NotoSerifDisplay-SemiBold.ttf in assets/fonts.`);
      }

      const assEscape = (value: string) => value
        .replace(/\\\\/g, "\\\\\\\\")
        .replace(/{/g, "\\\\{")
        .replace(/}/g, "\\\\}")
        .replace(/\\r?\\n/g, "\\\\N");

      // Hook-only typography and panel. Keep the existing subtitle pipeline untouched.
      const hookFontSize = 100;
      const hookWords = content.hook.trim().split(/\\s+/);
      const hookLines: string[] = [];
      let hookLine = "";
      for (const word of hookWords) {
        const candidate = hookLine ? `${hookLine} ${word}` : word;
        if (candidate.length > 22 && hookLine) {
          hookLines.push(hookLine);
          hookLine = word;
        } else {
          hookLine = candidate;
        }
      }
      if (hookLine) hookLines.push(hookLine);
      const hookDisplayText = hookLines.join("\\n");

      const longestHookLine = Math.max(1, ...hookLines.map(line => line.length));
      const hookPanelWidth = Math.min(width - 80, Math.max(560, Math.ceil(longestHookLine * hookFontSize * 0.64 + 144)));
      const hookPanelHeight = Math.max(220, hookLines.length * 148 + 96);
      const hookPanelY = 135;
      const hookTextCenterY = hookPanelY + hookPanelHeight / 2;

      // Lower alpha makes the white glass panel noticeably more transparent.
      writeRoundedHookBackground(hookBgFile, hookPanelWidth, hookPanelHeight, 40, 148);

      const hookAss = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Hook,Noto Serif Display,${hookFontSize},&H003A263F,&H000000FF,&H00F7F1E8,&H00000000,0,0,0,0,100,100,0,0,1,0.8,0.4,5,34,34,0,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:03.00,Hook,,0,0,0,,{\\an5\\pos(${Math.round(width / 2)},${Math.round(hookTextCenterY)})\\fad(0,650)}${assEscape(hookDisplayText)}
`;
      fs.writeFileSync(hookAssFile, hookAss, "utf8");
    }

    const outputFile = path.join(DIRS.out, `${safeName(outputName || path.parse(contentFile).name)}.mp4`);
    const { videoCodec, preset, crf } = settings.output;
    // Keep subtitle glyphs fully opaque white. The rounded PNG is the only
    // background layer; ASS must not add its own box or semi-transparent edge.
    const subtitleFontFilter = settings.subtitles.enabled
      ? `subtitles='${escapeSubPath(srtFile)}':force_style='FontName=${settings.subtitles.fontName},FontSize=${Math.min(settings.subtitles.fontSize || 10, 10)},PrimaryColour=&H00FFFFFF,OutlineColour=&HFF000000,BackColour=&HFF000000,BorderStyle=1,Outline=0,Shadow=0,Alignment=2,MarginV=${Math.max(settings.subtitles.marginV || 50, 35)},WrapStyle=2'`
      : "";

    const voiceInputs = voiceFiles.flatMap(file => ["-i", file]);
    const args = ["-y", "-i", silentVideo];
    const chosenMusic = music.length ? music[0] : null;
    if (chosenMusic) args.push("-stream_loop", "-1", "-i", chosenMusic);
    args.push(...voiceInputs);

    const voiceStart = chosenMusic ? 2 : 1;
    const hookBgInputIndex = voiceStart + voiceFiles.length;
    if (content.hook) args.push("-loop", "1", "-i", hookBgFile);
    const hookFilter = content.hook
      ? `[0:v]setpts=PTS-STARTPTS[hookbase];[${hookBgInputIndex}:v]format=rgba,fade=t=out:st=2.35:d=0.65:alpha=1[hookbg];[hookbase][hookbg]overlay=x=(W-w)/2:y=135:enable='between(t,0,3)':eof_action=pass[hookpanel];[hookpanel]subtitles='${escapeSubPath(hookAssFile)}':fontsdir='${escapeSubPath(hookFontDir)}'[hookv]`
      : "[0:v]null[hookv]";
    let videoFilter = `${hookFilter};[hookv]null[vout]`;
    if (settings.subtitles.enabled) {
      // Build one rounded panel per caption event. Its width follows the longest
      // caption line and its height follows the actual line count, so one-line
      // captions no longer inherit the oversized two-line panel.
      const marginV = Math.max(settings.subtitles.marginV || 50, 35);
      const panelBottom = Math.max(0, height - marginV - 270);
      let previousVideo = "[hookv]";
      const overlayFilters: string[] = [];

      subtitleEntries.forEach((entry, index) => {
        const parts = entry.split("\n");
        const textLines = parts.slice(1).join("\n").split("\n").filter(Boolean);
        const lineCount = Math.max(1, textLines.length);
        const longestLine = Math.max(1, ...textLines.map(line => line.length));

        // Approximate Arial glyph width at the existing rendered subtitle size.
        // Side padding is 24px; vertical padding is 14px on both sides.
        const panelWidth = Math.min(width - 80, Math.max(260, Math.ceil(longestLine * 28 + 48)));
        const panelHeight = lineCount * 68 + 28;
        const panelY = Math.max(0, panelBottom - panelHeight);
        const bgPng = path.join(work, `subtitle_rounded_bg_${String(index).padStart(3, "0")}.png`);
        writeRoundedSubtitleBackground(bgPng, panelWidth, panelHeight, 22, 153);

        const inputIndex = voiceStart + voiceFiles.length + (content.hook ? 1 : 0) + index;
        args.push("-loop", "1", "-i", bgPng);

        const outputLabel = index === subtitleEntries.length - 1 ? "[bgdone]" : `[bg${index}]`;
        const enable = subtitleEnableExpression([entry], content.hook ? 3 : 0);
        overlayFilters.push(
          `${previousVideo}[${inputIndex}:v]overlay=x=(W-w)/2:y=${panelY}:eof_action=pass:shortest=1:enable='${enable}'${outputLabel}`
        );
        previousVideo = outputLabel;
      });

      videoFilter = `${hookFilter};${overlayFilters.join(";")};${previousVideo}${subtitleFontFilter},tpad=stop_mode=clone:stop_duration=3[vout]`;
    } else {
      videoFilter = `${hookFilter};[hookv]tpad=stop_mode=clone:stop_duration=3[vout]`;
    }
    const voiceLabels = voiceFiles.map((_, i) => `[${voiceStart + i}:a]`).join("");
    const musicFilter = chosenMusic
      ? `;[voice]asplit=2[voice_sc][voice_mix];[1:a]aresample=48000,loudnorm=I=-18:TP=-2:LRA=7,volume=${Math.min(0.75, Math.max(0, settings.audio.musicVolume * 1.35))}[music];[music][voice_sc]sidechaincompress=threshold=0.08:ratio=2.5:attack=40:release=500[ducked];[ducked][voice_mix]amix=inputs=2:duration=first:dropout_transition=0[mix]`
      : "";

    const voiceDelay = content.hook ? "adelay=3000|3000," : "";
    const audioFilter = `${voiceLabels}concat=n=${voiceFiles.length}:v=0:a=1,aresample=48000,loudnorm=I=-16:TP=-1.5:LRA=9,${voiceDelay}volume=${settings.audio.voiceVolume}[voice]${musicFilter}`;
    args.push("-filter_complex", `${audioFilter};${videoFilter}`, "-map", "[vout]", "-map", chosenMusic ? "[mix]" : "[voice]");
    args.push("-t", String(totalNarration + (content.hook ? 3 : 0) + 0.25), "-c:v", videoCodec, "-preset", preset, "-crf", String(crf),
      "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", outputFile);

    execFileSync("ffmpeg", args, { stdio: "inherit" });
    console.log(`\nCreated: ${outputFile}`);
    return outputFile;
  } finally {
    if (!settings.render.keepTempFiles) fs.rmSync(work, { recursive: true, force: true });
  }
}
type DailyConfig = {
  activePool: string;
  videosPerRun: number;
  openingNoRepeatWindow: number;
  mediaPools: Record<string, { folder: string; productUrl?: string }>;
  campaignCalendar?: { enabled?: boolean; pageProjectPath?: string; localSectionFolder?: string };
};
type DescriptionEntry = { title: string; description: string; productUrl: string };
type DescriptionTracking = { fileName: string; usedAt: string };
type VideoInfoConfig = {
  titleTemplate: string;
  descriptionTemplate: string;
  cta: string;
  hashtag: string;
  limits: { title: number; description: number; cta: number; hashtag: number; finalCaption?: number };
};
type ContentRecord = { contentId: string; fileName: string; status: "pending" | "used"; usedAt?: string; videoId?: string };
type VideoRecord = {
  videoId: string; sequence: number; contentId: string; contentFile: string; mediaPool: string;
  outputFile: string; status: "rendered" | "uploaded"; createdAt: string; driveFolderId?: string;
  driveFolderName?: string; spreadsheetUrl?: string; productUrl: string; descriptionFile?: string; publishValues?: string[][];
};
type Tracking = { nextSequence: number; contents: ContentRecord[]; videos: VideoRecord[]; openingHistory: string[]; descriptionHistory?: DescriptionTracking[] };

const TRACK_DIR = path.join(ROOT, "05_Tracking");
const TRACK_FILE = path.join(TRACK_DIR, "tracking.json");
const DAILY_FILE = path.join(DIRS.config, "daily.json");
const VIDEO_INFO_FILE = path.join(DIRS.config, "video_info.json");

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}
function writeJsonAtomic(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(temp, file);
}
function loadDotEnv() {
  const file = path.join(ROOT, ".env");
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index < 1) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!process.env[key]) process.env[key] = value;
  }
}
function slugify(value: string) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70) || "story";
}
function contentSort(a: string, b: string) {
  const an = path.basename(a), bn = path.basename(b);
  const am = an.match(/^(\d+)/), bm = bn.match(/^(\d+)/);
  if (am && bm && Number(am[1]) !== Number(bm[1])) return Number(am[1]) - Number(bm[1]);
  if (am && !bm) return -1;
  if (!am && bm) return 1;
  return an.localeCompare(bn, undefined, { numeric: true, sensitivity: "base" });
}
function contentKey(file: string) { return path.basename(file, path.extname(file)); }
function loadTracking(contents: string[]): Tracking {
  fs.mkdirSync(TRACK_DIR, { recursive: true });
  let tracking: Tracking;
  if (fs.existsSync(TRACK_FILE)) tracking = readJson<Tracking>(TRACK_FILE);
  else tracking = { nextSequence: 1, contents: [], videos: [], openingHistory: [] };
  const known = new Set(tracking.contents.map(x => x.contentId));
  for (const file of contents) {
    const id = contentKey(file);
    if (!known.has(id)) tracking.contents.push({ contentId: id, fileName: path.basename(file), status: "pending" });
  }
  // Keep deleted source files in tracking; never reset historical usage.
  tracking.nextSequence = Math.max(1, tracking.nextSequence || 1, ...tracking.videos.map(v => v.sequence + 1));
  writeJsonAtomic(TRACK_FILE, tracking);
  return tracking;
}
function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
function selectRandomizedMedia(files: string[], history: string[], noRepeatWindow: number) {
  const recent = new Set(history.slice(-Math.max(0, noRepeatWindow)));
  const possibleOpeners = files.filter(file => !recent.has(path.resolve(file)));
  const openerPool = possibleOpeners.length ? possibleOpeners : files;
  const opener = openerPool[randomInt(openerPool.length)];
  const rest = shuffle(files.filter(file => file !== opener));
  return { media: [opener, ...rest], opener: path.resolve(opener) };
}
function replaceTokens(template: string, values: Record<string, string>) {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key: string) => values[key] ?? "");
}
function truncateAtWord(value: string, maxLength: number) {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) return text;
  if (maxLength <= 0) return "";
  const clipped = text.slice(0, maxLength + 1);
  const lastSpace = clipped.lastIndexOf(" ");
  return (lastSpace > Math.floor(maxLength * 0.6) ? clipped.slice(0, lastSpace) : text.slice(0, maxLength)).trim();
}
type StoryContent = { id: string; hook: string; voiceover: string };

function readStoryContent(contentFile: string): StoryContent {
  const ext = path.extname(contentFile).toLowerCase();
  if (ext === ".json") {
    const data = readJson<{ id: string; hook: string; voiceover: string }>(contentFile);
    const fileId = path.basename(contentFile, ext);
    if (typeof data.id !== "string" && typeof data.id !== "number") {
      throw new Error(`Content JSON ${path.basename(contentFile)} must have an id.`);
    }
    if (String(data.id) !== fileId) {
      throw new Error(`Content ID mismatch: filename is ${fileId}.json but JSON id is ${data.id}.`);
    }
    if (typeof data.hook !== "string" || !data.hook.trim()) {
      throw new Error(`Content JSON ${path.basename(contentFile)} must have a non-empty hook.`);
    }
    if (typeof data.voiceover !== "string" || !data.voiceover.trim()) {
      throw new Error(`Content JSON ${path.basename(contentFile)} must have a non-empty voiceover.`);
    }
    return { id: String(data.id), hook: data.hook.trim(), voiceover: data.voiceover.trim() };
  }
  const voiceover = fs.readFileSync(contentFile, "utf8").trim();
  return { id: path.basename(contentFile, ext), hook: "", voiceover };
}

const DESCRIPTION_POOL_DIR = path.join(ROOT, "06_Description_Pools");

function selectDescription(activePool: string, tracking: Tracking): { entry: DescriptionEntry; fileName: string } {
  const poolDir = path.join(DESCRIPTION_POOL_DIR, activePool);
  if (!fs.existsSync(poolDir)) {
    throw new Error(`Description pool not found: ${poolDir}. Create a matching folder under 06_Description_Pools.`);
  }
  const files = listFiles(poolDir, new Set([".json"]));
  if (!files.length) throw new Error(`No description JSON files found in ${poolDir}.`);
  const entries = files.map(file => {
    const entry = readJson<DescriptionEntry>(file);
    if (!entry.title?.trim() || !entry.description?.trim() || !entry.productUrl?.trim()) {
      throw new Error(`Description file must contain title, description and productUrl: ${path.basename(file)}`);
    }
    if (!/^https?:\/\//i.test(entry.productUrl.trim())) {
      throw new Error(`productUrl must start with http:// or https:// in ${path.basename(file)}`);
    }
    return { entry, fileName: path.basename(file) };
  });
  const used = new Set((tracking.descriptionHistory || []).map(item => item.fileName));
  const available = entries.filter(item => !used.has(item.fileName));
  const selected = (available.length ? available : entries)[randomInt(available.length || entries.length)];
  tracking.descriptionHistory = [...(tracking.descriptionHistory || []), {
    fileName: selected.fileName,
    usedAt: new Date().toISOString()
  }].slice(-files.length);
  return selected;
}

function makeVideoInfo(description: DescriptionEntry, config: VideoInfoConfig) {
  const productUrl = description.productUrl.trim();
  const title = truncateAtWord(description.title, config.limits.title);
  const cta = truncateAtWord(config.cta || "Shop here", config.limits.cta);
  const hashtag = truncateAtWord(config.hashtag, config.limits.hashtag);
  // The publisher consumes the five existing columns and places this CTA + URL
  // at the very beginning of the final caption. Reserve room for that prefix,
  // the description and the hashtags within the strict cross-platform limit.
  const finalCaptionLimit = config.limits.finalCaption || 500;
  const linkPrefix = `${cta}: ${productUrl}`;
  const separatorLength = 4; // blank lines around the description
  const reservedLength = linkPrefix.length + separatorLength + hashtag.length;
  if (reservedLength >= finalCaptionLimit) {
    throw new Error(`CTA, Product URL and hashtags already exceed the ${finalCaptionLimit}-character cross-platform caption limit. Shorten the URL or hashtags.`);
  }
  const descriptionBudget = Math.min(
    config.limits.description,
    finalCaptionLimit - reservedLength,
  );
  const descriptionText = truncateAtWord(description.description, descriptionBudget);
  const finalCaptionLength = linkPrefix.length + separatorLength + descriptionText.length + hashtag.length;
  if (finalCaptionLength > finalCaptionLimit) {
    throw new Error(`Generated caption is ${finalCaptionLength} characters; limit is ${finalCaptionLimit}.`);
  }
  return [
    ["title", "description", "cta", "hashtag", "url"],
    [title, descriptionText, cta, hashtag, productUrl],
  ];
}

function makeCampaignVideoInfo(metadata: CampaignListingMetadata, config: VideoInfoConfig) {
  const section = metadata.section.trim();
  const sectionTagMap: Record<string, string[]> = {
    "bridal": ["#BridalNails", "#WeddingNails", "#BridalPressOnNails"],
    "bridesmaid": ["#BridesmaidNails", "#WeddingPartyNails", "#BridesmaidGifts"],
    "luxe and valentine": ["#LuxuryPressOnNails", "#RomanticNails", "#ValentinesNails"],
    "everyday elegance": ["#EverydayNails", "#ElegantNails", "#MinimalistNails"],
    "celestial and vacation": ["#CelestialNails", "#VacationNails", "#SummerNails"],
    "coquette and y2k": ["#CoquetteNails", "#Y2KNails", "#CuteNailDesigns"],
    "gothic and halloween": ["#GothicNails", "#DarkNails", "#HalloweenNails"],
    "christmas": ["#ChristmasNails", "#HolidayNails", "#FestiveNails"],
  };
  const key = section.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();
  const sectionTags = sectionTagMap[key] || [`#${section.replace(/[^a-zA-Z0-9]/g, "")}Nails`];
  const productTags = metadata.tags.map(tag => `#${tag.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9]+/g, "")}`).filter(tag => tag.length > 2);
  const hashtags = [...new Set(["#LoveCoatedNail", "#PressOnNails", ...sectionTags, ...productTags])].slice(0, 10).join(" ");
  const titleTemplate = config.titleTemplate || "{productTitle} | Love Coated Nail";
  const descriptionTemplate = config.descriptionTemplate || "{productDescription}";
  const title = truncateAtWord(replaceTokens(titleTemplate, { productTitle: metadata.title, section, contentTitle: metadata.title }), config.limits.title);
  const baseDescription = metadata.description || `${metadata.title} by Love Coated Nail. Discover this ${section.toLowerCase()} press-on nail design.`;
  const description = truncateAtWord(replaceTokens(descriptionTemplate, { productTitle: metadata.title, productDescription: baseDescription, section, contentText: baseDescription }), config.limits.description);
  return makeVideoInfo({ title, description, productUrl: metadata.url }, { ...config, titleTemplate: "{contentTitle}", descriptionTemplate: "{contentText}", hashtag: hashtags, cta: "Shop here" });
}

function requiredEnv(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Google Drive upload is not configured. Add ${name} to .env when you are ready.`);
  return value;
}
async function googleAccessToken() {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: requiredEnv("GOOGLE_CLIENT_ID"), client_secret: requiredEnv("GOOGLE_CLIENT_SECRET"), refresh_token: requiredEnv("GOOGLE_REFRESH_TOKEN"), grant_type: "refresh_token" }),
  });
  const payload: any = await response.json();
  if (!response.ok || !payload.access_token) throw new Error(`Google OAuth refresh failed: ${JSON.stringify(payload)}`);
  return payload.access_token as string;
}
async function googleApi(token: string, url: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers || {}); headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(url, { ...init, headers });
  const raw = await response.text();
  let data: any = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw }; }
  if (!response.ok) throw new Error(`Google API ${response.status}: ${JSON.stringify(data)}`);
  return data;
}
async function driveFindChild(token: string, parentId: string, name: string) {
  const q = `'${parentId}' in parents and name = '${name.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}' and trashed = false`;
  const params = new URLSearchParams({ q, fields: "files(id,name,mimeType,webViewLink)", pageSize: "100" });
  const result = await googleApi(token, `https://www.googleapis.com/drive/v3/files?${params}`);
  return (result.files || [])[0] || null;
}
async function driveCreateFolder(token: string, parentId: string, name: string) {
  const existing = await driveFindChild(token, parentId, name);
  if (existing) return existing;
  return googleApi(token, "https://www.googleapis.com/drive/v3/files?fields=id,name", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [parentId] }),
  });
}
async function driveUploadVideo(token: string, folderId: string, filePath: string) {
  const existing = await driveFindChild(token, folderId, "video.mp4");
  if (existing) return existing;
  const boundary = `vidpro_${Date.now()}`;
  const metadata = JSON.stringify({ name: "video.mp4", mimeType: "video/mp4", parents: [folderId] });
  const video = fs.readFileSync(filePath);
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Type: video/mp4\r\n\r\n`), video,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  return googleApi(token, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,webViewLink", {
    method: "POST", headers: { "content-type": `multipart/related; boundary=${boundary}` }, body,
  });
}
async function createVideoSheet(token: string, folderId: string, values: string[][]) {
  const existing = await driveFindChild(token, folderId, "video-info");
  const sheet = existing?.id
    ? { spreadsheetId: existing.id, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${existing.id}/edit` }
    : await googleApi(token, "https://sheets.googleapis.com/v4/spreadsheets", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ properties: { title: "video-info" }, sheets: [{ properties: { title: "Publish Info", gridProperties: { frozenRowCount: 1 } } }] }),
  });
  if (!existing) {
    const file = await googleApi(token, `https://www.googleapis.com/drive/v3/files/${sheet.spreadsheetId}?fields=id,parents`);
    const params = new URLSearchParams({ addParents: folderId, fields: "id,parents,webViewLink" });
    if (file.parents?.length) params.set("removeParents", file.parents.join(","));
    await googleApi(token, `https://www.googleapis.com/drive/v3/files/${sheet.spreadsheetId}?${params}`, { method: "PATCH" });
  }
  const range = encodeURIComponent("'Publish Info'!A1:E2");
  await googleApi(token, `https://sheets.googleapis.com/v4/spreadsheets/${sheet.spreadsheetId}/values/${range}?valueInputOption=RAW`, {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ values }),
  });
  return { spreadsheetUrl: sheet.spreadsheetUrl };
}
async function uploadVideoBundle(record: VideoRecord, values: string[][], parentId: string) {
  const token = await googleAccessToken();
  const root = await googleApi(token, `https://www.googleapis.com/drive/v3/files/${parentId}?fields=id,name,mimeType,capabilities(canAddChildren)`);
  if (root.mimeType !== "application/vnd.google-apps.folder") throw new Error("Configured Google Drive parent ID is not a folder.");
  if (root.capabilities?.canAddChildren === false) throw new Error("Google account cannot add files to the configured Drive folder.");
  const folder = await driveCreateFolder(token, parentId, record.driveFolderName!);
  await driveUploadVideo(token, folder.id, record.outputFile);
  const sheet = await createVideoSheet(token, folder.id, values);
  record.driveFolderId = folder.id;
  record.spreadsheetUrl = sheet.spreadsheetUrl;
  record.status = "uploaded";
}

async function main() {
  ensureFolders(); loadDotEnv();
  console.log("\\n==================================");
  console.log("             VIDPRO DAILY");
  console.log("==================================\\n");
  const settings = readSettings();
  const daily = readJson<DailyConfig>(DAILY_FILE);
  const infoConfig = readJson<VideoInfoConfig>(VIDEO_INFO_FILE);
  checkTool("ffmpeg", ["-version"]); checkTool("ffprobe", ["-version"]);
  if (!settings.voice.enabled) throw new Error("Voice-over is disabled. Enable it in config/settings.json.");
  if ((settings.voice.engine || "piper") === "kokoro") {
    const pythonPath = path.resolve(ROOT, settings.voice.pythonPath || ".venv-kokoro/Scripts/python.exe");
    if (!fs.existsSync(pythonPath)) throw new Error(`Kokoro is not installed. Run setup_kokoro.bat first. Missing: ${pythonPath}`);
  } else checkTool("python", ["-m", "piper_tts", "--help"]);

  const pool = daily.mediaPools[daily.activePool];
  if (!pool) throw new Error(`Unknown activePool '${daily.activePool}' in config/daily.json.`);
  let mediaDir = path.resolve(ROOT, pool.folder);
  let activeMediaPool = daily.activePool;
  let media: string[];
  let campaignMetadata: CampaignListingMetadata | undefined;
  if (daily.campaignCalendar?.enabled) {
    const pageProjectPath = path.resolve(ROOT, daily.campaignCalendar.pageProjectPath || process.env.LCN_PAGE_PROJECT_PATH || '../autopost-lcn-page');
    const resolved = await resolveCampaignMedia(pageProjectPath, daily.campaignCalendar.localSectionFolder);
    mediaDir = resolved.folder;
    activeMediaPool = `Campaign_${resolved.section}`;
    media = resolved.files;
    campaignMetadata = resolved.metadata;
    console.log(`Campaign media source: ${resolved.source}`);
    console.log(`Campaign metadata: ${resolved.metadata.title} | listing ${resolved.metadata.listingId} | ${resolved.metadata.url}`);
  } else {
    if (!fs.existsSync(mediaDir)) throw new Error(`Media pool folder not found: ${mediaDir}`);
    media = listFiles(mediaDir, MEDIA_EXT);
  }
  const music = listFiles(DIRS.music, MUSIC_EXT);
  const contents = listFiles(DIRS.content, new Set([".json", ".txt"])).sort(contentSort);
  if (!media.length) throw new Error(`No supported media found in ${mediaDir}.`);
  if (!contents.length) throw new Error("Add numbered .json content files (or legacy .txt files) to 03_Content.");
  const tracking = loadTracking(contents);
  console.log(`Media pool: ${activeMediaPool} (${media.length} files) | Music: ${music.length} | Content: ${contents.length}`);

  // A rendered item can be uploaded later without consuming the voice-over again.
  const uploadReady = tracking.videos.filter(v => v.status === "rendered" && fs.existsSync(v.outputFile));
  const googleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN);
  if (uploadReady.length && googleConfigured) {
    for (const record of uploadReady) {
      try {
        const values = record.publishValues || (() => {
          const selected = selectDescription(record.mediaPool, tracking);
          record.descriptionFile = selected.fileName;
          record.productUrl = selected.entry.productUrl;
          record.publishValues = makeVideoInfo(selected.entry, infoConfig);
          return record.publishValues;
        })();
        await uploadVideoBundle(record, values, process.env.GOOGLE_DRIVE_FOLDER_ID || "1XPqPta8tk4MTp1tYFJCwMldVcZYXQoOF");
        writeJsonAtomic(TRACK_FILE, tracking);
        console.log(`Uploaded pending video ${record.videoId}.`);
      } catch (error) {
        console.error(`Upload retry failed for ${record.videoId}:`, error);
      }
    }
  }

  const pending = contents.map(file => tracking.contents.find(c => c.fileName === path.basename(file)))
    .filter((c): c is ContentRecord => Boolean(c && c.status === "pending"));
  if (!pending.length) {
    console.log("No pending voice-over content. Checking automatic content generation...");
    const generated = await generateContentBatch({
      rootDir: ROOT,
      contentDir: DIRS.content,
      existingFiles: contents,
      trackedIds: tracking.contents.map(item => item.contentId),
      batchSize: 10
    });
    for (const story of generated) {
      const fileName = `${story.id}.json`;
      tracking.contents.push({ contentId: story.id, fileName, status: "pending" });
      pending.push(tracking.contents[tracking.contents.length - 1]);
    }
    writeJsonAtomic(TRACK_FILE, tracking);
  }

  const count = Math.max(1, Math.floor(daily.videosPerRun || 1));
  for (const content of pending.slice(0, count)) {
    const contentFile = path.join(DIRS.content, content.fileName);
    const sequence = tracking.nextSequence++;
    const videoId = `VIDPRO-${String(sequence).padStart(6, "0")}`;
    const folderName = `VIDPRO_${String(sequence).padStart(6, "0")}_${slugify(content.contentId)}`;
    const outputName = folderName;
    const selection = selectRandomizedMedia(media, tracking.openingHistory, daily.openingNoRepeatWindow ?? 3);
    const chosenMusic = music.length ? [music[randomInt(music.length)]] : [];
    console.log(`\\nRendering ${content.fileName} as ${videoId}`);
    console.log(`Opening source: ${path.basename(selection.opener)} | Media shuffled: ${selection.media.length}`);
    const outputFile = await renderOne(contentFile, settings, selection.media, chosenMusic, outputName);

    // Voice-over becomes Used only after the MP4 has rendered successfully.
    content.status = "used"; content.usedAt = new Date().toISOString(); content.videoId = videoId;
    tracking.openingHistory.push(selection.opener);
    tracking.openingHistory = tracking.openingHistory.slice(-Math.max(5, daily.openingNoRepeatWindow ?? 3));
    let publishValues: string[][];
    let productUrl: string;
    let descriptionFile: string | undefined;
    if (campaignMetadata) {
      publishValues = makeCampaignVideoInfo(campaignMetadata, infoConfig);
      productUrl = campaignMetadata.url;
    } else {
      const selectedDescription = selectDescription(daily.activePool, tracking);
      publishValues = makeVideoInfo(selectedDescription.entry, infoConfig);
      productUrl = selectedDescription.entry.productUrl;
      descriptionFile = selectedDescription.fileName;
    }
    const record: VideoRecord = {
      videoId, sequence, contentId: content.contentId, contentFile: content.fileName, mediaPool: activeMediaPool,
      outputFile, status: "rendered", createdAt: new Date().toISOString(), driveFolderName: folderName,
      productUrl, descriptionFile, publishValues,
    };
    tracking.videos.push(record);
    writeJsonAtomic(TRACK_FILE, tracking);

    if (googleConfigured) {
      try {
        await uploadVideoBundle(record, publishValues, process.env.GOOGLE_DRIVE_FOLDER_ID || "1XPqPta8tk4MTp1tYFJCwMldVcZYXQoOF");
        writeJsonAtomic(TRACK_FILE, tracking);
        console.log(`Uploaded ${videoId} to Google Drive. Sheet: ${record.spreadsheetUrl}`);
      } catch (error) {
        console.error(`Video rendered and tracked, but Drive upload failed for ${videoId}:`, error);
        console.log("It will be retried on a later run while the local MP4 still exists.");
      }
    } else {
      console.log("Google upload is not configured yet. MP4 saved locally; tracking status is rendered.");
    }
  }
  console.log("\\nVidPro daily run finished.");
}

main().catch(err => {
  console.error("\\nVIDPRO ERROR:\\n" + (err?.stack || err));
  console.log("\\nPress Enter to close.");
  process.stdin.resume();
  process.stdin.once("data", () => process.exit(1));
});
