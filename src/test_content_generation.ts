import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { generateContentBatch } from "./content_generator.js";

const ROOT = path.resolve(__dirname, "..");

function loadDotEnv() {
  const file = path.join(ROOT, ".env");
  if (!fs.existsSync(file)) throw new Error("Không tìm thấy file .env trong thư mục VidPro.");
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

async function main() {
  loadDotEnv();
  const sourceContentDir = path.join(ROOT, "03_Content");
  if (!fs.existsSync(sourceContentDir)) throw new Error(`Không tìm thấy thư mục: ${sourceContentDir}`);
  const sourceFiles = fs.readdirSync(sourceContentDir)
    .filter(name => /^\d+\.json$/i.test(name))
    .sort((a, b) => Number(path.basename(a, ".json")) - Number(path.basename(b, ".json")));
  if (!sourceFiles.length) throw new Error("Không tìm thấy content JSON dạng số trong 03_Content.");

  // Run in an isolated temporary directory. Never edit live 03_Content or 05_Tracking.
  const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vidpro-groq-content-test-"));
  const testContentDir = path.join(testRoot, "03_Content");
  fs.mkdirSync(testContentDir, { recursive: true });
  const copiedFiles = sourceFiles.map(name => {
    const destination = path.join(testContentDir, name);
    fs.copyFileSync(path.join(sourceContentDir, name), destination);
    return destination;
  });

  console.log("\n=== VIDPRO GROQ CONTENT GENERATION TEST ===");
  console.log(`Source examples: ${copiedFiles.length}`);
  console.log("Mode: isolated test — live content/tracking will not be changed.");
  console.log("Requesting 10 new stories from Groq...\n");

  const generated = await generateContentBatch({
    rootDir: testRoot,
    contentDir: testContentDir,
    existingFiles: copiedFiles,
    trackedIds: sourceFiles.map(name => path.basename(name, ".json")),
    batchSize: 10
  });

  console.log("\n✅ CONTENT GENERATION TEST PASSED");
  console.log(`Generated: ${generated.length}/10`);
  for (const story of generated) {
    console.log(`- ${story.id}.json | ${story.hook} | ${story.voiceover.length} characters`);
  }
  console.log(`\nTest files saved separately at: ${testContentDir}`);
  console.log("Live 03_Content and 05_Tracking were not modified.");
}

main().catch(error => {
  console.error("\n❌ Content generation test failed:");
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
