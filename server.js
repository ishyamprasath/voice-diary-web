import express from "express";
import helmet from "helmet";
import compression from "compression";
import rateLimit from "express-rate-limit";
import multer from "multer";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS } from "./tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const GROQ_BASE = "https://api.groq.com/openai/v1";
// Same choices as the Android app (SettingsStore.GROQ_MODEL_CHOICES).
const MODEL_CHOICES = [
  ["openai/gpt-oss-120b", "GPT-OSS 120B — best on Groq (default)"],
  ["qwen/qwen3.8-27b", "Qwen 3.8 27B — good multilingual"],
  ["openai/gpt-oss-20b", "GPT-OSS 20B — fastest"],
];
const ALLOWED_MODELS = new Set(MODEL_CHOICES.map((m) => m[0]));
const DEFAULT_MODEL = "openai/gpt-oss-120b";
const FALLBACK_CHAIN = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"];
const WHISPER_MODEL = "whisper-large-v3";

const serverKey = () => (process.env.GROQ_API_KEY || "").trim();
// Optional per-browser override (Settings › "Groq key override"), sent as a header and never stored or logged.
const userKey = (req) => { const k = String(req.headers["x-groq-key"] || "").trim(); return /^gsk_[A-Za-z0-9]{20,}$/.test(k) ? k : ""; };
const keyFor = (req) => userKey(req) || serverKey();
const groqKey = serverKey;

const app = express();
app.set("trust proxy", 1); // Render sits behind one proxy hop
app.disable("x-powered-by");
app.use(compression());
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
        imgSrc: ["'self'", "data:", "blob:"],
        mediaSrc: ["'self'", "blob:", "data:"],
        connectSrc: ["'self'", "https://fonts.googleapis.com", "https://fonts.gstatic.com"],
        frameSrc: ["'self'", "blob:"],
        objectSrc: ["'self'", "blob:"],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);

// ---- rate limits (public demo link) ----
// Render fronts the app with Cloudflare + its own load balancer, so req.ip can be a proxy hop. Prefer the
// edge-provided client IP headers (overwritten by Cloudflare, so not client-spoofable), then the left-most XFF.
const clientIp = (req) =>
  String(req.headers["cf-connecting-ip"] || req.headers["true-client-ip"] || (req.headers["x-forwarded-for"] || "").split(",")[0] || req.ip || "unknown").trim();
const rl = (opts) => rateLimit({ keyGenerator: clientIp, validate: false, legacyHeaders: false, ...opts });
const msg429 = { error: "Too many requests — please wait a minute and try again." };
const chatMinute = rl({ windowMs: 60_000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false, message: msg429 });
const chatDay = rl({ windowMs: 24 * 3600_000, limit: 300, standardHeaders: false, legacyHeaders: false,
  message: { error: "Daily AI limit reached for this demo. Try again tomorrow." } });
const sttMinute = rl({ windowMs: 60_000, limit: 12, standardHeaders: "draft-7", legacyHeaders: false, message: msg429 });
const sttDay = rl({ windowMs: 24 * 3600_000, limit: 150, standardHeaders: false, legacyHeaders: false,
  message: { error: "Daily transcription limit reached for this demo." } });
const geoMinute = rl({ windowMs: 60_000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false, message: msg429 });

// Same wording as the Android GroqClient errors.
const safeError = (status) =>
  "Groq: " + (status === 401 || status === 403 ? `API key rejected (${status}).`
  : status === 429 ? "free-tier rate limit hit, try again in a minute."
  : status === 404 ? `model not found (${status}).`
  : `error ${status}.`);

app.get("/healthz", (_req, res) => res.json({ ok: true, ai: Boolean(groqKey()) }));
app.get("/api/status", (_req, res) => res.json({ ai: Boolean(serverKey()), models: MODEL_CHOICES, defaultModel: DEFAULT_MODEL }));

