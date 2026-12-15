# LINGO AI — Single Target Language + Performance Diagnostics

This update changes the translator from generating English, Polish and Russian on every request to generating exactly one selected target language per request.

## Included changes
- Added target-language selector: English, Polish, Russian.
- Source-language detection remains automatic.
- Gemini returns one translation instead of three, reducing prompt and output size.
- Preserves the four communication styles.
- Keeps image upload, drag-and-drop, clipboard paste and OCR.
- Keeps paragraph, list and line-break preservation instructions.
- Keeps the Improve Translation action for the currently selected target language.
- Adds request timing in the result status: total time and Gemini API time.
- Keeps existing Supabase/authentication, notes, templates and other project files unchanged.

## Deployment
Upload the full contents of this ZIP to the existing `trustkeeper/lingo-ai` GitHub repository on `main`, replacing files when prompted. Do not upload the ZIP file itself.

Cloudflare Worker environment variables are not included in this archive and must remain configured in the existing Production environment:
- `GEMINI_API_KEY` (Secret)
- `GEMINI_MODEL` (Variable)
- `SUPABASE_URL` (Variable)
- `SUPABASE_ANON_KEY` (Variable)

Do not put API keys in GitHub or this archive.

After Cloudflare reports Ready, test text translation into all three target languages, then test image OCR and Improve Translation. The timing shown is an observed request duration, not a guaranteed performance target.
