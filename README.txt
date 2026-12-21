VIDPRO CONTENT STYLE UPDATE

Replace this file in your existing VidPro project:
  src/content_generator.ts

Keep your existing .env, API key, content files, tracking, and test script.
Then run:
  npm run test:content

This update:
- Uses the original 11 VidPro stories as richer style references.
- Requests warm, simple, close-to-life English with gentle, memorable reflections.
- Explicitly forbids personal names and named characters.
- Allows natural variation between I / we / neutral narration; it does not force every story to use I or we.
- Adds a basic validation guard for common named-character constructions.
- Keeps the existing 2-story Groq request batches, 700-1100 character validation, duplicate checks, and safe save behavior.
