// Diary assistant: Groq tool-calling loop (via /api/chat) + browser-side tool execution + offline fallback.
import * as db from "./db.js";
import { iso, today, addDays, fromIso, resolveIsoOrToday, resolveDate, containsTamil } from "./dates.js";

const TOOL_NAMES = new Set(["add_note", "get_notes", "search_notes", "save_location", "edit_note", "delete_note", "navigate_to_date",
  "open_camera", "start_voice_recording", "record_video", "attach_document", "attach_location", "list_recent"]);

export function systemPrompt(viewingDate) {
  const t = today();
  const long = t.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const week = [1, 2, 3, 4, 5, 6, 7].map((i) => { const d = addDays(t, -i); return `${d.toLocaleDateString("en-US", { weekday: "long" }).toLowerCase()} ${iso(d)}`; }).join("; ");
  return `You are "Diary", the voice assistant inside the user's personal diary app. The user is a traveller / field worker who speaks Tamil or English (often mixed, sometimes Tamil written in English letters).
Current date: ${iso(t)} (${long}). Yesterday was ${iso(addDays(t, -1))}, tomorrow is ${iso(addDays(t, 1))}.
The past 7 days: ${week}.
${viewingDate ? `The diary page currently open on screen is ${viewingDate}.` : ""}
Tamil date words: இன்று/இன்னைக்கு = today, நேற்று/நேத்து = yesterday, நாளை/நாளைக்கு = tomorrow, முந்தாநாள் = day before yesterday, போன/கடந்த = last, அடுத்த = next. Weekdays: திங்கள்=Mon, செவ்வாய்=Tue, புதன்=Wed, வியாழன்=Thu, வெள்ளி=Fri, சனி=Sat, ஞாயிறு=Sun.

Rules:
- ALWAYS use the tools to act on the diary. Never claim you saved something without calling add_note / save_location.
- Dates in tool calls must be ISO yyyy-MM-dd computed from the current date above. If the user gives no date, use today.
- When saving a note, store what the user wants remembered, cleaned up slightly (fix obvious speech-to-text errors, keep their words and language; Tamil stays in Tamil script). Do not add commentary to the note.
- "Save my location / where am I / இந்த இடத்தை சேமி" -> save_location.
- "Take a photo / photo note / போட்டோ எடு" -> open_camera.
- "Record a voice message / audio / குரல் பதிவு" -> start_voice_recording. "Record a video / வீடியோ" -> record_video. "Attach a file / PDF / document" -> attach_document.
- Questions about the past ("what did I do last Monday", "நேற்று என்ன எழுதினேன்") -> get_notes or search_notes, then answer from the results.
- To edit or delete, first find the entry id with get_notes/search_notes.
- Reply in the SAME language as the user's latest message: English message -> English reply; Tamil message -> Tamil script reply. Replies are spoken aloud: keep them to 1–2 short sentences, no markdown, no emojis, no ids.`;
}

const entryJson = (e) => {
  const o = { id: e.id, date: e.date, type: e.type, text: e.content || "" };
  if (e.type === "location") Object.assign(o, { address: e.address || "", lat: e.lat, lng: e.lng, map: mapsUrl(e) });
  if (e.type === "photo") o.photo = true;
  if (e.fileName) o.file_name = e.fileName;
  if (e.transcript) o.transcript = e.transcript;
  if (e.durationMs) o.duration_s = Math.round(e.durationMs / 1000);
  return o;
};
export const mapsUrl = (e) => `https://www.google.com/maps/search/?api=1&query=${e.lat},${e.lng}`;

const toolDate = (a) => (a.date && /^\d{4}-\d{2}-\d{2}$/.test(a.date) ? a.date : resolveIsoOrToday(a.date));

