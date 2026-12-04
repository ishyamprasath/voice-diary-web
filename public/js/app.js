import * as db from "./db.js";
import { iso, fromIso, today, todayIso, addDays, fmtLong, fmtShort, fmtTamil, relLabel, resolveDate, containsTamil } from "./dates.js";
import { Dictation, AudioRecorder, transcribeBlob, speak, stopSpeaking, hasWebSpeech } from "./speech.js";
import { Assistant, mapsUrl } from "./assistant.js";
import { icon } from "./icons.js";

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const app = $("#app");
let toastT;
function toast(msg, ms = 2600) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), ms); }
const fmtTime = (ts) => new Date(ts).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const fmtDur = (ms) => { const s = Math.round((ms || 0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const fmtSize = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((b || 0) / 1024))} KB`);
const bufHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function hashPin(pin, salt) { return bufHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${pin}:voice-diary`))); }

let urls = [];
const objUrl = (blob) => { const u = URL.createObjectURL(blob); urls.push(u); return u; };
let cleanups = [];
const onCleanup = (fn) => cleanups.push(fn);

// ---------- state ----------
const S = {
  profile: null,
  unlocked: sessionStorage.getItem("vd-unlocked") === "1",
  lang: localStorage.getItem("vd-lang") || "en",
  theme: localStorage.getItem("vd-theme") || "system",
  model: localStorage.getItem("vd-model") || "openai/gpt-oss-120b",
  speakReplies: localStorage.getItem("vd-speak") !== "0",
  calMonth: new Date(today().getFullYear(), today().getMonth(), 1),
  cam: { date: null, caption: "" },
  chat: [],
  pending: null, // {date, action}
  lastDate: todayIso(),
  installPrompt: null,
};
const setLang = (l) => { S.lang = l; localStorage.setItem("vd-lang", l); };
function applyTheme() {
  const dark = S.theme === "dark" || (S.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $('meta[name="theme-color"]').setAttribute("content", dark ? "#0B0F19" : "#4F46E5");
}
const isDark = () => document.documentElement.dataset.theme === "dark";

// ---------- location ----------
function getPosition() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error("Location isn't supported in this browser"));
    navigator.geolocation.getCurrentPosition(res, (e) => rej(new Error(e.code === 1 ? "Location permission denied" : "Couldn't get a GPS fix")),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
  });
}
async function saveLocation(date, label, note) {
  try {
    const p = await getPosition();
    const lat = +p.coords.latitude.toFixed(6), lng = +p.coords.longitude.toFixed(6);
    let address = null;
    try { const r = await fetch(`/api/geocode?lat=${lat}&lng=${lng}`); if (r.ok) address = (await r.json()).address; } catch {}
    const content = [label, note].filter(Boolean).join(" — ");
    const id = await db.addEntry({ date, type: "location", lat, lng, accuracy: Math.round(p.coords.accuracy), address, label: label || null, content });
    return { ok: true, id, date, address: address || `${lat}, ${lng}`, lat, lng, map: mapsUrl({ lat, lng }) };
  } catch (e) { return { ok: false, error: e.message }; }
}
const assistant = new Assistant({ saveLocation });

