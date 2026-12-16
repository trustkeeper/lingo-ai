# LINGO AI — Cloudflare Worker build

This version replaces the Netlify Functions endpoints with a Cloudflare Worker and serves the frontend as Worker static assets.

## Project structure

- `worker.js` — translation, authentication configuration, translation verification, PDF Q&A and PDF comparison API routes.
- `public/` — English-language user interface, translator and private workspace frontend.
- `wrangler.jsonc` — Worker and static asset configuration.
- `supabase/` — existing database schema and migration notes. No database migration is required for this deployment if the `notes.kind` migration has already been applied.

## Cloudflare deployment

The GitHub repository should contain the contents of this folder at its root. In the Cloudflare Worker build settings use:

- Build command: leave empty / None.
- Deploy command: `npx wrangler deploy`.
- Root directory: `/`.

Add the following Worker variables/secrets in **Workers & Pages → lingo-ai → Settings → Variables and Secrets**:

- `GEMINI_API_KEY` — secret; create as a secret, never expose it in frontend code.
- `GEMINI_MODEL` — plain text variable; recommended default is `gemini-3.5-flash-lite`.
- `SUPABASE_URL` — plain text variable, e.g. `https://YOUR_PROJECT.supabase.co`.
- `SUPABASE_ANON_KEY` — public Supabase anon/publishable key. It is returned only by the same-origin config endpoint; Supabase RLS must remain enabled.

Do not add a Supabase `service_role` key. It must never be exposed to the browser.

After adding variables/secrets, deploy again. The API endpoints are same-origin:

- `GET /api/auth-config`
- `POST /api/translate`
- `POST /api/verify-translation`
- `POST /api/document-qa`
- `POST /api/document-compare`

## Local development

1. Install Node.js LTS.
2. Run `npm install --save-dev wrangler` (optional if using `npx wrangler`).
3. Copy `.dev.vars.example` to `.dev.vars` and fill it with local development values.
4. Run `npx wrangler dev`.

Never commit `.dev.vars` or real API credentials.

## Translator behaviour

- Automatically detects the source language.
- Always generates English, Polish and Russian.
- Edits the source in its own language when the source is already English, Polish or Russian.
- Preserves paragraphs, blank lines, lists and meaningful line breaks.
- Supports image text extraction and translation for JPG, PNG, WEBP and GIF images up to 4 MB.
- Offers Business / Professional, Assertive / Direct, Friendly / Natural and Formal / Legal styles.
- Supports PDF question answering and comparison of two PDFs (up to 8 MB each); PDFs are sent for the current request and are not stored by the Worker.

Image OCR and translation use the configured Gemini API model. Gemini API quota, model access and possible charges depend on the Google AI Studio project settings. Cloudflare's free plan does not make Gemini API usage free.

## Security notes

The in-memory request throttle is best-effort per Worker isolate, not a global persistent rate limiter. Configure Cloudflare Rate Limiting rules before opening the public translator to significant traffic. Keep Supabase Row Level Security enabled and retain user-scoped policies.

## SpamEX MVP setup

Before using SpamEX, open Supabase → SQL Editor and run `supabase/migration_spamex.sql` once. The migration creates `spamex_offers` with Row Level Security and a per-user unique index for duplicate detection. No new API key or paid service is required.

The first SpamEX version accepts offer text that the authorised user manually copies into the workspace. It supports account-scoped storage, duplicate detection, search, status filters (New / Reviewed / Blacklist), status changes and deletion. It does not scrape B2P, bypass platform controls, or send messages automatically.
