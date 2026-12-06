# AI Stock Metadata Generator — Safe Adobe Stock CSV (Server Version)

A single Node + Express server that generates Adobe Stock metadata
(title, keywords, category) for images with Google Gemini, and exports
the exact CSV format Adobe Stock expects:

```
Filename,Title,Keywords,Category,Releases
```

## How it works

- **Free tier (server key):** visitors get **10 free generations each**,
  paid by *your* Gemini key. The key lives **only** in the server's
  `GEMINI_API_KEY` environment variable — it is never sent to the
  browser, never in the page code, and the 10-per-visitor limit is
  counted **on the server** (per-visitor cookie + `data/usage.json`),
  so it cannot be reset by clearing browser data. Only *successful*
  generations count.
- **Own-key mode:** a visitor can paste their own free Gemini key from
  Google AI Studio. It is saved **only in their browser** (localStorage),
  their browser calls Google directly, and their generations do **not**
  use your free quota.
- **Safety first:** every result (both paths) is filtered through a
  blocklist — no brands/trademarks, artist names, real people or
  celebrities by name, copyrighted characters, news events, or camera
  jargon. Titles are capped at 70 characters with no commas, keywords
  at 50 with the first 5 as the main subject, category is 1–21, and
  the Releases column stays empty.
- **Single + batch:** upload one file or many, generate per card or
  all at once, download one file's CSV or the full batch CSV, with a
  live CSV preview and a Safety Audit on every card.

## Run it locally

Requirements: Node.js 18 or newer.

```bash
npm install
cp .env.example .env   # then put your key in .env (see below)
npm start
```

Open http://localhost:3000

Without a key the site still loads and own-key mode works; the free
`/api/generate` simply replies that the server key is not configured.

## Get a free Gemini API key (1 minute)

1. Go to **Google AI Studio**: https://aistudio.google.com/app/apikey
2. Sign in with a Google account.
3. Click **Create API key** and copy it.
4. Keep it secret. Never paste it into chat, code, GitHub, or this README.
   If a key is ever exposed, delete it in AI Studio and create a new one.

## Deploy on Render (free)

**Option A — Blueprint (fastest):**

1. Push this folder to a GitHub repo.
2. Render Dashboard → **New → Blueprint** → connect the repo.
   Render reads `render.yaml` automatically.
3. When asked, set the environment variable:
   - `GEMINI_API_KEY` = your key from AI Studio
   (`GEMINI_MODEL` and `FREE_LIMIT` are prefilled by the blueprint.)
4. Click **Apply / Create**. When the deploy finishes, Render gives you
   a public URL like `https://ai-stock-metadata-generator.onrender.com` —
   share that link with anyone.

**Option B — Manual Web Service:**

1. Render Dashboard → **New → Web Service** → connect the repo.
2. Build command: `npm install` — Start command: `npm start`.
3. Environment tab → add `GEMINI_API_KEY` (your key),
   `GEMINI_MODEL=gemini-2.5-flash-lite`, `FREE_LIMIT=10`.
4. Deploy and share the URL.

> **Note about the free Render plan:** the disk is ephemeral, so
> `data/usage.json` (the free-usage counts) resets when the service
> restarts or redeploys. That only means visitors may occasionally get
> a fresh 10 free generations — your key is never exposed either way.
> For a permanent counter, point `DATA_FILE` at a persistent disk or
> swap `lib/usage.js` for a database.

## Configuration (.env / environment variables)

| Variable         | Default           | What it does                                  |
|------------------|-------------------|-----------------------------------------------|
| `GEMINI_API_KEY` | *(empty)*         | Your server-side Gemini key. Keep it secret.  |
| `GEMINI_MODEL`   | `gemini-2.5-flash-lite`| Model used for free server generations.       |
| `PORT`           | `3000`            | Port to listen on (Render sets this for you). |
| `FREE_LIMIT`     | `10`              | Free generations per visitor.                 |
| `DATA_FILE`      | `./data/usage.json` | Where usage counts are stored.              |

## Project structure

```
server.js            Express server: static frontend + /api routes
lib/gemini.js        Server-side Gemini call + strict safety prompt
lib/safety.js        Blocklist filter, title/keyword/category cleaning
lib/usage.js         Server-side per-visitor usage counter (JSON file)
lib/loadEnv.js       Tiny .env loader for local runs
public/index.html    The single-page frontend
public/style.css     Deep navy + deep-teal design
public/app.js        Upload, generate (free + own-key), audit, CSV, tour
render.yaml          One-click Render blueprint
.env.example         Copy to .env locally — never commit a real key
```

## API

- `GET /api/usage` → `{ "used": 0, "limit": 10, "remaining": 10 }`
  for the current visitor (sets the visitor cookie if needed).
- `POST /api/generate` with JSON
  `{ "imageBase64": "...", "mimeType": "image/jpeg", "filename": "x.jpg", "keywordCount": 35 }`
  → `{ title, keywords, category, releases: "", source: "free-server", usage }`
  - `503` if the server key is not configured
  - `429` when the visitor's free limit is used up
  - `502` if the AI call fails (failed calls never consume quota)