// ---------- router ----------
const route = () => { const h = location.hash.replace(/^#\/?/, ""); const [name, arg] = h.split("/"); return { name: name || "home", arg }; };
const go = (path) => { if (location.hash === `#/${path}`) render(); else location.hash = `#/${path}`; };
window.addEventListener("hashchange", () => render());

// ---------- shell ----------
function shell(title, inner, active, opts = {}) {
  const nav = (r, ic, label) => `<button class="nav-item ${active === r ? "active" : ""}" data-go="${r === "day" ? "day/" + todayIso() : r}" aria-label="${label}"><span class="pill">${icon(ic, 22)}</span>${label}</button>`;
  app.innerHTML = `
  <div class="shell">
    <header class="topbar">
      ${opts.back ? `<button class="icon-btn" data-go="${opts.back}" aria-label="Back">${icon("left")}</button>` : ""}
      <h1>${opts.back ? "" : '<span class="logo-dot"></span>'}${title}</h1>
      <button class="icon-btn" id="themeBtn" aria-label="Toggle dark mode">${icon(isDark() ? "sun" : "moon")}</button>
      <button class="icon-btn" data-go="settings" aria-label="Settings">${icon("settings")}</button>
    </header>
    <main id="main">${inner}</main>
  </div>
  <nav class="bottomnav"><div class="inner">
    ${nav("home", "home", "Home")}${nav("day", "book", "Diary")}
    <button class="nav-voice ${active === "voice" ? "active" : ""}" data-go="voice" aria-label="Voice assistant">${icon("mic", 28)}</button>
    ${nav("camera", "camera", "Camera")}${nav("search", "search", "Search")}
  </div></nav>`;
  $("#themeBtn").onclick = () => { S.theme = isDark() ? "light" : "dark"; localStorage.setItem("vd-theme", S.theme); applyTheme(); $("#themeBtn").innerHTML = icon(isDark() ? "sun" : "moon"); };
  return $("#main");
}
document.addEventListener("click", (e) => { const g = e.target.closest("[data-go]"); if (g) { e.preventDefault(); go(g.dataset.go); } });

const langSeg = (id = "langSeg") => `<div class="seg" id="${id}" role="group" aria-label="Speech language"><button data-l="en" class="${S.lang === "en" ? "on" : ""}">EN</button><button data-l="ta" class="ta ${S.lang === "ta" ? "on" : ""}">தமிழ்</button></div>`;
function bindLangSeg(root, id = "langSeg", onChange) {
  const seg = $(`#${id}`, root); if (!seg) return;
  seg.onclick = (e) => { const b = e.target.closest("button[data-l]"); if (!b) return; setLang(b.dataset.l); $$("button", seg).forEach((x) => x.classList.toggle("on", x === b)); onChange?.(b.dataset.l); };
}
/** Wire a mic button to dictate into a textarea/input. */
function bindMic(btn, field, interimEl, onFinal) {
  let base = "";
  const d = new Dictation({
    onUpdate: (fin, interim) => { field.value = (base + (base && fin ? " " : "") + fin).trimStart(); if (interimEl) interimEl.textContent = interim; field.dispatchEvent(new Event("input")); },
    onState: (st, text) => {
      btn.classList.toggle("live", st === "listening"); btn.classList.toggle("busy", st === "processing");
      btn.innerHTML = st === "listening" ? icon("stop") : st === "processing" ? '<span class="spin"></span>' : icon("mic");
      if (interimEl && st !== "listening") interimEl.textContent = st === "processing" ? "Transcribing…" : "";
      if (st === "idle") onFinal?.(text);
    },
    onError: (m) => toast(m),
  });
  btn.onclick = () => { if (!d.active) base = field.value.trim(); d.toggle(S.lang); };
  onCleanup(() => d.active && d.stop());
  return d;
}

// ---------- LOCK ----------
async function renderLock() {
  const p = S.profile;
  let step = p ? "unlock" : "name", name = "", first = "", pin = "", fails = 0, lockedUntil = 0;
  const draw = () => {
    if (step === "name") {
      app.innerHTML = `<div class="lock"><div class="logo"></div><h1>Voice Diary</h1>
        <p class="muted">Your Tamil + English diary. Let's set it up.<br><span class="ta">உங்கள் டைரி — தொடங்குவோம்.</span></p>
        <div class="card" style="width:100%;text-align:left;margin-top:18px"><label class="field" for="nm" style="margin-top:0">Your name</label>
        <input id="nm" type="text" autocomplete="name" placeholder="e.g. Shyam" maxlength="40" value="${esc(name)}">
        <button class="btn primary block" id="next" style="margin-top:14px">Continue</button></div>
        <p class="muted small" style="margin-top:18px">Your diary is stored only in this browser on this device.</p></div>`;
      const nm = $("#nm"); nm.focus();
      const next = () => { name = nm.value.trim(); if (!name) return nm.focus(); step = "pin"; draw(); };
      $("#next").onclick = next; nm.onkeydown = (e) => e.key === "Enter" && next();
      return;
    }
    const title = step === "pin" ? "Create a 4-digit PIN" : step === "confirm" ? "Re-enter your PIN" : `Welcome back, ${esc(p.name)}`;
    const sub = step === "pin" ? "You'll use it to unlock your diary." : step === "confirm" ? "Type the same PIN again to confirm." : "Enter your PIN to unlock";
    const fp = step === "unlock" && p.credId;
    app.innerHTML = `<div class="lock"><div class="logo"></div><h1>${title}</h1><p class="muted" style="margin:0">${sub}</p>
      <div class="dots" id="dots">${[0, 1, 2, 3].map((i) => `<i class="${i < pin.length ? "on" : ""}"></i>`).join("")}</div><div class="err" id="err"></div>
      <div class="keypad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-k="${n}">${n}</button>`).join("")}
      ${fp ? `<button class="fn" data-k="fp" aria-label="Use fingerprint">${icon("finger", 30)}</button>` : step !== "unlock" ? `<button class="fn" data-k="back" aria-label="Back">${icon("left", 28)}</button>` : '<button class="blank"></button>'}
      <button data-k="0">0</button><button class="fn" data-k="del" aria-label="Delete">⌫</button></div>
      ${step === "unlock" ? '<button class="btn ghost sm" id="forgot" style="margin-top:22px">Forgot PIN?</button>' : ""}</div>`;
    $(".keypad").onclick = (e) => { const b = e.target.closest("button[data-k]"); if (b) key(b.dataset.k); };
    $("#forgot") && ($("#forgot").onclick = async () => {
      if (confirm("There's no PIN recovery: your diary is stored only in this browser. Erase ALL diary data on this device and start again?")) { await db.clearAll(); sessionStorage.clear(); location.reload(); }
    });
    if (fp && !draw.triedFp) { draw.triedFp = true; setTimeout(() => key("fp"), 250); }
  };
  const err = (m) => { $("#err").textContent = m; const d = $("#dots"); d.classList.remove("shake"); void d.offsetWidth; d.classList.add("shake"); };
  const key = async (k) => {
    if (k === "fp") { if (await webauthnVerify()) return unlock(); return err("Fingerprint didn't work — use your PIN."); }
    if (k === "back") { step = step === "confirm" ? "pin" : "name"; pin = ""; return draw(); }
    if (k === "del") { pin = pin.slice(0, -1); return draw(); }
    if (pin.length >= 4) return;
    pin += k; draw();
    if (pin.length < 4) return;
    if (step === "pin") { first = pin; pin = ""; step = "confirm"; return draw(); }
    await new Promise((r) => setTimeout(r, 120));
    if (step === "confirm") {
      if (pin !== first) { pin = ""; step = "pin"; draw(); return err("PINs didn't match. Try again."); }
      const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
      S.profile = { name, salt, pinHash: await hashPin(pin, salt), createdAt: Date.now() };
      await db.kv.set("profile", S.profile);
      navigator.storage?.persist?.();
      toast(`Welcome, ${name}!`);
      return unlock();
    }
    if (Date.now() < lockedUntil) { pin = ""; draw(); return err(`Too many tries. Wait ${Math.ceil((lockedUntil - Date.now()) / 1000)}s.`); }
    if ((await hashPin(pin, p.salt)) === p.pinHash) return unlock();
    pin = ""; fails++; draw();
    if (fails >= 5) { lockedUntil = Date.now() + 30000; fails = 0; return err("Too many wrong PINs. Wait 30 seconds."); }
    err("Wrong PIN");
  };
  const onKey = (e) => { if (!$(".keypad")) return document.removeEventListener("keydown", onKey); if (/^\d$/.test(e.key)) key(e.key); else if (e.key === "Backspace") key("del"); };
  document.addEventListener("keydown", onKey);
  draw();
}
function unlock() { S.unlocked = true; sessionStorage.setItem("vd-unlocked", "1"); render(); }
function lockNow() { S.unlocked = false; sessionStorage.removeItem("vd-unlocked"); stopSpeaking(); render(); }
// auto-lock after 5 minutes in the background
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => { if (document.hidden) hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > 5 * 60000 && S.unlocked) lockNow(); });

// ---------- WebAuthn (fingerprint / device unlock; local gate only) ----------
const webauthnAvailable = async () => !!(window.PublicKeyCredential && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false)));
async function webauthnRegister() {
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)), rp: { name: "Voice Diary" },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: S.profile.name, displayName: S.profile.name },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" }, timeout: 60000 } });
  S.profile.credId = b64(cred.rawId); await db.kv.set("profile", S.profile);
}
async function webauthnVerify() {
  try {
    const a = await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: "public-key", id: unb64(S.profile.credId) }], userVerification: "required", timeout: 60000 } });
    return !!a;
  } catch { return false; }
}

// ---------- HOME ----------
async function renderHome() {
  const m = shell("Voice Diary", "", "home");
  const sum = await db.dateSummary();
  if (!m.isConnected) return; // a newer view replaced this one while loading
  const t = today(), h = new Date().getHours();
  const greet = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  const tSum = sum.get(todayIso());
  const dates = [...sum.values()].sort((a, b) => b.date.localeCompare(a.date));
  const total = dates.reduce((n, d) => n + d.count, 0);
  m.innerHTML = `
    <div class="hello"><p class="muted" style="margin:0">${greet} · <span class="ta">வணக்கம்</span></p><h2>${esc(S.profile.name)}</h2></div>
    <div class="card today-card" data-go="day/${todayIso()}" style="margin-top:14px">
      <div class="big">${t.getDate()}</div>
      <div class="grow"><div style="font-weight:700">${t.toLocaleDateString("en-IN", { weekday: "long" })} · ${t.toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</div>
      <div class="ta" style="opacity:.85;font-size:14px">${fmtTamil(todayIso())}</div>
      <div style="opacity:.9;font-size:14px;margin-top:2px">${tSum ? `${tSum.count} entr${tSum.count === 1 ? "y" : "ies"} today` : "Nothing written yet today"}</div></div>
      <span class="btn sm">Open ${icon("right", 18)}</span>
    </div>
    <div class="card" style="margin-top:12px" id="calCard"></div>
    <div class="section-title"><span>Pages with entries</span><span>${dates.length} days · ${total} entries</span></div>
    <div class="card" style="padding:6px">${dates.length ? dates.map((d) => {
      const dd = fromIso(d.date);
      return `<div class="date-row" data-go="day/${d.date}"><div class="date-badge"><b>${dd.getDate()}</b><span>${dd.toLocaleDateString("en-IN", { month: "short" })}</span></div>
        <div class="grow"><div style="font-weight:600">${relLabel(d.date) ? relLabel(d.date) + " · " : ""}${dd.toLocaleDateString("en-IN", { weekday: "long", year: "numeric" })}</div>
        <div class="preview ${containsTamil(d.preview) ? "ta" : ""}">${esc(d.preview || [...d.types].join(", "))}</div></div>
        <span class="chip accent">${d.count}</span></div>`;
    }).join("") : `<div class="empty">${icon("book", 36)}<div>No entries yet. Open today's page or tap the mic and say<br><em>"Save this in today: reached Madurai"</em>.</div></div>`}</div>`;
  const drawCal = () => {
    const mo = S.calMonth, start = new Date(mo.getFullYear(), mo.getMonth(), 1), off = (start.getDay() + 6) % 7;
    const cells = []; for (let i = 0; i < 42; i++) cells.push(addDays(start, i - off));
    $("#calCard").innerHTML = `<div class="cal-head"><button class="icon-btn" id="pm" aria-label="Previous month">${icon("left")}</button>
      <strong>${mo.toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</strong>
      <button class="icon-btn" id="nm" aria-label="Next month">${icon("right")}</button></div>
      <div class="cal">${["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => `<div class="dow">${d}</div>`).join("")}
      ${cells.map((d) => { const k = iso(d); return `<button data-go="day/${k}" class="${d.getMonth() !== mo.getMonth() ? "out" : ""} ${k === todayIso() ? "today" : ""} ${sum.has(k) ? "has" : ""}" aria-label="${fmtLong(k)}">${d.getDate()}</button>`; }).join("")}</div>`;
    $("#pm").onclick = () => { S.calMonth = new Date(mo.getFullYear(), mo.getMonth() - 1, 1); drawCal(); };
    $("#nm").onclick = () => { S.calMonth = new Date(mo.getFullYear(), mo.getMonth() + 1, 1); drawCal(); };
  };
  drawCal();
}

// ---------- DAY PAGE ----------
const KIND = { text: ["text", "Note"], photo: ["image", "Photo"], audio: ["wave", "Voice message"], video: ["video", "Video"], document: ["file", "Document"], location: ["pin", "Location"] };
function entryHtml(e) {
  const [ic, label] = KIND[e.type] || KIND.text;
  const ta = containsTamil(e.content) ? "ta" : "";
  let media = "";
  if (e.type === "photo" && e.blob) media = `<div class="media"><img src="${objUrl(e.blob)}" alt="${esc(e.content || "Photo")}" loading="lazy"></div>`;
  if (e.type === "video" && e.blob) media = `<div class="media"><video src="${objUrl(e.blob)}" controls playsinline preload="metadata"></video></div>`;
  if (e.type === "audio" && e.blob) media = `<audio src="${objUrl(e.blob)}" controls preload="metadata"></audio>` +
    (e.transcript ? `<div class="transcript ${containsTamil(e.transcript) ? "ta" : ""}">${esc(e.transcript)}</div>` : e.transcribing ? `<div class="muted small" style="margin-top:6px">Transcribing…</div>` :
      `<button class="btn soft sm" data-tr="${e.id}" style="margin-top:8px">${icon("text", 16)} Transcribe</button>`);
  if (e.type === "document" && e.blob) {
    const ext = (e.fileName || "").split(".").pop().slice(0, 4) || "file", u = objUrl(e.blob);
    media = `<div class="doc"><div class="ext">${esc(ext)}</div><div class="grow"><div style="font-weight:600;word-break:break-all">${esc(e.fileName)}</div><div class="muted small">${fmtSize(e.size)}</div></div>
      <a class="icon-btn" href="${u}" target="_blank" rel="noopener" aria-label="Open">${icon("ext", 20)}</a><a class="icon-btn" href="${u}" download="${esc(e.fileName)}" aria-label="Download">${icon("download", 20)}</a></div>`;
  }
  if (e.type === "location") media = `<div class="doc"><div class="kind" style="width:44px;height:44px;border-radius:12px;background:var(--accent);color:#fff;display:grid;place-items:center">${icon("pin")}</div>
    <div class="grow"><div style="font-weight:600">${esc(e.label || "Saved location")}</div><div class="small">${esc(e.address || "")}</div><div class="muted small">${e.lat}, ${e.lng}${e.accuracy ? ` · ±${e.accuracy} m` : ""}</div></div></div>
    <a class="btn soft sm" href="${mapsUrl(e)}" target="_blank" rel="noopener" style="margin-top:8px">${icon("ext", 16)} Open in Google Maps</a>`;
  const showContent = e.content && !(e.type === "location" && e.content === e.label);
  return `<div class="card entry" data-id="${e.id}"><div class="kind">${icon(ic, 20)}</div><div class="body">
    <div class="meta"><span>${label}</span><span>·</span><span>${fmtTime(e.createdAt)}</span>${e.durationMs ? `<span>· ${fmtDur(e.durationMs)}</span>` : ""}${e.via === "assistant" ? `<span class="chip accent">${icon("sparkle", 12)} AI</span>` : ""}
      <span class="acts"><button class="icon-btn" data-edit="${e.id}" aria-label="Edit">${icon("edit", 17)}</button><button class="icon-btn" data-del="${e.id}" aria-label="Delete">${icon("trash", 17)}</button></span></div>
    ${showContent ? `<div class="content ${ta}">${esc(e.content)}</div>` : ""}${media}</div></div>`;
}

async function renderDay(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return go(`day/${todayIso()}`);
  S.lastDate = date;
  const d = fromIso(date), rel = relLabel(date);
  const m = shell("Diary", "", "day");
  m.innerHTML = `
    <div class="card">
      <div class="day-head"><div class="day-num">${d.getDate()}</div><div class="day-meta grow">
        <h2>${d.toLocaleDateString("en-IN", { weekday: "long" })}${rel ? ` <span class="chip accent">${rel}</span>` : ""}</h2>
        <div class="muted">${d.toLocaleDateString("en-IN", { month: "long", year: "numeric" })} · <span class="ta">${fmtTamil(date)}</span></div></div>
        <label class="icon-btn" aria-label="Pick a date" style="position:relative">${icon("calendar")}<input type="date" id="pick" value="${date}" style="position:absolute;inset:0;opacity:0;width:100%"></label></div>
      <div class="day-nav"><button class="btn sm" data-go="day/${iso(addDays(d, -1))}">${icon("left", 18)} Prev</button>
        <button class="btn sm soft" data-go="day/${todayIso()}">Today</button>
        <button class="btn sm" data-go="day/${iso(addDays(d, 1))}">Next ${icon("right", 18)}</button></div>
    </div>
    <div id="banner"></div>
    <div class="card composer" style="margin-top:12px">
      <textarea id="note" placeholder="Write or speak… எழுதுங்கள் அல்லது பேசுங்கள்…" aria-label="New note"></textarea>
      <div class="interim" id="interim"></div>
      <div class="tools">${langSeg()}<button class="mic" id="mic" aria-label="Dictate">${icon("mic")}</button>
        <span class="grow"></span>
        <button class="btn soft sm" id="askAi" title="Ask the AI assistant (uses this page's date)">${icon("sparkle", 16)} Ask AI</button>
        <button class="btn primary sm" id="saveNote">Save</button></div>
    </div>
    <div class="attach-grid" style="margin-top:12px">
      <button id="aCam">${icon("camera")}Camera</button><button id="aGal">${icon("image")}Gallery</button><button id="aVoice">${icon("wave")}Voice msg</button>
      <button id="aVid">${icon("video")}Video</button><button id="aDoc">${icon("file")}Document</button><button id="aLoc">${icon("pin")}Location</button>
    </div>
    <input type="file" id="fCam" accept="image/*" capture="environment" class="hidden">
    <input type="file" id="fGal" accept="image/*" multiple class="hidden">
    <input type="file" id="fVid" accept="video/*" class="hidden">
    <input type="file" id="fDoc" accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.txt,.rtf,.odt,.ods,.odp,.zip,.json,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.*,application/vnd.ms-excel,application/vnd.ms-powerpoint,text/*,*/*" multiple class="hidden">
    <div class="section-title"><span>Entries</span><span id="count"></span></div>
    <div class="stack" id="entries"></div>`;
  $("#pick").onchange = (e) => e.target.value && go(`day/${e.target.value}`);
  bindLangSeg(m);
  const note = $("#note");
  bindMic($("#mic"), note, $("#interim"));
  $("#saveNote").onclick = async () => {
    const text = note.value.trim(); if (!text) return note.focus();
    await db.addEntry({ date, type: "text", content: text }); note.value = ""; toast("Saved"); drawEntries();
  };
  $("#askAi").onclick = async () => {
    const text = note.value.trim(); if (!text) { toast("Type or speak a request first, e.g. \"save my location as hotel\""); return note.focus(); }
    const b = $("#askAi"); b.disabled = true; b.innerHTML = '<span class="spin"></span>';
    const r = await assistant.ask(text, date, S.model);
    S.chat.push({ me: text }, { ai: r.text, log: r.log, offline: r.offline });
    b.disabled = false; b.innerHTML = `${icon("sparkle", 16)} Ask AI`; note.value = "";
    toast(r.text, 5000); if (S.speakReplies) speak(r.text, containsTamil(r.text));
    if (r.action && !(r.action.type === "open" && r.action.date === date)) return handleAction(r.action);
    drawEntries();
  };
  const addFiles = async (files, type) => {
    for (const f of files) {
      await db.addEntry({ date, type, blob: f, mime: f.type, fileName: f.name, size: f.size, content: "" });
    }
    if (files.length) { toast(`${files.length} ${type}${files.length > 1 ? "s" : ""} saved`); drawEntries(); }
  };
  const pickInput = (id, type) => { const inp = $(id); inp.onchange = () => { addFiles([...inp.files], type); inp.value = ""; }; return () => inp.click(); };
  $("#aCam").onclick = pickInput("#fCam", "photo");
  $("#aGal").onclick = pickInput("#fGal", "photo");
  $("#aVid").onclick = pickInput("#fVid", "video");
  $("#aDoc").onclick = pickInput("#fDoc", "document");
  $("#aVoice").onclick = () => recordSheet(date, drawEntries);
  $("#aLoc").onclick = () => locationSheet(date, drawEntries);

  const list = $("#entries");
  list.onclick = async (e) => {
    const del = e.target.closest("[data-del]"), ed = e.target.closest("[data-edit]"), tr = e.target.closest("[data-tr]");
    if (del && confirm("Delete this entry?")) { await db.deleteEntry(del.dataset.del); toast("Deleted"); drawEntries(); }
    if (ed) editSheet(+ed.dataset.edit, drawEntries);
    if (tr) transcribeEntry(+tr.dataset.tr, drawEntries);
  };
  async function drawEntries() {
    if (route().arg !== date) return;
    urls.forEach(URL.revokeObjectURL); urls = [];
    const items = await db.byDate(date);
    if (!list.isConnected) return;
    $("#count").textContent = items.length ? `${items.length}` : "";
    list.innerHTML = items.length ? items.map(entryHtml).join("") : `<div class="card empty">${icon("book", 34)}<div>This page is empty.<br>Write, speak, or attach something above.</div></div>`;
  }
  await drawEntries();
  if (!m.isConnected) return;

  // pending action from the assistant
  const p = S.pending; S.pending = null;
  if (p && p.date === date) {
    if (p.action === "voice") recordSheet(date, drawEntries);
    else {
      const what = p.action === "video" ? ["video", "Tap to record or pick a video", "#aVid"] : p.action === "document" ? ["file", "Tap to choose a document", "#aDoc"] : ["image", "Tap to pick a photo", "#aGal"];
      $("#banner").innerHTML = `<div class="banner" style="margin-top:12px">${icon(what[0])}<div class="grow" style="font-weight:600">${what[1]}</div><button class="btn primary sm" id="bannerGo">Open</button></div>`;
      $("#bannerGo").onclick = () => { $("#banner").innerHTML = ""; $(what[2]).click(); };
    }
  }
}

async function transcribeEntry(id, done) {
  const e = await db.getEntry(id); if (!e?.blob) return;
  await db.updateEntry(id, { transcribing: true }); done?.();
  try { const text = await transcribeBlob(e.blob, S.lang); await db.updateEntry(id, { transcript: text || "(no speech detected)", transcribing: false }); }
  catch (err) { await db.updateEntry(id, { transcribing: false }); toast(err.message); }
  done?.();
}

function sheet(html) {
  const o = document.createElement("div"); o.className = "overlay"; o.innerHTML = `<div class="sheet" role="dialog">${html}</div>`;
  document.body.appendChild(o);
  const close = () => o.remove();
  o.addEventListener("click", (e) => e.target === o && o.dataset.lock !== "1" && close());
  onCleanup(close);
  return { el: o, close };
}

async function recordSheet(date, done) {
  const rec = new AudioRecorder();
  try { await rec.start(); } catch { return toast("Microphone permission is needed to record."); }
  const s = sheet(`<h3>${icon("wave")} Recording voice message</h3><div class="muted small">For ${fmtShort(date)} · transcript language: ${S.lang === "ta" ? "தமிழ்" : "English"}</div>
    <div class="rec-timer" id="tm">0:00</div><div class="row"><button class="btn block" id="cx">Cancel</button><button class="btn primary block" id="st">${icon("stop", 18)} Stop & save</button></div>`);
  s.el.dataset.lock = "1";
  const timer = setInterval(() => { const t = $("#tm", s.el); if (t) t.textContent = fmtDur(rec.elapsed); }, 300);
  $("#cx", s.el).onclick = () => { clearInterval(timer); rec.cancel(); s.close(); };
  $("#st", s.el).onclick = async () => {
    clearInterval(timer);
    const out = await rec.stop(); s.close();
    if (!out || out.blob.size < 800) return toast("Recording was empty");
    const id = await db.addEntry({ date, type: "audio", blob: out.blob, mime: out.mime, durationMs: out.durationMs, size: out.blob.size, content: "" });
    toast("Voice message saved"); done?.();
    transcribeEntry(id, done);
  };
}

function locationSheet(date, done) {
  const s = sheet(`<h3>${icon("pin")} Save current location</h3>
    <label class="field" for="lb">Place name (optional)</label><input id="lb" type="text" placeholder="e.g. hotel, client office">
    <label class="field" for="ln">Note (optional)</label><input id="ln" type="text" placeholder="e.g. parked near gate 2">
    <button class="btn primary block" id="go" style="margin-top:16px">${icon("pin", 18)} Save location</button>`);
  $("#go", s.el).onclick = async () => {
    const b = $("#go", s.el); b.disabled = true; b.innerHTML = '<span class="spin"></span> Getting GPS…';
    const r = await saveLocation(date, $("#lb", s.el).value.trim() || null, $("#ln", s.el).value.trim() || null);
    s.close(); toast(r.ok ? `Location saved: ${r.address}` : r.error, 4000); done?.();
  };
}

async function editSheet(id, done) {
  const e = await db.getEntry(id); if (!e) return;
  const field = e.type === "audio" ? "transcript" : "content";
  const s = sheet(`<h3>${icon("edit")} Edit ${e.type === "audio" ? "transcript" : e.type === "text" ? "note" : "caption"}</h3>
    <textarea id="ed" class="${containsTamil(e[field]) ? "ta" : ""}">${esc(e[field] || "")}</textarea>
    <div class="row" style="margin-top:10px">${langSeg("edSeg")}<button class="mic" id="edMic">${icon("mic")}</button><span class="grow"></span><button class="btn primary" id="edSave">Save</button></div>`);
  bindLangSeg(s.el, "edSeg");
  bindMic($("#edMic", s.el), $("#ed", s.el));
  $("#edSave", s.el).onclick = async () => { await db.updateEntry(id, { [field]: $("#ed", s.el).value.trim() }); s.close(); toast("Updated"); done?.(); };
}

// ---------- CAMERA ----------
async function renderCamera() {
  const date = S.cam.date || todayIso();
  const m = shell("Camera", "", "camera");
  m.innerHTML = `
    <div class="card"><div class="row"><div class="grow"><div class="muted small">Saving to</div><strong>${fmtLong(date)}</strong></div>
      <label class="btn sm soft" style="position:relative">${icon("calendar", 16)} Change<input type="date" id="cd" value="${date}" style="position:absolute;inset:0;opacity:0"></label></div></div>
    <div class="viewfinder" style="margin-top:12px"><video id="vf" autoplay playsinline muted></video><img id="shot" class="hidden" alt="Captured photo"><div class="vf-msg" id="vfmsg">Starting camera…</div></div>
    <div class="shutter-row"><button class="icon-btn" id="gal" aria-label="Pick from gallery">${icon("image", 26)}</button>
      <button class="shutter" id="snap" aria-label="Take photo"></button><button class="icon-btn" id="flip" aria-label="Switch camera">${icon("flip", 26)}</button></div>
    <div class="row hidden" id="afterShot" style="margin-bottom:10px"><button class="btn block" id="retake">Retake</button></div>
    <div class="card composer"><label class="field" style="margin-top:0">Caption — type or speak</label>
      <textarea id="cap" placeholder="What's in this photo? இந்த படம் பற்றி…" style="min-height:64px">${esc(S.cam.caption || "")}</textarea><div class="interim" id="cint"></div>
      <div class="tools">${langSeg()}<button class="mic" id="cmic">${icon("mic")}</button><span class="grow"></span><button class="btn primary" id="csave" disabled>Save photo</button></div></div>
    <input type="file" id="cfile" accept="image/*" class="hidden"><input type="file" id="ccap" accept="image/*" capture="environment" class="hidden">`;
  bindLangSeg(m);
  bindMic($("#cmic"), $("#cap"), $("#cint"));
  $("#cd").onchange = (e) => { S.cam.date = e.target.value || null; S.cam.caption = $("#cap").value; renderCamera(); };
  let stream = null, facing = S.cam.facing || "environment", blob = null;
  const vf = $("#vf"), shot = $("#shot"), msg = $("#vfmsg");
  const stop = () => stream?.getTracks().forEach((t) => t.stop());
  onCleanup(stop);
  const start = async () => {
    stop();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
      vf.srcObject = stream; msg.classList.add("hidden");
    } catch (e) { msg.innerHTML = `Camera not available here.<br><button class="btn primary sm" id="nativeCam" style="margin-top:10px">${icon("camera", 16)} Open phone camera</button>`; msg.classList.remove("hidden"); $("#nativeCam").onclick = () => $("#ccap").click(); }
  };
  const setShot = (b) => { blob = b; shot.src = objUrl(b); shot.classList.remove("hidden"); vf.classList.add("hidden"); msg.classList.add("hidden"); $("#afterShot").classList.remove("hidden"); $("#csave").disabled = false; stop(); };
  $("#snap").onclick = () => {
    if (!stream) return $("#ccap").click();
    const c = document.createElement("canvas"); c.width = vf.videoWidth; c.height = vf.videoHeight;
    c.getContext("2d").drawImage(vf, 0, 0); c.toBlob((b) => b && setShot(b), "image/jpeg", 0.9);
  };
  $("#flip").onclick = () => { facing = facing === "environment" ? "user" : "environment"; S.cam.facing = facing; if (!blob) start(); };
  $("#retake").onclick = () => { blob = null; shot.classList.add("hidden"); vf.classList.remove("hidden"); $("#afterShot").classList.add("hidden"); $("#csave").disabled = true; start(); };
  const fromFile = (inp) => { inp.onchange = () => { const f = inp.files[0]; if (f) setShot(f); inp.value = ""; }; };
  fromFile($("#cfile")); fromFile($("#ccap"));
  $("#gal").onclick = () => $("#cfile").click();
  $("#csave").onclick = async () => {
    if (!blob) return;
    await db.addEntry({ date, type: "photo", blob, mime: blob.type || "image/jpeg", size: blob.size, fileName: blob.name || `photo-${Date.now()}.jpg`, content: $("#cap").value.trim() });
    S.cam = { date: null, caption: "", facing }; toast("Photo saved"); go(`day/${date}`);
  };
  start();
}

// ---------- VOICE ASSISTANT ----------
function handleAction(a) {
  if (!a) return;
  if (a.type === "camera") { S.cam.date = a.date; S.cam.caption = a.caption || ""; return go("camera"); }
  if (a.type === "page") { S.pending = { date: a.date, action: a.action }; return go(`day/${a.date}`); }
  if (a.type === "open") return go(`day/${a.date}`);
}
const toolChip = (l) => {
  const r = l.result || {}, bad = r.ok === false;
  const label = { add_note: `Saved to ${r.date}`, save_location: `Location saved`, attach_location: "Location saved", get_notes: `Read ${r.date} (${r.count ?? 0})`, search_notes: `Searched "${r.query}" (${r.count ?? 0})`,
    delete_note: "Deleted entry", edit_note: "Edited entry", navigate_to_date: `Open ${r.opened}`, open_camera: "Camera", start_voice_recording: "Voice recording", record_video: "Video", attach_document: "Document", list_recent: "Recent entries" }[l.name] || l.name;
  const date = r.date || r.opened;
  return `<${date ? `button data-go="day/${date}"` : "span"} class="chip ${bad ? "" : "accent"}">${icon(bad ? "x" : "sparkle", 12)} ${esc(bad ? `${l.name}: ${r.error}` : label)}</${date ? "button" : "span"}>`;
};
async function renderVoice() {
  const m = shell("Voice assistant", "", "voice");
  m.innerHTML = `
    <div class="va-hero"><div class="muted small">Speak in Tamil or English · <span class="ta">தமிழ் அல்லது ஆங்கிலத்தில் பேசுங்கள்</span></div>
      <button class="va-orb" id="orb" aria-label="Tap to speak">${icon("mic", 52)}</button>
      <div id="vstatus" style="font-weight:600;min-height:24px">Tap to speak</div><div class="interim" id="vint" style="min-height:22px"></div>
      <div style="margin-top:8px">${langSeg()}</div></div>
    <div class="bubbles" id="bubbles"></div>
    <div id="examples"></div>
    <div class="composer-bar"><input type="text" id="vtext" placeholder="Or type a command…" aria-label="Command"><button class="btn primary" id="vsend" aria-label="Send">${icon("send", 18)}</button></div>
    <div class="row" style="justify-content:center;margin-top:10px"><button class="btn ghost sm" id="vclear">Clear conversation</button></div>`;
  bindLangSeg(m);
  const bubbles = $("#bubbles"), status = $("#vstatus"), orb = $("#orb"), input = $("#vtext");
  const draw = () => {
    bubbles.innerHTML = S.chat.map((c) => c.me != null ? `<div class="bubble me ${containsTamil(c.me) ? "ta" : ""}">${esc(c.me)}</div>`
      : `<div class="bubble ai ${containsTamil(c.ai) ? "ta" : ""}">${c.pending ? '<span class="spin"></span>' : esc(c.ai)}${c.log?.length ? `<div class="tl">${c.log.map(toolChip).join("")}</div>` : ""}${c.offline ? '<div class="muted small">offline mode</div>' : ""}</div>`).join("");
    $("#examples").innerHTML = S.chat.length ? "" : `<div class="section-title"><span>Try saying</span></div><div class="chips">${[
      "Save this in yesterday: paid diesel 2000", "Save my current location as hotel", "What did I write last Monday?", "Take a photo for today",
      "நேற்று பக்கத்தில் சேமி: மதுரையில் மழை பெய்தது", "போன வெள்ளிக்கிழமை என்ன எழுதினேன்?", "Record a voice message", "Search diesel"].map((x) => `<button class="chip ${containsTamil(x) ? "ta" : ""}" data-ex="${esc(x)}">${esc(x)}</button>`).join("")}</div>`;
    window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
  };
  $("#examples").onclick = (e) => { const b = e.target.closest("[data-ex]"); if (b) send(b.dataset.ex); };
  let busy = false;
  async function send(text) {
    text = (text || "").trim(); if (!text || busy) return;
    busy = true; stopSpeaking(); input.value = ""; status.textContent = "Thinking…"; orb.classList.add("busy");
    S.chat.push({ me: text }); const slot = { ai: "", pending: true }; S.chat.push(slot); draw();
    const r = await assistant.ask(text, S.lastDate, S.model);
    Object.assign(slot, { ai: r.text, log: r.log, offline: r.offline, pending: false });
    busy = false; orb.classList.remove("busy"); status.textContent = "Tap to speak";
    if (route().name !== "voice") return;
    draw();
    if (S.speakReplies) speak(r.text, containsTamil(r.text) || (S.lang === "ta" && containsTamil(text)));
    const a = r.action, navigated = r.log?.some((l) => l.name === "navigate_to_date");
    if (a && (a.type !== "open" || navigated)) setTimeout(() => route().name === "voice" && handleAction(a), 1400);
  }
  const d = new Dictation({
    onUpdate: (fin, interim) => { $("#vint").textContent = [fin, interim].filter(Boolean).join(" "); },
    onState: (st, text) => {
      orb.classList.toggle("live", st === "listening");
      orb.innerHTML = st === "listening" ? icon("stop", 48) : st === "processing" ? '<span class="spin" style="width:40px;height:40px"></span>' : icon("mic", 52);
      status.textContent = st === "listening" ? (S.lang === "ta" ? "கேட்கிறேன்… (tap to stop)" : "Listening… (tap to stop)") : st === "processing" ? "Transcribing…" : "Tap to speak";
      if (st === "idle") { $("#vint").textContent = ""; if (text) send(text); }
    },
    onError: (msg) => toast(msg),
  });
  onCleanup(() => d.active && d.stop());
  orb.onclick = () => { stopSpeaking(); d.toggle(S.lang); };
  $("#vsend").onclick = () => send(input.value);
  input.onkeydown = (e) => e.key === "Enter" && send(input.value);
  $("#vclear").onclick = () => { S.chat = []; assistant.reset(); draw(); };
  draw();
  if (!hasWebSpeech) status.textContent = "Tap to speak (speech handled by Groq Whisper)";
}

// ---------- SEARCH ----------
async function renderSearch() {
  const m = shell("Search", "", "search");
  m.innerHTML = `
    <div class="card"><div class="row"><input type="search" id="q" placeholder="Search words or dates: diesel, last Monday, நேற்று…" aria-label="Search" autofocus>
      <button class="mic" id="smic" aria-label="Speak search">${icon("mic")}</button></div>
      <div class="row" style="margin-top:10px">${langSeg()}<span class="muted small grow" id="sinfo"></span></div></div>
    <div id="dateHit"></div><div class="section-title hidden" id="rt"><span>Matching entries</span><span id="rc"></span></div><div class="card hidden" style="padding:6px" id="res"></div>`;
  bindLangSeg(m);
  const q = $("#q");
  bindMic($("#smic"), q, $("#sinfo"));
  const hl = (text, terms) => { let h = esc(text); for (const t of terms) if (t) h = h.replace(new RegExp(esc(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), (x) => `<mark>${x}</mark>`); return h; };
  let seq = 0;
  const run = async () => {
    const my = ++seq, v = q.value.trim();
    sessionStorage.setItem("vd-q", v);
    const dh = $("#dateHit"), res = $("#res");
    if (!v) { dh.innerHTML = ""; res.classList.add("hidden"); $("#rt").classList.add("hidden"); return; }
    const d = resolveDate(v);
    dh.innerHTML = d ? `<div class="card date-row" data-go="day/${iso(d)}" style="margin-top:12px"><div class="date-badge"><b>${d.getDate()}</b><span>${d.toLocaleDateString("en-IN", { month: "short" })}</span></div>
      <div class="grow"><div class="muted small">Go to page</div><div style="font-weight:700">${fmtLong(iso(d))}</div></div>${icon("right")}</div>` : "";
    const list = await db.search(v);
    if (my !== seq) return;
    const terms = v.toLowerCase().split(/\s+/);
    $("#rt").classList.remove("hidden"); res.classList.remove("hidden"); $("#rc").textContent = list.length;
    res.innerHTML = list.length ? list.slice(0, 100).map((e) => {
      const txt = e.content || e.transcript || e.fileName || e.address || KIND[e.type]?.[1] || "";
      return `<div class="result" data-go="day/${e.date}"><div class="row small muted"><span class="chip accent">${icon(KIND[e.type]?.[0] || "text", 12)} ${fmtShort(e.date)}</span><span>${fmtTime(e.createdAt)}</span></div>
        <div class="${containsTamil(txt) ? "ta" : ""}" style="margin-top:4px">${hl(txt.slice(0, 220), terms)}</div>${e.transcript && e.content ? `<div class="small muted">${hl(e.transcript.slice(0, 140), terms)}</div>` : ""}</div>`;
    }).join("") : `<div class="empty">No entries contain “${esc(v)}”.</div>`;
  };
  q.oninput = run;
  q.value = sessionStorage.getItem("vd-q") || ""; run();
}

// ---------- SETTINGS ----------
async function renderSettings() {
  const m = shell("Settings", "", "settings", { back: "home" });
  const fpOk = await webauthnAvailable();
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  let status = null; try { status = await (await fetch("/api/status")).json(); } catch {}
  if (!m.isConnected) return;
  m.innerHTML = `
    <div class="card"><label class="field" style="margin-top:0" for="sn">Your name</label><div class="row"><input id="sn" type="text" value="${esc(S.profile.name)}" maxlength="40"><button class="btn soft" id="snSave">Save</button></div></div>
    <div class="section-title"><span>Appearance & voice</span></div>
    <div class="card">
      <div class="setting"><div class="grow"><b>Theme</b></div><div class="seg" id="thSeg">${["light", "dark", "system"].map((t) => `<button data-t="${t}" class="${S.theme === t ? "on" : ""}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div></div>
      <div class="setting"><div class="grow"><b>Mic language</b><div class="muted small">Speech-to-text: ${hasWebSpeech ? "browser speech recognition (ta-IN / en-IN)" : "Groq Whisper (this browser has no built-in speech recognition)"}</div></div>${langSeg()}</div>
      <div class="setting"><div class="grow"><b>Speak replies</b><div class="muted small">Read the assistant's answers aloud</div></div><button class="switch ${S.speakReplies ? "on" : ""}" id="spk" aria-label="Speak replies"></button></div>
    </div>
    <div class="section-title"><span>AI assistant (Groq)</span></div>
    <div class="card">
      <div class="setting"><div class="grow"><b>Status</b><div class="muted small">${status?.ai ? "Connected via the server (your key never reaches the browser)" : "AI unavailable — offline rules only"}</div></div></div>
      <label class="field" for="mdl">Model</label><select id="mdl">${(status?.models || ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]).map((x) => `<option ${x === S.model ? "selected" : ""}>${x}</option>`).join("")}</select>
      <button class="btn soft block" id="test" style="margin-top:12px">${icon("sparkle", 18)} Test Groq</button><div class="small" id="testOut" style="margin-top:8px"></div>
    </div>
    <div class="section-title"><span>Security</span></div>
    <div class="card">
      <div class="setting"><div class="grow"><b>Fingerprint / device unlock</b><div class="muted small">${fpOk ? "Unlock with your phone's fingerprint or face (WebAuthn)" : "Not available in this browser"}</div></div>
        <button class="switch ${S.profile.credId ? "on" : ""}" id="fp" ${fpOk ? "" : "disabled"} aria-label="Fingerprint unlock"></button></div>
      <div class="setting"><div class="grow"><b>Lock now</b><div class="muted small">Auto-locks after 5 minutes in the background</div></div><button class="btn sm" id="lockBtn">${icon("lock", 16)} Lock</button></div>
    </div>
    <div class="section-title"><span>Storage</span></div>
    <div class="card">
      <div class="setting"><div class="grow"><b>On this device</b><div class="muted small">${est ? `${fmtSize(est.usage)} used` : "—"} · ${persisted ? "protected from automatic clean-up" : "browser may clear it if storage runs low"}</div></div></div>
      ${S.installPrompt ? `<button class="btn primary block" id="install" style="margin:8px 0">${icon("download", 18)} Install app</button>` : `<div class="muted small" style="padding:4px 0 10px">To install: browser menu → “Add to Home screen”.</div>`}
      <button class="btn danger block" id="wipe">${icon("trash", 18)} Erase all diary data</button>
    </div>
    <p class="muted small" style="text-align:center;margin:20px 0">Voice Diary web MVP · data stays in this browser (IndexedDB) · AI by Groq · maps © OpenStreetMap</p>`;
  $("#snSave").onclick = async () => { const n = $("#sn").value.trim(); if (!n) return; S.profile.name = n; await db.kv.set("profile", S.profile); toast("Saved"); };
  $("#thSeg").onclick = (e) => { const b = e.target.closest("[data-t]"); if (!b) return; S.theme = b.dataset.t; localStorage.setItem("vd-theme", S.theme); applyTheme(); renderSettings(); };
  bindLangSeg(m);
  $("#spk").onclick = (e) => { S.speakReplies = !S.speakReplies; localStorage.setItem("vd-speak", S.speakReplies ? "1" : "0"); e.currentTarget.classList.toggle("on", S.speakReplies); if (S.speakReplies) speak("Replies will be spoken.", false); };
  $("#mdl").onchange = (e) => { S.model = e.target.value; localStorage.setItem("vd-model", S.model); toast(`Model: ${S.model}`); };
  $("#test").onclick = async () => {
    const out = $("#testOut"); out.innerHTML = '<span class="spin"></span>';
    const t0 = performance.now();
    try {
      const r = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: S.model,
        messages: [{ role: "system", content: "You are a diary assistant. Today is " + todayIso() + ". Use tools." }, { role: "user", content: "What did I write yesterday?" }] }) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error);
      const tc = j.message.tool_calls?.[0]?.function;
      out.innerHTML = `<span style="color:var(--ok);font-weight:600">✓ Groq OK</span> · ${Math.round(performance.now() - t0)} ms · ${tc ? `tool call: ${esc(tc.name)}(${esc(tc.arguments)})` : "replied without a tool call"}`;
    } catch (e) { out.innerHTML = `<span style="color:var(--danger);font-weight:600">✗ ${esc(e.message)}</span>`; }
  };
  $("#fp").onclick = async () => {
    if (S.profile.credId) { delete S.profile.credId; await db.kv.set("profile", S.profile); toast("Fingerprint unlock off"); return renderSettings(); }
    try { await webauthnRegister(); toast("Fingerprint unlock on"); } catch (e) { toast("Couldn't set up fingerprint: " + (e.message || e.name)); }
    renderSettings();
  };
  $("#lockBtn").onclick = lockNow;
  $("#install") && ($("#install").onclick = async () => { S.installPrompt.prompt(); await S.installPrompt.userChoice; S.installPrompt = null; renderSettings(); });
  $("#wipe").onclick = async () => {
    if (!confirm("Erase ALL entries, photos, recordings, files and your PIN from this device? This cannot be undone.")) return;
    if (prompt('Type "ERASE" to confirm') !== "ERASE") return;
    await db.clearAll(); sessionStorage.clear(); location.hash = ""; location.reload();
  };
}

// ---------- render ----------
async function render() {
  cleanups.forEach((f) => { try { f(); } catch {} }); cleanups = [];
  $$(".overlay").forEach((o) => o.remove());
  if (!S.profile || !S.unlocked) return renderLock();
  const { name, arg } = route();
  if (name !== "day") { urls.forEach(URL.revokeObjectURL); urls = []; }
  window.scrollTo(0, 0);
  switch (name) {
    case "day": return renderDay(arg);
    case "camera": return renderCamera();
    case "voice": return renderVoice();
    case "search": return renderSearch();
    case "settings": return renderSettings();
    default: return renderHome();
  }
}

window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); S.installPrompt = e; });
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", applyTheme);
if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));

(async () => {
  applyTheme();
  S.profile = (await db.kv.get("profile")) || null;
  if (!S.profile) S.unlocked = false;
  render();
})();
