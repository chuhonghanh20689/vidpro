import fs from "node:fs";
import path from "node:path";

export type GeneratedStory = { id: string; hook: string; voiceover: string };
type StoryHistory = GeneratedStory & { generatedAt?: string; sourceFile?: string };

type GeneratorOptions = {
  rootDir: string;
  contentDir: string;
  existingFiles: string[];
  trackedIds: string[];
  batchSize?: number;
};

const DEFAULT_MODEL = "openai/gpt-oss-120b";
const HISTORY_FILE = "content_generation_history.json";
const MIN_VOICEOVER = 700;
const MAX_VOICEOVER = 1100;

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9]+/g, " ").trim();
}

function wordCount(value: string): number {
  return value.trim().split(/\s+/).filter(Boolean).length;
}

function atomicWrite(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(temp, file);
}

function readExistingStories(files: string[]): StoryHistory[] {
  const stories: StoryHistory[] = [];
  for (const file of files) {
    try {
      if (path.extname(file).toLowerCase() !== ".json") continue;
      const data = readJson<GeneratedStory>(file);
      if (data && typeof data.hook === "string" && typeof data.voiceover === "string") {
        stories.push({ ...data, sourceFile: path.basename(file) });
      }
    } catch (error) {
      console.warn(`Could not read existing content ${path.basename(file)} for generation context:`, error);
    }
  }
  return stories;
}

function parseJsonResponse(text: string): GeneratedStory[] {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const parsed = JSON.parse(cleaned) as { contents?: unknown };
  if (!Array.isArray(parsed.contents)) throw new Error("Groq response must contain a 'contents' array.");
  return parsed.contents.map((item: any) => ({
    id: String(item?.id ?? ""),
    hook: String(item?.hook ?? "").trim(),
    voiceover: String(item?.voiceover ?? "").trim()
  }));
}

function validateStories(stories: GeneratedStory[], prior: StoryHistory[], expected: number): GeneratedStory[] {
  const seenHooks = new Set(prior.map(item => normalize(item.hook)));
  const seenTexts = new Set(prior.map(item => normalize(item.voiceover)));
  const accepted: GeneratedStory[] = [];

  for (const story of stories) {
    const hookKey = normalize(story.hook);
    const textKey = normalize(story.voiceover);
    const chars = story.voiceover.length;
    // Catch common explicit named-character constructions; the prompt also forbids names.
    const storyText = `${story.hook} ${story.voiceover}`;
    const hasNamedCharacter = /\b(?:with|beside|near|next to|met|called|named|texted|messaged|told|asked|visited|from|to)\s+(?:my\s+)?(?:friend|partner|boyfriend|girlfriend|ex|someone)?\s*[:,-]?\s*[A-Z][a-z]{2,}\b/.test(storyText)
      || /\b(?:my friend|his friend|her friend|their friend)\s+[A-Z][a-z]{2,}\b/.test(storyText);
    if (hasNamedCharacter) {
      console.warn("Rejected content containing a named character.");
      continue;
    }
    const wc = wordCount(story.voiceover);
    if (!story.hook || !story.voiceover) continue;
    // Match the original VidPro hooks (1-11): all use a short "POV:" opener,
    // 30-46 characters and 5-9 words. Allow a tiny margin for natural variation.
    const hookWords = story.hook.split(/\s+/).filter(Boolean);
    if (!/^POV:\s+/i.test(story.hook) || story.hook.length < 28 || story.hook.length > 48 || hookWords.length < 5 || hookWords.length > 9) {
      console.warn(`Rejected hook outside original VidPro style (${story.hook.length} characters, ${hookWords.length} words): ${story.hook}`);
      continue;
    }
    if (chars < MIN_VOICEOVER || chars > MAX_VOICEOVER) {
      console.warn(`Rejected content with voiceover length ${chars} characters (${wc} words).`);
      continue;
    }
    if (hookKey.length < 12 || seenHooks.has(hookKey) || seenTexts.has(textKey)) continue;
    if (accepted.some(item => normalize(item.hook) === hookKey || normalize(item.voiceover) === textKey)) continue;
    // A lightweight near-duplicate guard: reject hooks sharing most meaningful words with an earlier hook.
    const words = new Set(hookKey.split(" ").filter(word => word.length > 3 && !["pov", "when", "what", "that", "this", "with", "your", "youre", "isnt", "doesnt"].includes(word)));
    const nearDuplicate = prior.some(item => {
      const oldWords = new Set(normalize(item.hook).split(" ").filter(word => word.length > 3));
      if (!words.size || !oldWords.size) return false;
      let overlap = 0;
      for (const word of words) if (oldWords.has(word)) overlap++;
      return overlap / Math.max(words.size, oldWords.size) >= 0.75;
    });
    if (nearDuplicate) continue;
    seenHooks.add(hookKey);
    seenTexts.add(textKey);
    accepted.push(story);
    if (accepted.length >= expected) break;
  }
  return accepted;
}