// ---- /api/chat: forwards a conversation + the fixed diary tool schemas to Groq ----
app.post("/api/chat", chatMinute, chatDay, express.json({ limit: "200kb" }), async (req, res) => {
  if (!keyFor(req)) return res.status(503).json({ error: "No Groq key — add one in Settings." });
  const { messages, model, purpose } = req.body || {};
  const own = Boolean(userKey(req));
  const noTools = purpose === "tidy";
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 40)
    return res.status(400).json({ error: "messages must be a non-empty array (max 40)." });
  const okRoles = new Set(["system", "user", "assistant", "tool"]);
  const clean = [];
  for (const m of messages) {
    if (!m || !okRoles.has(m.role)) return res.status(400).json({ error: "bad message role" });
    const c = { role: m.role, content: typeof m.content === "string" ? m.content.slice(0, 12000) : "" };
    if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length) c.tool_calls = m.tool_calls.slice(0, 8);
    if (m.role === "tool") { c.tool_call_id = String(m.tool_call_id || ""); if (m.name) c.name = String(m.name); }
    clean.push(c);
  }
  const custom = own && typeof model === "string" && /^[\w.\-/:]{3,80}$/.test(model);
  const first = ALLOWED_MODELS.has(model) || custom ? model : DEFAULT_MODEL;
  // Groq free tier has small per-model token-per-minute buckets; on 429 fall through to the next model.
  const chain = [first, ...FALLBACK_CHAIN.filter((m) => m !== first)];
  let lastStatus = 502;
  for (const mdl of chain) {
    const body = noTools ? { model: mdl, messages: clean, temperature: 0.2, max_tokens: 800 }
      : { model: mdl, messages: clean, tools: TOOLS, tool_choice: "auto", temperature: 0.2, max_tokens: 1024 };
    if (mdl.includes("gpt-oss")) body.reasoning_effort = "low";
    try {
      const r = await fetch(`${GROQ_BASE}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${keyFor(req)}`, "Content-Type": "application/json", "User-Agent": "VoiceDiary-Web/1.3" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45_000),
      });
      if (!r.ok) {
        lastStatus = r.status;
        console.warn(`[chat] groq status ${r.status} model=${mdl}`);
        if (r.status === 429 || r.status >= 500 || r.status === 404) continue;
        return res.status(502).json({ error: safeError(r.status) });
      }
      const data = await r.json();
      const message = data?.choices?.[0]?.message || { role: "assistant", content: "" };
      return res.json({ message: { role: "assistant", content: message.content ?? "", tool_calls: message.tool_calls || undefined }, model: mdl });
    } catch (e) {
      console.warn(`[chat] upstream failure: ${e.name} model=${mdl}`);
      lastStatus = 502;
    }
  }
  res.status(lastStatus === 429 ? 429 : 502).json({ error: lastStatus === 429 ? safeError(429) : "Could not reach the AI service." });
});

// ---- /api/transcribe: Groq Whisper speech-to-text (fallback when the browser has no Web Speech) ----
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
app.post("/api/transcribe", sttMinute, sttDay, upload.single("file"), async (req, res) => {
  if (!keyFor(req)) return res.status(503).json({ error: "No Groq key — add one in Settings." });
  if (!req.file) return res.status(400).json({ error: "No audio file." });
  const lang = ["ta", "en"].includes(req.body?.language) ? req.body.language : null;
  const fd = new FormData();
  fd.append("model", WHISPER_MODEL);
  fd.append("response_format", "json");
  fd.append("temperature", "0");
  if (lang) fd.append("language", lang);
  const mime = req.file.mimetype || "audio/webm";
  const ext = mime.includes("mp4") || mime.includes("m4a") ? "m4a" : mime.includes("ogg") ? "ogg" : mime.includes("wav") ? "wav" : mime.includes("mpeg") ? "mp3" : "webm";
  fd.append("file", new Blob([req.file.buffer], { type: mime }), `audio.${ext}`);
  try {
    const r = await fetch(`${GROQ_BASE}/audio/transcriptions`, {
      method: "POST", headers: { Authorization: `Bearer ${keyFor(req)}`, "User-Agent": "VoiceDiary-Web/1.3" },
      body: fd, signal: AbortSignal.timeout(60_000),
    });
    if (!r.ok) {
      console.warn(`[stt] groq status ${r.status}`);
      return res.status(r.status === 429 ? 429 : 502).json({ error: safeError(r.status) });
    }
    const data = await r.json();
    res.json({ text: String(data.text || "").trim() });
  } catch (e) {
    console.warn(`[stt] upstream failure: ${e.name}`);
    res.status(502).json({ error: "Could not reach the speech service." });
  }
});

// ---- /api/geocode: reverse geocoding via OpenStreetMap Nominatim (server-side so we send a proper User-Agent + cache) ----
const geoCache = new Map();
app.get("/api/geocode", geoMinute, async (req, res) => {
  const lat = Number(req.query.lat), lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
    return res.status(400).json({ error: "bad coordinates" });
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  if (geoCache.has(key)) return res.json(geoCache.get(key));
  try {
    const u = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=en,ta&lat=${lat}&lon=${lng}`;
    const r = await fetch(u, { headers: { "User-Agent": "VoiceDiary-Web/1.0 (personal diary MVP; github.com/ishyamprasath/voice-diary-web)" }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return res.status(502).json({ error: `geocoder ${r.status}` });
    const d = await r.json();
    const out = { address: d.display_name || null, name: d.name || null };
    if (geoCache.size > 2000) geoCache.clear();
    geoCache.set(key, out);
    res.json(out);
  } catch {
    res.status(502).json({ error: "geocoder unreachable" });
  }
});

app.use("/api", (_req, res) => res.status(404).json({ error: "not found" }));

// ---- static app ----
app.use(express.static(path.join(__dirname, "public"), {
  setHeaders: (res, p) => {
    if (p.endsWith("sw.js") || p.endsWith(".html") || p.endsWith(".webmanifest")) res.setHeader("Cache-Control", "no-cache");
  },
}));
app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.listen(PORT, () => console.log(`Voice Diary web listening on :${PORT} (AI ${groqKey() ? "enabled" : "disabled"})`));
