# Voice Diary — web MVP

A Tamil + English voice diary in the browser: a page for every date, with notes, photos, voice messages,
videos, documents and locations, plus an AI voice assistant (Groq tool calling) that can save to
"today", "yesterday", "last Friday", "நேற்று"… Web companion to the Voice Diary Android app.

## Features
- **Home**: month calendar (dots on days with entries) and a list of every page with entries.
- **Diary page per date**: prev / today / next, date picker, text notes with a mic (EN / தமிழ்), and attachments:
  camera photo, gallery, voice message (MediaRecorder, auto-transcribed by Groq Whisper), video, documents
  (PDF / Word / Excel / anything), and current location (GPS + OpenStreetMap address + Google Maps link).
- **Voice assistant**: speak or type; Groq `openai/gpt-oss-120b` with tools `add_note`, `get_notes`, `search_notes`,
  `save_location`, `edit_note`, `delete_note`, `navigate_to_date`, `open_camera`, `start_voice_recording`,
  `record_video`, `attach_document`, `list_recent`. Replies are spoken (speechSynthesis, ta-IN / en-IN).
  Falls back to offline rules if the AI is unreachable, so notes are never lost.
- **Search** across text, transcripts, file names and addresses, plus date phrases ("last Monday", "நேற்று").
- **PIN lock** (name + 4-digit PIN entered twice), optional fingerprint / device unlock via WebAuthn, auto-lock.
- Flat premium journal UI: parchment pages, solid gold actions, dark espresso chrome with ivory icons (Playfair Display + Inter + Noto Tamil). No gradients. Installable PWA.

## Architecture
- Diary data stays **in the browser** (IndexedDB, attachments as blobs). No accounts, no shared database.
- `server.js` (Express) serves `public/` and proxies:
  - `POST /api/chat` → Groq chat completions (fixed diary tool schemas, model allow-list, 429 fallback chain)
  - `POST /api/transcribe` → Groq Whisper (`whisper-large-v3`)
  - `GET /api/geocode` → OpenStreetMap Nominatim reverse geocoding (cached)
- Rate limits per IP on every proxy route. The Groq key is read from `GROQ_API_KEY` and never sent to the client.

## Run locally
```bash
npm install
GROQ_API_KEY=... npm start   # http://localhost:3000
```

## Deploy (Render)
`render.yaml` defines a free Node web service; set `GROQ_API_KEY` as a secret env var.
