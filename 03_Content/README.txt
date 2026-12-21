Add one UTF-8 .txt file per voice-over script.

Use a numeric prefix to control order:
001_first-story.txt
002_second-story.txt
003_third-story.txt

VidPro always selects the lowest-numbered Pending content first. A content file is marked Used only after its video renders successfully. Used content remains tracked in 05_Tracking/tracking.json even if the source file or local MP4 is later removed.

Separate narration paragraphs with one blank line. Each paragraph is narrated as a scene and receives subtitles.


AUTOMATIC CONTENT GENERATION

When every tracked story is Used, VidPro automatically asks Groq to create 10 new
English stories in the same reflective storytelling style as the existing examples.
New files are saved as the next numbered JSON files and enter tracking as Pending.
The generator uses GROQ_API_KEY from the project .env file. Optional GROQ_MODEL
can override the default model (openai/gpt-oss-120b).

Generation history is stored in 05_Tracking/content_generation_history.json. Do not
edit or delete it unless you intentionally want to reset the generator's memory of
previous story ideas. If the API key is missing or generation fails validation,
VidPro stops before rendering and does not mark any content as Used.
