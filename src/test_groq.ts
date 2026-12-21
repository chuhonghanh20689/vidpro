import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');

function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) throw new Error('Không tìm thấy file .env trong thư mục VidPro.');
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index < 1) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!process.env[key]) process.env[key] = value;
  }
}

async function main() {
  loadDotEnv();
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new Error('Thiếu GROQ_API_KEY. Hãy thêm key vào file .env.');
  const model = process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b';

  console.log(`Testing Groq connection with model: ${model}`);
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: 'Reply with exactly: VIDPRO_GROQ_OK' },
        { role: 'user', content: 'Confirm the API connection.' }
      ],
      temperature: 0,
      max_completion_tokens: 256,
      include_reasoning: false
    })
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Groq API returned HTTP ${response.status}: ${body.slice(0, 1000)}`);
  }

  const result = await response.json() as any;
  const choice = result?.choices?.[0];
  const message = choice?.message?.content;
  if (typeof message !== 'string' || !message.trim()) {
    const reasoning = choice?.message?.reasoning;
    const finishReason = choice?.finish_reason ?? 'unknown';
    throw new Error(`Groq trả HTTP 200 nhưng không có message.content. finish_reason=${finishReason}; reasoning_present=${Boolean(reasoning)}; response=${JSON.stringify(result).slice(0, 1800)}`);
  }
  console.log('✅ Groq API connection successful.');
  console.log(`Model: ${model}`);
  console.log(`Response: ${message.trim()}`);
  console.log('No content files or tracking records were changed.');
}

main().catch(error => {
  console.error('\n❌ Groq connection test failed:');
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