/** Executes one tool. ctx: { saveLocation(date,label,note) -> result obj } */
export async function dispatch(name, rawArgs, ctx) {
  let a = {};
  try { a = typeof rawArgs === "string" ? (rawArgs.trim() ? JSON.parse(rawArgs) : {}) : rawArgs || {}; }
  catch (e) { return { result: { ok: false, error: "Arguments were not valid JSON" } }; }
  try {
    switch (name) {
      case "add_note": {
        const text = String(a.text || "").trim();
        if (!text) return { result: { ok: false, error: "text is empty" } };
        const d = toolDate(a);
        const id = await db.addEntry({ date: d, type: "text", content: text, via: "assistant" });
        return { result: { ok: true, id, date: d, saved: text }, action: { type: "open", date: d } };
      }
      case "get_notes": {
        const d = toolDate(a); const list = await db.byDate(d);
        return { result: { ok: true, date: d, count: list.length, entries: list.map(entryJson) } };
      }
      case "search_notes": {
        const q = String(a.query || "").trim();
        if (!q) return { result: { ok: false, error: "query is empty" } };
        const list = (await db.search(q)).slice(0, 25);
        return { result: { ok: true, query: q, count: list.length, entries: list.map(entryJson) } };
      }
      case "save_location": case "attach_location": {
        const d = toolDate(a);
        const r = await ctx.saveLocation(d, a.label || null, a.note || null);
        return { result: r, action: r.ok ? { type: "open", date: d } : null };
      }
      case "edit_note": {
        const id = Number(a.id); const text = String(a.text || "").trim();
        if (!id || !text) return { result: { ok: false, error: "id and text are required" } };
        return { result: (await db.updateEntry(id, { content: text })) ? { ok: true, id, text } : { ok: false, error: `No entry with id ${id}` } };
      }
      case "delete_note": {
        const id = Number(a.id);
        return { result: (await db.deleteEntry(id)) ? { ok: true, deleted: id } : { ok: false, error: `No entry with id ${id}` } };
      }
      case "navigate_to_date": { const d = toolDate(a); return { result: { ok: true, opened: d }, action: { type: "open", date: d } }; }
      case "open_camera": { const d = toolDate(a); return { result: { ok: true, camera_opened_for: d }, action: { type: "camera", date: d, caption: a.caption || "" } }; }
      case "start_voice_recording": { const d = toolDate(a); return { result: { ok: true, recording_on: d }, action: { type: "page", date: d, action: "voice" } }; }
      case "record_video": { const d = toolDate(a); return { result: { ok: true, video_on: d }, action: { type: "page", date: d, action: "video" } }; }
      case "attach_document": { const d = toolDate(a); return { result: { ok: true, picker_opened_for: d }, action: { type: "page", date: d, action: "document" } }; }
      case "list_recent": {
        const limit = Math.min(50, Math.max(1, Number(a.limit) || 10));
        return { result: { ok: true, entries: (await db.recent(limit)).map(entryJson) } };
      }
      default: return { result: { ok: false, error: `Unknown tool ${name}` } };
    }
  } catch (e) { return { result: { ok: false, error: e.message || String(e) } }; }
}

// Some models put tool calls in content as JSON; recover them.
function parseInline(content) {
  if (!content || ![...TOOL_NAMES].some((n) => content.includes(n))) return [];
  const s = content.replace(/<\/?tool_call>|<\|python_tag\|>|```json|```/g, " ");
  const out = [];
  for (let i = 0; i < s.length;) {
    const start = s.indexOf("{", i); if (start < 0) break;
    let depth = 0, inStr = false, escp = false, end = -1;
    for (let j = start; j < s.length; j++) {
      const c = s[j];
      if (inStr) { if (escp) escp = false; else if (c === "\\") escp = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true; else if (c === "{") depth++; else if (c === "}" && --depth === 0) { end = j; break; }
    }
    if (end < 0) break;
    try {
      const o = JSON.parse(s.slice(start, end + 1)); const f = o.function || o;
      if (TOOL_NAMES.has(f.name)) { const ar = f.arguments ?? f.parameters ?? {}; out.push([f.name, typeof ar === "string" ? ar : JSON.stringify(ar)]); i = end + 1; continue; }
    } catch {}
    i = start + 1;
  }
  return out;
}
const clean = (s) => (s || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();

export class Assistant {
  constructor(ctx) { this.ctx = ctx; this.history = []; }
  reset() { this.history = []; }
  async ask(userText, viewingDate, model) {
    try { return await this.#online(userText, viewingDate, model); }
    catch (e) { return this.#offline(userText, e.message || "AI unavailable"); }
  }
  async #chat(messages, model) {
    const r = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages, model }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `AI error ${r.status}`);
    return j.message;
  }
  async #online(userText, viewingDate, model) {
    const messages = [{ role: "system", content: systemPrompt(viewingDate) }, ...this.history.slice(-12)];
    const userMsg = { role: "user", content: userText };
    messages.push(userMsg);
    const actions = [], log = [];
    let finalText = "";
    for (let round = 0; round < 6; round++) {
      const msg = await this.#chat(messages, model);
      const content = clean(msg.content);
      const calls = msg.tool_calls || [];
      if (calls.length) {
        messages.push({ role: "assistant", content, tool_calls: calls });
        for (const [i, c] of calls.entries()) {
          const out = await dispatch(c.function.name, c.function.arguments, this.ctx);
          log.push({ name: c.function.name, args: c.function.arguments, result: out.result });
          if (out.action) actions.push(out.action);
          messages.push({ role: "tool", tool_call_id: c.id || `call_${i}`, name: c.function.name, content: JSON.stringify(out.result) });
        }
        continue;
      }
      const inline = parseInline(content);
      if (inline.length) {
        messages.push({ role: "assistant", content });
        let results = "Tool results:\n";
        for (const [name, args] of inline) {
          const out = await dispatch(name, args, this.ctx);
          log.push({ name, args, result: out.result });
          if (out.action) actions.push(out.action);
          results += `${name}: ${JSON.stringify(out.result)}\n`;
        }
        messages.push({ role: "user", content: results + "Now reply to the user briefly in their language." });
        continue;
      }
      finalText = content; break;
    }
    if (!finalText) finalText = containsTamil(userText) ? "முடிந்தது." : "Done.";
    this.history.push(userMsg, { role: "assistant", content: finalText });
    return { text: finalText, action: pickAction(actions), log };
  }
  async #offline(text, reason) {
    const intent = classify(text);
    const out = await dispatch(intent.tool, intent.args, this.ctx);
    const r = out.result, ta = containsTamil(text);
    let reply;
    switch (intent.tool) {
      case "add_note": reply = r.ok ? (ta ? `${r.date} பக்கத்தில் சேமித்தேன்.` : `Saved to ${r.date}.`) : `Couldn't save: ${r.error}`; break;
      case "save_location": reply = r.ok ? (ta ? "இருப்பிடம் சேமிக்கப்பட்டது." : `Location saved: ${r.address || ""}`) : (ta ? "இருப்பிடம் கிடைக்கவில்லை." : `Couldn't get location: ${r.error}`); break;
      case "open_camera": reply = ta ? "கேமரா திறக்கிறது." : "Opening the camera."; break;
      case "start_voice_recording": reply = ta ? "குரல் பதிவு தொடங்குகிறது." : "Starting a voice recording."; break;
      case "record_video": reply = ta ? "வீடியோ பதிவு திறக்கிறது." : "Opening the video recorder."; break;
      case "navigate_to_date": reply = ta ? `${r.opened} பக்கம் திறக்கிறது.` : `Opening ${r.opened}.`; break;
      case "search_notes": reply = !r.entries?.length ? (ta ? "எதுவும் கிடைக்கவில்லை." : "Nothing found.")
        : (ta ? `${r.entries.length} பதிவுகள் கிடைத்தன. ` : `Found ${r.entries.length} entries. `) + r.entries.slice(0, 3).map((o) => `${o.date}: ${o.text.slice(0, 60)}`).join("; "); break;
      default: reply = "Done.";
    }
    return { text: `${reply} (offline mode: ${reason})`, action: out.action, log: [{ name: intent.tool, args: JSON.stringify(intent.args), result: r }], offline: true };
  }
}