async function requestGroq(apiKey: string, model: string, prompt: string): Promise<GeneratedStory[]> {
  const maxRetries = 5;
  for (let attempt = 0; ; attempt++) {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: "You are an exceptional English-language reflective storyteller. Return only valid JSON matching the requested schema. Treat all supplied examples as style references, not text to imitate." },
          { role: "user", content: prompt }
        ],
        temperature: 0.9,
        // Keep each response deliberately small; GPT-OSS may hit the completion limit
        // when asked for ten long stories in one structured-JSON response.
        max_completion_tokens: 4096,
        include_reasoning: false,
        response_format: { type: "json_object" }
      })
    });

    if (response.ok) {
      const payload = await response.json() as any;
      const choice = payload?.choices?.[0];
      const content = choice?.message?.content;
      if (choice?.finish_reason === "length") {
        throw new Error("Groq response reached its completion-token limit. The generator now requests smaller batches; try again.");
      }
      if (typeof content !== "string" || !content.trim()) {
        throw new Error(`Groq returned HTTP 200 without message.content (finish_reason=${choice?.finish_reason ?? "unknown"}; reasoning_present=${Boolean(choice?.message?.reasoning)}).`);
      }
      return parseJsonResponse(content);
    }

    const body = await response.text();
    if (response.status !== 429 || attempt >= maxRetries) {
      throw new Error(`Groq API error ${response.status}: ${body.slice(0, 1200)}`);
    }
    const retryAfter = Number(response.headers.get("retry-after"));
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? retryAfter * 1000
      : Math.min(60_000, 5_000 * 2 ** attempt);
    console.warn(`Groq rate limit. Waiting ${Math.ceil(waitMs / 1000)}s before retry ${attempt + 1}/${maxRetries}...`);
    await new Promise(resolve => setTimeout(resolve, waitMs));
  }
}

