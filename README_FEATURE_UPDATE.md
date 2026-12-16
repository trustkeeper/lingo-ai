# LINGO AI — Language, Document Review and Editor Update

## Included
- Target languages in the requested order: English, Polish, Russian, French, Italian.
- PDF document Q&A through a separate `/api/document-qa` Worker endpoint. Supports PDF uploads up to 8 MB and asks Gemini to answer only from the document, explicitly identifying missing or unclear terms.
- Translation result editing with save/cancel.
- Local translation history (last 20 items), opened on demand; individual deletion and clear-all.
- On-demand AI-assisted comparison of amounts, dates, weights, addresses, names, reference numbers, contacts, payment periods and document requirements. This is a warning aid, not a legal or accounting guarantee.
- Automatic retry for transient 429/502/503/504 responses, limited to two retries with short delays.
- Existing OCR image flow, four styles, timing diagnostics, Supabase/authentication and Assistant files retained.

## Privacy and limits
- PDF content is sent to Gemini for the current analysis request and is not stored by this Worker implementation.
- Translation history is stored locally in the user's browser only, capped at 20 entries. Clearing browser site data also clears it.
- PDF support depends on Gemini accepting the configured model's PDF input. A real production PDF test is still required.
- The key-data check compares visible tokens and can miss formatting variations or semantic address differences. Always review critical data manually.

## Deploy
Upload/replace the changed files in the existing GitHub repository:
- `worker.js` (repository root)
- `public/index.html`
- `public/app.js`
- `public/styles.css`

Keep Cloudflare Production variables/secrets unchanged. Do not upload API keys. Wait for Cloudflare deployment status `Ready`, then test all five languages, image OCR, PDF questions, history, editor, key-data check, and retry behavior.


## Notes & Templates enhancement
- Added persistent pin/unpin controls for entries.
- Added debounced autosave (900 ms) with visible Saving / Saved / retry status.
- Existing manual Save remains available.
- Existing Supabase notes table and per-user RLS are reused.

### Required database step for existing installations
Before deploying, run `supabase/migration_notes_pinned.sql` once in the Supabase SQL Editor. This adds only the `pinned` column and its supporting index. It does not change or recreate RLS policies or existing entries.


## UI and PDF comparison update

- Keeps the left navigation visible while switching between Translator and Workspace.
- Workspace submenu labels: SpamEX, Assistant, Rate Analysis.
- Restores consistent language flag artwork using local SVG assets (not OS emoji fonts).
- Adds the LINGO AI favicon.
- Adds PDF drag-and-drop, a second PDF slot, and a Gemini-powered document comparison endpoint.
- Each PDF remains limited to 8 MB; files are sent only for the current request and are not stored by the Worker.
