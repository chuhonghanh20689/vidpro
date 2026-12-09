import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { deflateSync } from "node:zlib";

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
  media: { selection: string; imageDurationFallback: number; videoAudio: boolean };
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

function subtitleEnableExpression(entries: string[]): string {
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

async function renderOne(contentFile: string, settings: Settings, media: string[], music: string[]) {
  const story = fs.readFileSync(contentFile, "utf8").trim();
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
    let narrationTimeline = 0;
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
      const sceneDuration = Math.min(targetSceneSeconds, totalNarration - visualStart);
      const source = media[mediaIndex % media.length];
      const clip = path.join(work, `scene_${String(sceneIndex).padStart(3, "0")}.mkv`);
      const isImage = IMAGE_EXT.has(path.extname(source).toLowerCase());
      const clipDuration = sceneDuration + (visualStart + sceneDuration < totalNarration - 0.001 ? transition : 0);
      const vf = isImage
        ? `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height},zoompan=z='min(zoom+0.0006,1.06)':d=${Math.ceil(clipDuration * fps)}:s=${width}x${height}:fps=${fps},setsar=1,format=yuv420p`
        : `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height},setsar=1,fps=${fps},format=yuv420p`;
      const inputArgs = isImage
        ? ["-loop", "1", "-framerate", String(fps), "-i", source]
        : ["-stream_loop", "-1", "-i", source];

      execFileSync("ffmpeg", [
        "-y", ...inputArgs, "-t", String(clipDuration), "-vf", vf,
        "-an", "-c:v", "ffv1", "-level", "3", "-pix_fmt", "yuv420p",
        "-r", String(fps), clip
      ], { stdio: "inherit" });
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
        const offset = Math.max(0, accumulated);
        filters.push(
          `${previous}${next}xfade=transition=fade:duration=${transition.toFixed(3)}:offset=${offset.toFixed(3)}${output}`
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

    const outputFile = path.join(DIRS.out, `${safeName(path.parse(contentFile).name)}.mp4`);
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
    let videoFilter = "[0:v]null[vout]";
    if (settings.subtitles.enabled) {
      // Build one rounded panel per caption event. Its width follows the longest
      // caption line and its height follows the actual line count, so one-line
      // captions no longer inherit the oversized two-line panel.
      const marginV = Math.max(settings.subtitles.marginV || 50, 35);
      const panelBottom = Math.max(0, height - marginV - 270);
      let previousVideo = "[0:v]";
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

        const inputIndex = voiceStart + voiceFiles.length + index;
        args.push("-loop", "1", "-i", bgPng);

        const outputLabel = index === subtitleEntries.length - 1 ? "[bgdone]" : `[bg${index}]`;
        const enable = subtitleEnableExpression([entry]);
        overlayFilters.push(
          `${previousVideo}[${inputIndex}:v]overlay=x=(W-w)/2:y=${panelY}:eof_action=pass:shortest=1:enable='${enable}'${outputLabel}`
        );
        previousVideo = outputLabel;
      });

      videoFilter = `${overlayFilters.join(";")};${previousVideo}${subtitleFontFilter}[vout]`;
    }
    const voiceLabels = voiceFiles.map((_, i) => `[${voiceStart + i}:a]`).join("");
    const musicFilter = chosenMusic
      ? `;[voice]asplit=2[voice_sc][voice_mix];[1:a]aresample=48000,loudnorm=I=-18:TP=-2:LRA=7,volume=${Math.min(0.75, Math.max(0, settings.audio.musicVolume * 1.35))}[music];[music][voice_sc]sidechaincompress=threshold=0.08:ratio=2.5:attack=40:release=500[ducked];[ducked][voice_mix]amix=inputs=2:duration=first:dropout_transition=0[mix]`
      : "";

    const audioFilter = `${voiceLabels}concat=n=${voiceFiles.length}:v=0:a=1,aresample=48000,loudnorm=I=-16:TP=-1.5:LRA=9,volume=${settings.audio.voiceVolume}[voice]${musicFilter}`;
    args.push("-filter_complex", `${audioFilter};${videoFilter}`, "-map", "[vout]", "-map", chosenMusic ? "[mix]" : "[voice]");
    args.push("-shortest", "-c:v", videoCodec, "-preset", preset, "-crf", String(crf),
      "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", outputFile);

    execFileSync("ffmpeg", args, { stdio: "inherit" });
    console.log(`\nCreated: ${outputFile}`);
  } finally {
    if (!settings.render.keepTempFiles) fs.rmSync(work, { recursive: true, force: true });
  }
}
async function main() {
  ensureFolders();
  console.log("\n==================================");
  console.log("             VIDPRO");
  console.log("      Local Story Video Maker");
  console.log("==================================\n");
  const settings = readSettings();
  checkTool("ffmpeg", ["-version"]);
  checkTool("ffprobe", ["-version"]);
  if (settings.voice.enabled) {
    const engine = settings.voice.engine || "piper";
    if (engine === "kokoro") {
      const pythonPath = path.resolve(ROOT, settings.voice.pythonPath || ".venv-kokoro/Scripts/python.exe");
      if (!fs.existsSync(pythonPath)) throw new Error(`Kokoro is not installed. Run setup_kokoro.bat first. Missing: ${pythonPath}`);
    } else {
      checkTool("python", ["-m", "piper_tts", "--help"]);
    }
  }

  const media = listFiles(DIRS.media, MEDIA_EXT);
  const music = listFiles(DIRS.music, MUSIC_EXT);
  const contents = listFiles(DIRS.content, new Set([".txt"]));
  console.log(`Media: ${media.length} | Music: ${music.length} | Content files: ${contents.length}`);
  if (!media.length) throw new Error("Add at least one image or video to 01_Media.");
  if (!contents.length) throw new Error("Add at least one .txt story file to 03_Content.");
  if (!settings.voice.enabled) throw new Error("Voice-over is disabled. Enable it in config/settings.json.");

  const rl = createInterface({ input, output });
  try {
    console.log("\nStory files:");
    contents.forEach((f, i) => console.log(`  ${i + 1}. ${path.basename(f)}`));
    const answer = await rl.question("\nEnter a number to render, or A to render all: ");
    const selected = answer.trim().toLowerCase() === "a"
      ? contents
      : [contents[Number(answer.trim()) - 1]].filter(Boolean);
    if (!selected.length) throw new Error("No valid story selected.");
    for (const file of selected) {
      console.log(`\nRendering ${path.basename(file)}...`);
      await renderOne(file, settings, media, music);
    }
    console.log("\nVidPro finished.");
  } finally {
    rl.close();
  }
}

main().catch(err => {
  console.error("\nVIDPRO ERROR:\n" + (err?.stack || err));
  console.log("\nPress Enter to close.");
  process.stdin.resume();
  process.stdin.once("data", () => process.exit(1));
});