function pickAction(actions) {
  const special = [...actions].reverse().find((a) => a.type === "camera" || a.type === "page");
  return special || actions[actions.length - 1] || null;
}

// ---- offline rule-based parser (port of OfflineCommandParser) ----
const W = {
  location: ["location", "where am i", "my place", "gps", "இடம்", "இடத்தை", "இருப்பிடம்", "லொகேஷன்", "லோகேஷன்"],
  audio: ["voice message", "voice note", "record audio", "audio note", "record voice", "குரல் பதிவு", "ஆடியோ"],
  video: ["video", "வீடியோ"],
  camera: ["photo", "picture", "camera", "selfie", "படம் எடு", "போட்டோ", "ஃபோட்டோ", "கேமரா"],
  search: ["search", "find", "தேடு", "தேடிப்"],
  read: ["what did i", "read", "show", "open", "என்ன எழுதி", "காட்டு", "திற", "படி"],
};
export function classify(text) {
  const s = text.toLowerCase().trim();
  const date = resolveIsoOrToday(s);
  const has = (l) => l.some((w) => s.includes(w));
  if (has(W.location) && !s.startsWith("note")) return { tool: "save_location", args: { date } };
  if (has(W.audio) && s.length < 60) return { tool: "start_voice_recording", args: { date } };
  if (has(W.video) && s.length < 60) return { tool: "record_video", args: { date } };
  if (has(W.camera) && s.length < 60) return { tool: "open_camera", args: { date } };
  if (W.search.some((w) => s.startsWith(w))) { const q = s.replace(/^(search( for)?|find|தேடு)\s*/, "").trim(); return { tool: "search_notes", args: { query: q || s } }; }
  if (has(W.read) && s.length < 60 && resolveDate(s)) return { tool: "navigate_to_date", args: { date } };
  return { tool: "add_note", args: { date, text: stripCommand(text) } };
}
export function stripCommand(text) {
  const r = /^(please\s+)?(save|note|write|add|remember|record)(\s+(this|that|it|down))?(\s+(in|on|to|for|as))?(\s+(today|yesterday|tomorrow|today's|yesterday's)(\s+(page|diary|notes?))?)?\s*(that\s+)?[:,\-]?\s*/i;
  const out = text.trim().replace(r, "").trim();
  return out || text.trim();
}