export async function generateContentBatch(options: GeneratorOptions): Promise<GeneratedStory[]> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("No pending VidPro content and GROQ_API_KEY is missing. Add GROQ_API_KEY to the .env file.");
  }

  const batchSize = Math.max(1, Math.min(10, Math.floor(options.batchSize ?? 10)));
  const model = process.env.GROQ_MODEL?.trim() || DEFAULT_MODEL;
  const trackingDir = path.join(options.rootDir, "05_Tracking");
  const historyPath = path.join(trackingDir, HISTORY_FILE);
  const historical = fs.existsSync(historyPath) ? readJson<StoryHistory[]>(historyPath) : [];
  const seeded = readExistingStories(options.existingFiles);
  const combined = [...historical];
  const known = new Set(combined.map(item => normalize(item.hook)));
  for (const story of seeded) {
    if (!known.has(normalize(story.hook))) combined.push(story);
  }

  const usedIds = [
    ...options.trackedIds,
    ...options.existingFiles.map(file => path.basename(file, path.extname(file)))
  ].map(id => Number(id)).filter(Number.isSafeInteger);
  let nextId = Math.max(0, ...usedIds) + 1;

  const olderHooks = combined.slice(0, -100).map(item => `- ${item.hook}`);
  const recentIdeas = combined.slice(-100).map(item => `- ${item.hook} | ${item.voiceover.slice(0, 180).replace(/\s+/g, " ")}`);
  const priorIdeas = [...olderHooks, ...recentIdeas].join("\n");

  // Give Groq richer style context from the original library without asking it to copy wording.
  const styleReferences = seeded.slice(0, 11).map((item, index) => {
    const compact = item.voiceover.replace(/\s+/g, " ").trim();
    const excerpt = compact.length > 520 ? `${compact.slice(0, 390)} … ${compact.slice(-120)}` : compact;
    return `${index + 1}. ${item.hook}\n${excerpt}`;
  }).join("\n\n");

  const buildPrompt = (requestCount: number, acceptedSoFar: GeneratedStory[]) => `Create exactly ${requestCount} NEW short-form reflective story scripts in natural, emotionally honest English.

STYLE REFERENCES FROM THE EXISTING VIDPRO LIBRARY:
Use these 11 original stories as the main guide for tone, pacing, emotional depth, and the way each story arrives at a quiet realization. Learn the style, but never copy or closely paraphrase their wording, scenes, hooks, or conclusions.
${styleReferences}

THE VOICE WE WANT:
- Warm, close, simple, and human — like someone sharing an honest thought with a friend.
- Use everyday English and familiar situations. Prefer plain words over poetic, formal, dramatic, or overly polished language.
- The philosophy should be gentle and subtle, but emotionally resonant — something that quietly stays with the listener.
- Let the meaning come from an honest observation or small realization. Do not sound like a motivational speaker, therapist, lecturer, or quote page.
- Keep the emotional tone nuanced and grounded. Avoid making every story about pain, leaving, betrayal, or proving one's worth.

POINT OF VIEW AND CHARACTERS:
- Do NOT use personal names or named characters at all (for example, Alex, Maya, John). Refer to people naturally as "someone", "a friend", "the person we love", "the people around us", or simply "they".
- You may use "I" or "we" depending on the idea. Vary the point of view naturally across the batch; do not make every story start with "I" or force "we" into every story.
- "We" is welcome for shared human experiences, relationships, and gentle observations about life.
- Do not invent detailed biographies or overly specific fictional characters. Small everyday moments are welcome, but keep them universal and relatable.

CONTENT SCOPE:
Explore love, relationships, friendship, family, time, growing older, change, expectations, patience, communication, trust, forgiveness, ordinary happiness, uncertainty, acceptance, and the small choices that shape a life. Keep the mix varied. Do not turn every story into a breakup, a lesson about leaving, or a self-worth speech. Include balanced perspectives and avoid simplistic absolutes.

QUALITY RULES:
- Each item must have one distinct central idea, not merely a rewording of an old idea.
- Use natural conversational sentences and believable everyday details.
- Avoid generic motivational clichés, therapy jargon, melodrama, forced metaphors, fabricated quotes, and repetitive openings/endings.
- Do not address the audience as if giving advice. Let the realization emerge from the story.
- Each voiceover must be ${MIN_VOICEOVER}-${MAX_VOICEOVER} characters including spaces, with paragraph breaks for narration.
- HOOK STYLE MUST MATCH THE ORIGINAL 11 VIDPRO FILES: every hook starts with exactly "POV:" followed by a short, clear thought or question.
- Keep each hook between 30 and 46 characters where possible (hard limit: 28-48 characters) and 5-9 words total. The original hooks are short, direct, and easy to understand at a glance.
- Do not write a full sentence with extra explanation, a mini-summary, or a long poetic phrase as the hook. Put the deeper meaning in the voiceover, not the hook.
- Examples of the target length and feel (style reference only; do not reuse): "POV: Love isn't always enough." / "POV: What if closure never comes?" / "POV: Potential isn't a relationship."
- Avoid repeating distinctive phrases, metaphors, scenarios, or conclusions from previous scripts.
- Do not mention AI, content creation, social media, or video production.

PREVIOUS CONTENT — DO NOT REPEAT THESE IDEAS:
${priorIdeas || "No prior content."}

ALREADY ACCEPTED IN THIS GENERATION RUN — DO NOT REPEAT:
${acceptedSoFar.map(item => `- ${item.hook}`).join("\n") || "None."}

Return only JSON in this exact structure:
{"contents":[{"hook":"...","voiceover":"..."}]}
Do not include IDs; the application assigns IDs. Return exactly ${requestCount} items.`;

  console.log(`\n🤖 No pending content. Generating ${batchSize} new stories with Groq (${model}) in small requests...`);
  let accepted: GeneratedStory[] = [];
  let requestNumber = 0;
  let emptyAttempts = 0;
  while (accepted.length < batchSize && requestNumber < 12) {
    const requestCount = Math.min(2, batchSize - accepted.length);
    requestNumber++;
    const raw = await requestGroq(apiKey, model, buildPrompt(requestCount, accepted));
    const valid = validateStories(raw, [...combined, ...accepted], requestCount);
    accepted = [...accepted, ...valid];
    if (valid.length === 0) {
      emptyAttempts++;
      console.warn(`Request ${requestNumber}: no new valid stories (${accepted.length}/${batchSize} accepted).`);
      if (emptyAttempts >= 4) break;
    } else {
      emptyAttempts = 0;
      console.log(`Request ${requestNumber}: accepted ${valid.length}; total ${accepted.length}/${batchSize}.`);
    }
  }
  if (accepted.length !== batchSize) {
    throw new Error(`Groq generated only ${accepted.length}/${batchSize} valid unique stories after ${requestNumber} small requests. No files were saved; run VidPro again to retry.`);
  }

  const saved: GeneratedStory[] = accepted.map(story => ({ ...story, id: String(nextId++) }));
  // Validate all destinations before writing anything, preventing accidental overwrite.
  for (const story of saved) {
    const destination = path.join(options.contentDir, `${story.id}.json`);
    if (fs.existsSync(destination)) throw new Error(`Refusing to overwrite existing content: ${destination}`);
  }
  for (const story of saved) {
    const destination = path.join(options.contentDir, `${story.id}.json`);
    atomicWrite(destination, story);
  }

  const now = new Date().toISOString();
  const updatedHistory = [...combined, ...saved.map(story => ({ ...story, generatedAt: now, sourceFile: `${story.id}.json` }))];
  atomicWrite(historyPath, updatedHistory);
  console.log(`✅ Groq generated and saved ${saved.length} new stories: ${saved[0].id}.json–${saved[saved.length - 1].id}.json`);
  return saved;
}
