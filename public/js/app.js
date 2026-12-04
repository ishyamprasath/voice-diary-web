// Voice Diary web — screen-for-screen port of the Android v1.3 Compose UI (MainActivity + ui/screens/*).
import * as db from "./db.js";
import { iso, fromIso, today, todayIso, addDays, resolveDate, containsTamil } from "./dates.js";
import { Dictation, AudioRecorder, transcribeBlob, speak, stopSpeaking } from "./speech.js";
import { Assistant, mapsUrl, ai, aiCleanup, testGroq } from "./assistant.js";
import { $, $$, esc, ms, iconTile, emptyHint, toast, alertDialog, bottomSheet, viewer, closeAllLayers } from "./ui.js";

// ---------- date formatting (ai/DiaryDates.kt) ----------
const WD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WD_TA = ["ஞாயிறு", "திங்கள்", "செவ்வாய்", "புதன்", "வியாழன்", "வெள்ளி", "சனி"];
const MON = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const D = {
  long: (d) => `${WD[d.getDay()]}, ${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`,
  short: (d) => `${WD[d.getDay()].slice(0, 3)}, ${d.getDate()} ${MON[d.getMonth()].slice(0, 3)} ${d.getFullYear()}`,
  weekdayTamil: (d) => WD_TA[d.getDay()],
  monthName: (d) => MON[d.getMonth()],
  rel: (d) => { const n = Math.round((d - today()) / 864e5); return n === 0 ? "Today" : n === -1 ? "Yesterday" : n === 1 ? "Tomorrow" : null; },
};
const timeFmt = (ts) => { const d = new Date(ts); const h = d.getHours() % 12 || 12; return `${h}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`; };
const mmss = (msv) => { const s = Math.floor((msv || 0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const humanSize = (b) => b == null ? "" : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`;
function docKind(name, mime) {
  const ext = (name || "").includes(".") ? name.split(".").pop().toLowerCase() : ""; const m = mime || "";
  if (ext === "pdf" || m.includes("pdf")) return "PDF";
  if (["doc", "docx", "odt", "rtf"].includes(ext) || m.includes("word")) return "DOC";
  if (["xls", "xlsx", "csv", "ods"].includes(ext) || m.includes("sheet") || m.includes("excel")) return "XLS";
  if (["ppt", "pptx", "odp"].includes(ext) || m.includes("presentation") || m.includes("powerpoint")) return "PPT";
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext) || m.includes("zip") || m.includes("compressed")) return "ZIP";
  if (["txt", "md", "log"].includes(ext) || m.startsWith("text/")) return "TXT";
  if (m.startsWith("image/")) return "IMG"; if (m.startsWith("audio/")) return "AUD"; if (m.startsWith("video/")) return "VID";
  return ext.toUpperCase().slice(0, 4) || "FILE";
}
const BADGE = { PDF: "#C62828", DOC: "#1565C0", XLS: "#2E7D32", PPT: "#D84315", ZIP: "#6D4C41", TXT: "#546E7A" };
const TYPE_ICON = { VOICE: "mic", PHOTO: "photo_camera", LOCATION: "location_on", AUDIO: "graphic_eq", VIDEO: "videocam", DOCUMENT: "attach_file", TEXT: "edit_note" };
const TYPE_LABEL = { VOICE: "Dictated note", PHOTO: "Photo", LOCATION: "Location", AUDIO: "Voice message", VIDEO: "Video", DOCUMENT: "Document", TEXT: "Note" };
const SILENCE_PEAK = 1200;

// ---------- state (AppViewModel) ----------
const LS = localStorage;
const S = {
  profile: null,
  unlocked: sessionStorage.getItem("vd-unlocked") === "1",
  theme: LS.getItem("vd-theme") || "dark",
  sttLang: LS.getItem("vd-stt") || (LS.getItem("vd-lang") === "ta" ? "ta-IN" : "en-IN"),
  speakReplies: LS.getItem("vd-speak") !== "0",
  chat: [], busy: false,
  calMonth: null,
  askedLocation: sessionStorage.getItem("vd-asked-loc") === "1",
};
ai.model = LS.getItem("vd-model") || "openai/gpt-oss-120b";
ai.ownKey = LS.getItem("vd-groq-key") || "";
const lang2 = () => (S.sttLang === "ta-IN" ? "ta" : "en");
function setLang(l) { S.sttLang = l; LS.setItem("vd-stt", l); $$(".lang-toggle").forEach(paintLang); }
function applyTheme() {
  const dark = S.theme === "dark" || (S.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $('meta[name="theme-color"]').setAttribute("content", dark ? "#0E0B09" : "#FBF6EA");
}
window.vdSetTheme = (m) => changeTheme(m);
function changeTheme(m) { S.theme = m; LS.setItem("vd-theme", m); applyTheme(); }

// ---------- location (location/LocationHelper.kt) ----------
function currentPosition() {
  return new Promise((res) => {
    if (!navigator.geolocation) return res({ error: "Location isn't available in this browser." });
    navigator.geolocation.getCurrentPosition((p) => res({ p }), (e) => res({ error: e.code === 1
      ? "Location permission not granted. Allow location for this site and try again."
      : "Could not get a GPS fix. Turn on location services and try again outdoors." }), { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
  });
}
async function saveCurrentLocation(date, label, note) {
  const { p, error } = await currentPosition();
  if (!p) return { ok: false, error };
  const lat = p.coords.latitude, lng = p.coords.longitude;
  let address = null;
  try { const r = await fetch(`/api/geocode?lat=${lat}&lng=${lng}`); if (r.ok) address = (await r.json()).address; } catch {}
  address = address || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  const content = [label, note].filter(Boolean).join(" — ") || "Location";
  const id = await db.addEntry({ date, type: "LOCATION", content, lat, lng, address });
  changed();
  return { ok: true, id, date, address, lat, lng, accuracy_m: p.coords.accuracy, map: mapsUrl({ lat, lng }) };
}
async function vmSaveLocation(date, label) {
  toast("Getting your location…");
  const r = await saveCurrentLocation(date, label, null);
  toast(r.ok ? `Location saved: ${r.address}` : r.error || "Location failed");
}
const assistant = new Assistant({ saveLocation: saveCurrentLocation });

// db change notifications -> current screen refresh
let onChanged = null;
function changed() { onChanged?.(); }

// ---------- router ----------
function route() {
  const h = location.hash.replace(/^#\/?/, "");
  const [path, qs] = h.split("?");
  const [name, arg] = path.split("/");
  return { name: name || "home", arg: arg || "", q: new URLSearchParams(qs || "") };
}
let depth = 0;
const go = (path) => { depth++; location.hash = `#/${path}`; };
const back = () => { if (depth > 0) { depth--; history.back(); } else location.hash = "#/home"; };
window.addEventListener("hashchange", () => render());
document.addEventListener("click", (e) => { const g = e.target.closest("[data-go]"); if (g) { e.preventDefault(); go(g.dataset.go); } });

const TABS = [["home", "Home", "home"], ["camera", "Camera", "photo_camera"], ["voice", "Assistant", "mic"], ["search", "Search", "search"], ["settings", "Settings", "settings"]];
function bottomBar(active) {
  return `<nav class="bottombar"><div class="bar"><div class="tabs">${TABS.map(([r, label, icon]) => r === "voice" ? '<div style="flex:1"></div>'
    : `<button class="tab ${active === r ? "sel" : ""}" data-tab="${r}" aria-label="${label}"><span class="pill">${ms(icon, 22)}</span><span class="labelSmall">${label}</span></button>`).join("")}</div></div>
    <div class="fab-ring"><button class="fab" data-tab="voice" aria-label="Voice assistant">${ms("mic", 30)}</button></div></nav>`;
}
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-tab]"); if (!t) return;
  const r = t.dataset.tab; if (route().name === r && !route().arg) return;
  depth = 0; location.hash = `#/${r}`; // tab switches reset the back stack, like popUpTo(start)
});

// ---------- LangToggle + speech helpers ----------
const langToggle = () => `<div class="lang-toggle" role="group" aria-label="Speech language"><button data-l="ta-IN">தமிழ்</button><button data-l="en-IN">EN</button></div>`;
function paintLang(el) { $$("button", el).forEach((b) => b.classList.toggle("on", b.dataset.l === S.sttLang)); }
document.addEventListener("click", (e) => { const b = e.target.closest(".lang-toggle button[data-l]"); if (b) setLang(b.dataset.l); });
const mountLang = (root) => $$(".lang-toggle", root).forEach(paintLang);

let activeDictation = null;
/** One-shot speech-to-text like rememberSpeechToText(): result(text) when the user stops speaking. */
function listen(btn, onResult, onDone) {
  if (activeDictation?.active) { activeDictation.stop(); return; }
  const d = new Dictation({
    onUpdate: () => {},
    onState: (st, text) => {
      btn?.classList.toggle("mic-live", st === "listening"); btn?.classList.toggle("listening", st === "listening");
      if (st === "processing" && btn) btn.dataset.busy = "1";
      if (st === "idle") { if (btn) delete btn.dataset.busy; activeDictation = null; if (text) onResult(text.trim()); onDone?.(); }
    },
    onError: (m) => toast(m),
  });
  activeDictation = d;
  d.start(lang2());
}

// ---------- NoteComposer (ui/screens/Composer.kt) ----------
function composer({ id, placeholder, sendLabel = "Save", autoSendVoice = false, showCleanup = true, showLang = true, leading = "", onSend }) {
  const html = `<div class="composer" id="${id}">
    <div class="toprow ${showLang ? "" : "hidden"}">${showLang ? langToggle() : ""}<span class="grow"></span><span class="tidy"></span></div>
    <div class="main">${leading}
      <div class="input-pill"><textarea rows="1" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}"></textarea>
        <button class="pill-mic" aria-label="Speak">${ms("mic")}</button></div>
      <button class="send-btn" disabled aria-label="${sendLabel}">${ms("send", 20)}</button></div></div>`;
  const mount = (root) => {
    const el = $(`#${id}`, root), ta = $("textarea", el), send = $(".send-btn", el), tidy = $(".tidy", el), top = $(".toprow", el);
    let fromVoice = false, cleaning = false;
    const sync = () => {
      const has = ta.value.trim().length > 0;
      send.disabled = !has;
      ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 110) + "px";
      if (showCleanup) {
        tidy.innerHTML = has ? (cleaning ? '<span class="spinner"></span>' : `<button class="icon-btn" style="width:28px;height:28px" aria-label="AI clean-up">${ms("auto_awesome", 22, 'style="color:var(--primary)"')}</button>`) : "";
        top.classList.toggle("hidden", !showLang && !has);
      }
    };
    ta.addEventListener("input", sync);
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(pointer:fine)").matches) { e.preventDefault(); if (!send.disabled) send.click(); } });
    tidy.addEventListener("click", async (e) => {
      if (!e.target.closest("button")) return;
      if (!ai.hasKey) return toast("Add a Groq API key in Settings to use AI clean-up");
      cleaning = true; sync();
      try { const t = await aiCleanup(ta.value); if (t) ta.value = t; } catch (err) { toast(err.message || "AI clean-up failed"); }
      cleaning = false; sync();
    });
    $(".pill-mic", el).onclick = (e) => listen(e.currentTarget, (heard) => {
      if (autoSendVoice) onSend(heard, true);
      else { ta.value = ta.value.trim() ? `${ta.value.trim()} ${heard}` : heard; fromVoice = true; sync(); }
    });
    send.onclick = () => { const t = ta.value.trim(); if (!t) return; onSend(t, fromVoice); ta.value = ""; fromVoice = false; sync(); };
    mountLang(el); sync();
    return { focus: () => ta.focus(), el };
  };
  return { html, mount };
}

// ---------- PIN hashing + WebAuthn ----------
const bufHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hashPin = async (pin, salt) => bufHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${pin}:voice-diary`)));
const bioAvailable = async () => !!(window.PublicKeyCredential && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false)));
async function bioRegister() {
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)), rp: { name: "Voice Diary" },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: S.profile.name, displayName: S.profile.name },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" }, timeout: 60000 } });
  S.profile.credId = b64(cred.rawId); await db.kv.set("profile", S.profile);
}
async function bioVerify() {
  try {
    return !!(await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: "public-key", id: unb64(S.profile.credId) }], userVerification: "required", timeout: 60000 } }));
  } catch { return false; }
}

// ---- leather ornaments (SVG filigree) ----
const ORN_SVG = `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><path d="M3 61V16C3 8.8 8.8 3 16 3h45" stroke-width="1.6"/><path d="M9 61V20c0-6 5-11 11-11h41" stroke-width=".9"/><path d="M20 20c9 0 14 6 10 12s-12 3-10-3 8-7 11-3" stroke-width="1.3"/><path d="M36 9c4 6 9 6 14 3M9 36c6 4 6 9 3 14" stroke-width="1.1"/><path d="M3 3l7 0M3 3l0 7" stroke-width="2.2"/><circle cx="55" cy="9" r="1.7" fill="currentColor" stroke="none"/><circle cx="9" cy="55" r="1.7" fill="currentColor" stroke="none"/><path d="M14 14l3.2 3.2-3.2 3.2-3.2-3.2z" fill="currentColor" stroke="none"/></svg>`;
const ORN = ["tl", "tr", "bl", "br"].map((c) => `<span class="orn ${c}">${ORN_SVG}</span>`).join("");
const CREST = `<svg viewBox="0 0 120 120" aria-hidden="true"><defs><linearGradient id="gg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F3DC9C"/><stop offset=".5" stop-color="#C9A24B"/><stop offset="1" stop-color="#8C6A26"/></linearGradient>
<radialGradient id="gd" cx=".35" cy=".28" r=".9"><stop offset="0" stop-color="#3A2719"/><stop offset="1" stop-color="#14100C"/></radialGradient>
<filter id="emb" x="-10%" y="-10%" width="120%" height="120%"><feDropShadow dx="0" dy="1.2" stdDeviation=".6" flood-color="#000" flood-opacity=".8"/></filter></defs>
<circle cx="60" cy="60" r="57" fill="url(#gg)"/><circle cx="60" cy="60" r="52" fill="url(#gd)" stroke="#F3DC9C" stroke-width="1"/>
<circle cx="60" cy="60" r="46" fill="none" stroke="url(#gg)" stroke-width="1" stroke-dasharray="2.5 3.2"/>
<g filter="url(#emb)"><text x="60" y="73" text-anchor="middle" font-family="Playfair Display, Georgia, serif" font-weight="700" font-size="42" fill="url(#gg)">VD</text></g>
<path d="M38 82c7 5 37 5 44 0" fill="none" stroke="url(#gg)" stroke-width="1.6" stroke-linecap="round"/><path d="M51 28h18M55 24h10" stroke="url(#gg)" stroke-width="1.4" stroke-linecap="round"/><path d="M60 19l2.4 3.6L60 26l-2.4-3.4z" fill="url(#gg)"/></svg>`;
const FLOURISH = `<svg class="lock-flourish" viewBox="0 0 150 14" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><path d="M2 7h54M94 7h54" stroke-width="1"/><path d="M60 7c4-6 8-6 15 0 7-6 11-6 15 0-4 6-8 6-15 0-7 6-11 6-15 0z" stroke-width="1.2"/><circle cx="75" cy="7" r="1.8" fill="currentColor" stroke="none"/></svg>`;

// ---------- LockScreen.kt ----------
const pinDots = (n, err) => `<div class="pin-dots ${err ? "err" : ""}">${[0, 1, 2, 3].map((i) => `<i class="${i < n ? "on" : ""}"></i>`).join("")}</div>`;
const pinPad = (bio, enabled = true) => `<div class="pinpad">${[[1, 2, 3], [4, 5, 6], [7, 8, 9]].map((r) => `<div class="r">${r.map((d) => `<button class="key" data-k="${d}" ${enabled ? "" : "disabled"}>${d}</button>`).join("")}</div>`).join("")}
  <div class="r">${bio ? `<button class="key icon" data-k="bio" aria-label="Use fingerprint">${ms("fingerprint", 28)}</button>` : '<span class="key blank"></span>'}
  <button class="key" data-k="0" ${enabled ? "" : "disabled"}>0</button><button class="key icon" data-k="del" aria-label="Delete">${ms("backspace", 28)}</button></div></div>`;
function renderLock() {
  onChanged = null;
  const app = $("#app");
  const st = { step: 0, name: "", pin1: "", pin2: "", pin: "", error: null, fails: 0, lockedUntil: 0 };
  const setup = !S.profile;
  const frame = (inner) => `<div class="lock"><div class="lock-inner">${ORN}<div class="lock-logo">${CREST}</div><div style="height:18px"></div>
    <div class="headlineMedium ink lock-title">Voice Diary</div>${FLOURISH}<div class="bodyMedium pencil">Your private page, every day</div><div style="height:28px"></div>${inner}</div></div>`;
  const draw = (shake) => {
    if (setup && st.step === 0) {
      app.innerHTML = frame(`<div class="titleMedium ink">Welcome! Let's lock your diary.</div><div style="height:16px"></div>
        <div class="otf" style="width:100%;--otf-r:16px"><input id="nm" type="text" placeholder=" " autocomplete="name" maxlength="40" value="${esc(st.name)}"><label for="nm">Your name / உங்கள் பெயர்</label></div>
        ${st.error ? `<div class="bodyMedium danger" style="padding-top:8px;align-self:flex-start">${esc(st.error)}</div>` : ""}<div style="height:20px"></div>
        <button class="btn btn-filled wide-btn" id="cont">Continue</button>
        <div class="bodySmall pencil" style="padding-top:16px">You can also unlock with your fingerprint next time (if your phone has one enrolled).</div>`);
      const nm = $("#nm"); nm.focus();
      nm.oninput = () => { st.name = nm.value; if (st.error) { st.error = null; } };
      const cont = () => { st.name = nm.value; if (!st.name.trim()) { st.error = "Please enter your name"; draw(); } else { st.step = 1; st.error = null; draw(); } };
      $("#cont").onclick = cont; nm.onkeydown = (e) => e.key === "Enter" && cont();
      return;
    }
    if (setup) {
      const first = st.step === 1;
      app.innerHTML = frame(`<div class="titleMedium ink">${first ? "Choose a 4-digit PIN" : "Enter the PIN again"}</div>
        ${pinDots((first ? st.pin1 : st.pin2).length, !!st.error)}<div class="bodySmall danger" style="min-height:18px">${esc(st.error || " ")}</div><div style="height:8px"></div>
        ${pinPad(false)}<button class="btn btn-text" id="bk" style="margin-top:8px">Back</button>`);
      $("#bk").onclick = () => { Object.assign(st, { step: 0, pin1: "", pin2: "", error: null }); draw(); };
    } else {
      const waiting = Date.now() < st.lockedUntil;
      app.innerHTML = frame(`<div class="titleLarge ink">Welcome back, ${esc(S.profile.name)}</div>
        <div class="bodyMedium pencil">${waiting ? `Wait ${Math.floor((st.lockedUntil - Date.now()) / 1000) + 1}s` : "Enter PIN"}</div>
        ${pinDots(st.pin.length, !!st.error)}<div class="bodySmall danger" style="min-height:18px">${esc(st.error || " ")}</div><div style="height:8px"></div>${pinPad(!!S.profile.credId, !waiting)}`);
    }
    if (shake) $(".pin-dots").classList.add("shake");
    $(".pinpad").onclick = (e) => { const b = e.target.closest("[data-k]"); if (b && !b.disabled) key(b.dataset.k); };
  };
  const key = async (k) => {
    if (k === "bio") { if (await bioVerify()) unlock(); return; }
    if (setup) {
      const first = st.step === 1, cur = first ? "pin1" : "pin2";
      st.error = null;
      if (k === "del") st[cur] = st[cur].slice(0, -1); else if (st[cur].length < 4) st[cur] += k;
      if (first && st.pin1.length === 4) st.step = 2;
      else if (!first && st.pin2.length === 4) {
        if (!/^\d{4}$/.test(st.pin1)) { Object.assign(st, { error: "PIN must be exactly 4 digits", pin1: "", pin2: "", step: 1 }); return draw(true); }
        if (st.pin1 !== st.pin2) { Object.assign(st, { error: "PINs don't match — try again", pin1: "", pin2: "", step: 1 }); return draw(true); }
        const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
        S.profile = { name: st.name.trim(), salt, pinHash: await hashPin(st.pin1, salt), createdAt: Date.now() };
        await db.kv.set("profile", S.profile);
        navigator.storage?.persist?.();
        unlock();
        // Like the app's BiometricPrompt: offer fingerprint unlock for next time when the device supports it.
        if (await bioAvailable()) bioRegister().catch(() => {});
        return;
      }
      return draw();
    }
    if (Date.now() < st.lockedUntil) return;
    st.error = null;
    if (k === "del") { st.pin = st.pin.slice(0, -1); return draw(); }
    if (st.pin.length >= 4) return;
    st.pin += k; draw();
    if (st.pin.length === 4) {
      if ((await hashPin(st.pin, S.profile.salt)) === S.profile.pinHash) return unlock();
      st.fails++; st.pin = "";
      if (st.fails % 5 === 0) {
        st.lockedUntil = Date.now() + 30000; st.error = "Too many wrong PINs. Wait 30 seconds.";
        const t = setInterval(() => { if (!$(".pinpad")) return clearInterval(t); draw(); if (Date.now() >= st.lockedUntil) clearInterval(t); }, 500);
      } else st.error = `Wrong PIN (${5 - (st.fails % 5)} tries left)`;
      draw(true);
    }
  };
  const onKey = (e) => {
    if (!$(".pinpad")) { if (!$(".lock")) document.removeEventListener("keydown", onKey); return; }
    if (/^\d$/.test(e.key)) key(e.key); else if (e.key === "Backspace") key("del");
  };
  document.addEventListener("keydown", onKey);
  draw();
  if (!setup && S.profile.credId) setTimeout(() => key("bio"), 300); // LaunchedEffect(Unit) { showBiometric() }
}
function unlock() { S.unlocked = true; sessionStorage.setItem("vd-unlocked", "1"); render(); }
function lockNow() { S.unlocked = false; sessionStorage.removeItem("vd-unlocked"); stopSpeaking(); render(); }
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => { if (document.hidden) hiddenAt = Date.now(); else if (S.unlocked && hiddenAt && Date.now() - hiddenAt > 5 * 60000) lockNow(); });

// ---------- MonthCalendar (HomeScreen.kt) ----------
function monthCalendar(month, marked, selected) {
  const y = month.getFullYear(), m = month.getMonth(), len = new Date(y, m + 1, 0).getDate();
  const lead = (new Date(y, m, 1).getDay() + 6) % 7, rows = Math.ceil((lead + len) / 7), t = todayIso();
  let cells = "";
  for (let i = 0; i < rows * 7; i++) {
    const idx = i - lead;
    if (idx < 0 || idx >= len) { cells += '<div class="cal-cell"></div>'; continue; }
    const k = iso(new Date(y, m, idx + 1)), has = marked.has(k);
    cells += `<div class="cal-cell"><button class="cal-day ${k === t ? "today" : ""} ${k === selected && k !== t ? "sel" : ""} ${has ? "has" : ""}" data-pick="${k}" aria-label="${k}">
      <span class="bodyMedium" style="font-weight:inherit">${idx + 1}</span><span class="dot"></span></button></div>`;
  }
  return `<div class="cal-head"><button class="icon-btn" data-cal="-1" aria-label="Previous month">${ms("chevron_left")}</button>
    <div class="t titleMedium ink" data-cal="0">${MON[m]} ${y}</div><button class="icon-btn" data-cal="1" aria-label="Next month">${ms("chevron_right")}</button></div>
    <div class="cal-dow">${["M", "T", "W", "T", "F", "S", "S"].map((l) => `<div class="labelMedium">${l}</div>`).join("")}</div>
    <div class="cal-row">${cells}</div>`;
}
function bindCalendar(el, getMonth, setMonth, marked, onPick, selected) {
  const draw = () => { el.innerHTML = monthCalendar(getMonth(), marked, selected?.()); };
  el.onclick = (e) => {
    const c = e.target.closest("[data-cal]"), p = e.target.closest("[data-pick]");
    if (c) { const v = +c.dataset.cal, mo = getMonth(); setMonth(v === 0 ? new Date(today().getFullYear(), today().getMonth(), 1) : new Date(mo.getFullYear(), mo.getMonth() + v, 1)); draw(); }
    if (p) onPick(p.dataset.pick, draw);
  };
  draw();
}
/** Material DatePickerDialog equivalent built from the same month grid. */
function datePicker(initialIso, confirmLabel, onConfirm) {
  let sel = initialIso || todayIso(); const d0 = fromIso(sel);
  let month = new Date(d0.getFullYear(), d0.getMonth(), 1);
  const dlg = alertDialog({ body: `<div class="dp-head"><div class="labelLarge pencil">Select date</div><div class="headlineSmall ink" id="dpH" style="margin-top:20px"></div></div><div id="dpCal"></div>`,
    buttons: [{ label: "Cancel", onClick: (c) => c() }, { label: confirmLabel, onClick: (c) => { c(); onConfirm(sel); } }] });
  const head = () => { $("#dpH", dlg.el).textContent = D.short(fromIso(sel)).replace(/ \d{4}$/, ""); };
  bindCalendar($("#dpCal", dlg.el), () => month, (m) => { month = m; }, new Set(), (k, redraw) => { sel = k; head(); redraw(); }, () => sel);
  head();
}

// ---------- HomeScreen.kt ----------
const greeting = () => { const h = new Date().getHours(); return h >= 4 && h <= 11 ? "Good morning" : h >= 12 && h <= 16 ? "Good afternoon" : "Good evening"; };
async function renderHome() {
  const app = $("#app");
  if (!S.calMonth) S.calMonth = new Date(today().getFullYear(), today().getMonth(), 1);
  app.innerHTML = `<div class="screen"><div class="scroll" id="homeScroll"></div>${bottomBar("home")}</div>`;
  const sc = $("#homeScroll");
  const draw = async () => {
    const sums = await db.summaries();
    if (!sc.isConnected) return;
    const marked = new Set(sums.map((s) => s.date));
    const top = sc.scrollTop;
    sc.innerHTML = `
      <div class="home-head"><div class="grow"><div class="labelMedium pencil">${D.long(today())}</div>
        <div class="headlineMedium ink pre">${S.profile.name ? `${greeting()},\n${esc(S.profile.name)}` : "My Diary"}</div></div>
        <button class="today-pill" data-go="day/${todayIso()}">${ms("menu_book", 18)}<span class="labelLarge">Today</span></button></div>
      <div class="soft-card cal-card"><div class="inner" id="cal"></div></div>
      <div class="titleMedium ink" style="padding:12px 20px 6px">Recent pages${sums.length ? ` · ${sums.length}` : ""}</div>
      ${sums.length ? "" : emptyHint("Your diary is empty. Tap a date, use the mic button, or take a photo to write your first page.")}
      ${sums.map((s) => { const d = fromIso(s.date); return `<div class="soft-card click" style="margin:6px 16px" data-go="day/${s.date}"><div class="row" style="padding:14px">
        <div class="day-badge"><b>${d.getDate()}</b><span>${MON[d.getMonth()].slice(0, 3).toUpperCase()}</span></div>
        <div class="grow" style="margin-left:14px"><div class="titleSmall ink ell">${D.rel(d) ? D.rel(d) + " · " : ""}${WD[d.getDay()]} · ${D.weekdayTamil(d)}</div>
          <div class="bodyMedium pencil clamp2">${esc(s.preview ?? "Media only")}</div>
          <div class="row labelSmall" style="padding-top:6px;gap:10px"><span class="maroon">${s.count} entr${s.count === 1 ? "y" : "ies"}</span>
            ${s.photos ? `<span class="pencil">📷 ${s.photos}</span>` : ""}${s.locations ? `<span class="pencil">📍 ${s.locations}</span>` : ""}${s.files ? `<span class="pencil">📎 ${s.files}</span>` : ""}</div></div>
        ${ms("chevron_right", 24, 'style="color:var(--pencil)"')}</div></div>`; }).join("")}
      <div style="height:24px"></div>`;
    bindCalendar($("#cal", sc), () => S.calMonth, (m) => { S.calMonth = m; }, marked, (k) => go(`day/${k}`));
    sc.scrollTop = top;
  };
  onChanged = draw;
  await draw();
}

// ---------- entry cards (ui/components/EntryCard.kt + MediaViews.kt) ----------
const urlCache = new Map();
const blobUrl = (e, key = "blob") => { const k = `${e.id}:${key}:${e.updatedAt}`; if (!urlCache.has(k)) urlCache.set(k, URL.createObjectURL(e[key])); return urlCache.get(k); };
const clearUrls = () => { urlCache.forEach((u) => URL.revokeObjectURL(u)); urlCache.clear(); };
const mapTile = () => `<div class="map-tile"><svg width="72" height="72" viewBox="0 0 72 72" aria-hidden="true">
  <line x1="0" y1="25.2" x2="72" y2="44.6" stroke="var(--paper)" stroke-width="3.4"/><line x1="21.6" y1="0" x2="39.6" y2="72" stroke="var(--paper)" stroke-width="2.6"/>
  <line x1="0" y1="61.2" x2="72" y2="56.2" stroke="var(--paper)" stroke-width="1.9"/></svg>${ms("location_on", 34)}</div>`;
const caption = (t) => (t ? `<div class="bodyLarge ink caption pre">${esc(t)}</div>` : "");
function entryCard(e) {
  let body = "";
  switch (e.type) {
    case "PHOTO": body = (e.blob ? `<img class="entry-photo" data-photo="${e.id}" src="${blobUrl(e)}" alt="${esc(e.content)}" loading="lazy">` : "") + caption(e.content); break;
    case "AUDIO": body = `<div class="media-box audio-box"><div class="audio-player" data-audio="${e.id}">
        <button class="play" aria-label="Play">${ms("play_arrow")}</button><input class="slider" type="range" min="0" max="1000" value="0" aria-label="Seek">
        <span class="time">0:00 / ${mmss(e.durationMs)}</span></div></div>` + caption(e.content) +
      (e.transcript && e.transcript !== e.content ? `<div class="bodyMedium pencil transcript pre">“${esc(e.transcript)}”</div>` : ""); break;
    case "VIDEO": body = `<div class="video-box" data-video="${e.id}">${e.thumb ? `<img src="${blobUrl(e, "thumb")}" alt="">` : ""}
        <div class="play">${ms("play_arrow", 32)}</div><span class="dur">${mmss(e.durationMs)}</span></div>` + caption(e.content); break;
    case "DOCUMENT": { const k = docKind(e.fileName, e.mimeType); body = `<div class="media-box doc-row" data-doc="${e.id}">
        <div class="file-badge" style="background:${BADGE[k] || "var(--ink)"}"><i></i><span ${!BADGE[k] ? 'style="color:var(--paper)"' : ""}>${k}</span></div>
        <div class="grow"><div class="titleSmall ink clamp2" style="word-break:break-word">${esc(e.fileName || "Document")}</div><div class="labelSmall pencil">${humanSize(e.fileSize)} · tap to open</div></div></div>` + caption(e.content); break; }
    case "LOCATION": { const u = mapsUrl(e); body = `<div class="media-box loc-row">${mapTile()}<div class="grow"><div class="titleSmall ink">${esc(e.content || "Location")}</div>
        ${e.address ? `<div class="bodySmall pencil clamp3">${esc(e.address)}</div>` : ""}
        ${u ? `<a class="maps-chip" href="${u}" target="_blank" rel="noopener">${ms("map", 14)}<span class="labelMedium">Open in Maps</span></a>` : ""}</div></div>`; break; }
    default: body = `<div class="bodyLarge ink pre">${esc(e.content)}</div>`;
  }
  return `<div class="soft-card entry" data-id="${e.id}"><div class="inner"><div class="hdr">${iconTile(TYPE_ICON[e.type] || "edit_note", 28)}
    <span class="labelMedium maroon">${TYPE_LABEL[e.type] || "Note"}</span><span class="grow"></span><span class="labelSmall pencil">${timeFmt(e.createdAt)}</span></div>
    <div style="height:10px"></div>${body}</div></div>`;
}

// Entry interactions: tap = edit, long-press / right-click = delete; inline media controls.
const players = new Map();
function bindEntries(root, getEntry) {
  let pressT = null, longFired = false, startXY = null;
  root.addEventListener("pointerdown", (ev) => {
    const card = ev.target.closest(".entry"); if (!card || ev.target.closest(".audio-player, a")) return;
    longFired = false; startXY = [ev.clientX, ev.clientY];
    pressT = setTimeout(async () => { longFired = true; navigator.vibrate?.(20); deleteDialog(await getEntry(+card.dataset.id)); }, 500);
  });
  const cancel = (ev) => { if (pressT && (!startXY || ev.type !== "pointermove" || Math.hypot(ev.clientX - startXY[0], ev.clientY - startXY[1]) > 10)) { clearTimeout(pressT); pressT = null; } };
  ["pointerup", "pointercancel", "pointerleave", "pointermove"].forEach((t) => root.addEventListener(t, cancel));
  root.addEventListener("contextmenu", async (ev) => { const card = ev.target.closest(".entry"); if (!card) return; ev.preventDefault(); if (!longFired) deleteDialog(await getEntry(+card.dataset.id)); });
  root.addEventListener("click", async (ev) => {
    if (longFired) { longFired = false; ev.preventDefault(); return; }
    const card = ev.target.closest(".entry"); if (!card) return;
    if (ev.target.closest("a")) return;
    const e = await getEntry(+card.dataset.id); if (!e) return;
    const ap = ev.target.closest(".audio-player");
    if (ap) { if (ev.target.closest(".play")) togglePlay(ap, e); return; }
    if (ev.target.closest("[data-photo]")) return void viewer(`<img src="${blobUrl(e)}" alt="">`);
    if (ev.target.closest("[data-video]")) return void viewer(`<video src="${blobUrl(e)}" controls autoplay playsinline></video>`);
    if (ev.target.closest("[data-doc]")) return openDoc(e);
    editDialog(e);
  });
  root.addEventListener("input", (ev) => {
    const sl = ev.target.closest(".slider"); if (!sl) return;
    const ap = sl.closest(".audio-player"); const p = players.get(ap.dataset.audio);
    sl.style.setProperty("--p", `${sl.value / 10}%`);
    if (p && isFinite(p.duration)) p.currentTime = (sl.value / 1000) * p.duration;
  });
}
function togglePlay(ap, e) {
  let a = players.get(String(e.id));
  if (!a) {
    a = new Audio(blobUrl(e)); players.set(String(e.id), a);
    const tick = () => {
      const el = document.querySelector(`.audio-player[data-audio="${e.id}"]`); if (!el) return;
      const dur = isFinite(a.duration) && a.duration > 0 ? a.duration * 1000 : e.durationMs || 0;
      const sl = $(".slider", el); const v = dur ? Math.round((a.currentTime * 1000 / dur) * 1000) : 0;
      sl.value = v; sl.style.setProperty("--p", `${v / 10}%`);
      $(".time", el).textContent = `${mmss(a.currentTime * 1000)} / ${mmss(dur)}`;
      $(".play", el).innerHTML = ms(a.paused ? "play_arrow" : "pause");
    };
    a.addEventListener("timeupdate", tick); a.addEventListener("play", tick); a.addEventListener("pause", tick);
    a.addEventListener("ended", () => { a.currentTime = 0; tick(); });
  }
  if (a.paused) { players.forEach((o) => o !== a && o.pause()); a.play().catch(() => toast("Couldn't play this recording")); } else a.pause();
}
const stopPlayers = () => { players.forEach((a) => a.pause()); players.clear(); };
function openDoc(e) {
  if (!e.blob) return toast("No app can open this file");
  const u = blobUrl(e); const viewable = /pdf|^text\/|^image\/|^video\/|^audio\//.test(e.mimeType || "");
  if (viewable) { const w = window.open(u, "_blank", "noopener"); if (w) return; }
  const a = document.createElement("a"); a.href = u; a.download = e.fileName || "document"; document.body.appendChild(a); a.click(); a.remove();
}

// ---------- dialogs from DayScreen.kt ----------
function editDialog(e) {
  const title = e.type === "PHOTO" ? "Photo caption" : e.type === "LOCATION" ? "Place label" : "Edit note";
  const dlg = alertDialog({ title, body: `<div class="otf"><textarea id="edT" placeholder=" " rows="3" style="min-height:96px">${esc(e.content)}</textarea></div>
    <div class="row" style="padding-top:8px">${langToggle()}<span class="grow"></span><button class="btn btn-text" id="edTidy">✨ AI tidy</button><button class="mic-btn" id="edMic" aria-label="Speak">${ms("mic", 22)}</button></div>`,
    buttons: [{ label: "Delete", cls: "danger", onClick: (c) => { c(); deleteDialog(e); } }, { label: "Cancel", onClick: (c) => c() },
      { label: "Save", onClick: async (c) => { await db.updateEntry(e.id, { content: $("#edT", dlg.el).value }); c(); changed(); } }] });
  mountLang(dlg.el);
  const ta = $("#edT", dlg.el);
  $("#edMic", dlg.el).onclick = (ev) => listen(ev.currentTarget, (heard) => { ta.value = ta.value.trim() ? `${ta.value} ${heard}` : heard; });
  $("#edTidy", dlg.el).onclick = async () => {
    if (!ai.hasKey) return toast("Add a Groq API key in Settings to use AI clean-up");
    try { const t = await aiCleanup(ta.value); if (t) ta.value = t; } catch (err) { toast(err.message || "AI clean-up failed"); }
  };
}
function deleteDialog(e) {
  if (!e) return;
  alertDialog({ title: "Tear out this entry?", body: esc((e.content || "").slice(0, 120) || e.type.toLowerCase()),
    buttons: [{ label: "Keep", onClick: (c) => c() }, { label: "Delete", cls: "danger", onClick: async (c) => { c(); await db.deleteEntry(e.id); changed(); } }] });
}

// ---------- attach flows (ui/screens/Attachments.kt) ----------
function mediaMeta(blob, kind) {
  return new Promise((res) => {
    const el = document.createElement(kind === "VIDEO" ? "video" : "audio");
    const u = URL.createObjectURL(blob); let done = false;
    const finish = (out) => { if (done) return; done = true; URL.revokeObjectURL(u); res(out); };
    setTimeout(() => finish({}), 8000);
    el.preload = "metadata"; el.muted = true; el.playsInline = true; el.src = u;
    el.onerror = () => finish({});
    el.onloadedmetadata = () => {
      const durationMs = isFinite(el.duration) ? Math.round(el.duration * 1000) : null;
      if (kind !== "VIDEO") return finish({ durationMs });
      el.onseeked = () => {
        try {
          const c = document.createElement("canvas"); const w = 480; c.width = w; c.height = Math.round(w * (el.videoHeight || 270) / (el.videoWidth || 480));
          c.getContext("2d").drawImage(el, 0, 0, c.width, c.height);
          c.toBlob((thumb) => finish({ durationMs, thumb }), "image/jpeg", 0.8);
        } catch { finish({ durationMs }); }
      };
      el.currentTime = Math.min(0.5, (el.duration || 1) / 2);
    };
  });
}
async function importAttachment(date, file, kind, toastMsg) {
  try {
    let type = kind;
    if (kind === "DOCUMENT" && file.type.startsWith("image/")) type = "PHOTO";
    else if (kind === "DOCUMENT" && file.type.startsWith("video/")) type = "VIDEO";
    else if (kind === "DOCUMENT" && file.type.startsWith("audio/")) type = "AUDIO";
    const meta = type === "VIDEO" || type === "AUDIO" ? await mediaMeta(file, type) : {};
    await db.addEntry({ date, type, content: "", blob: file, mimeType: file.type || "application/octet-stream", fileName: file.name || `${type.toLowerCase()}-${Date.now()}`,
      fileSize: file.size, durationMs: meta.durationMs ?? null, thumb: meta.thumb || null });
    toast(toastMsg || `Attached ${file.name}`); changed();
  } catch (e) { toast(`Could not attach: ${e.message}`); }
}
function filePicker(accept, capture, onFile) {
  const inp = document.createElement("input"); inp.type = "file"; inp.accept = accept; if (capture) inp.setAttribute("capture", capture);
  inp.style.display = "none"; document.body.appendChild(inp);
  inp.onchange = () => { const f = inp.files?.[0]; inp.remove(); if (f) onFile(f); };
  inp.click();
}
const attach = {
  recordAudio: (d) => recorderDialog(d),
  recordVideo: (d) => filePicker("video/*", "environment", (f) => f.size ? importAttachment(d, f, "VIDEO", "Video saved") : toast("No video recorded")),
  pickVideo: (d) => filePicker("video/*", null, (f) => importAttachment(d, f, "VIDEO")),
  pickPhoto: (d) => filePicker("image/*", null, (f) => importAttachment(d, f, "PHOTO")),
  pickDocument: (d) => filePicker("*/*", null, (f) => importAttachment(d, f, "DOCUMENT")),
  saveLocation: (d) => vmSaveLocation(d, null),
  /** Assistant PageAction. Pickers need a fresh tap in a browser, so those show a one-tap prompt first. */
  run(action, d) {
    const gesture = { video: ["Record video", "Tap to open the camera and record.", "recordVideo"], document: ["Attach a document", "Tap to choose a file.", "pickDocument"],
      photo_gallery: ["Add photos", "Tap to choose a photo.", "pickPhoto"] }[action];
    if (action === "voice") return this.recordAudio(d);
    if (action === "location") return this.saveLocation(d);
    if (gesture) alertDialog({ title: gesture[0], body: gesture[1], buttons: [{ label: "Cancel", onClick: (c) => c() }, { label: "Open", onClick: (c) => { c(); this[gesture[2]](d); } }] });
  },
};
async function recorderDialog(date) {
  const rec = new AudioRecorder();
  let error = null;
  try { await rec.start(); } catch (e) { error = e.name === "NotAllowedError" ? null : `Could not start recording: ${e.message}`; if (!error) return toast("Microphone permission is needed to record voice messages"); }
  const ta = S.sttLang === "ta-IN";
  const dlg = alertDialog({ dismissable: false, title: ta ? "குரல் பதிவு" : "Voice message",
    body: error ? `<div class="danger">${esc(error)}</div>` : `<div class="col" style="align-items:center"><div style="height:96px;display:flex;align-items:center"><div class="rec-dot" id="recDot" style="width:64px;height:64px">${ms("mic")}</div></div>
      <div id="recT" class="ink" style="font-size:28px;line-height:36px;margin-top:10px">0:00</div>
      <div class="bodySmall ink" style="text-align:center">Recording… saved to ${date}${ai.hasKey ? " and transcribed with Groq Whisper" : ""}</div></div>`,
    buttons: [{ label: "Cancel", onClick: (c) => { clearInterval(t); rec.cancel(); c(); } },
      { label: `${ms("stop", 18)} Stop & save`, onClick: async (c) => { clearInterval(t); c(); const out = await rec.stop();
        if (!out || out.durationMs < 600 || out.blob.size < 500) return toast("Recording too short");
        saveAudio(date, out, rec.peak); } }] });
  const t = setInterval(() => {
    const tm = $("#recT", dlg.el), dot = $("#recDot", dlg.el); if (!tm) return clearInterval(t);
    tm.textContent = mmss(rec.elapsed);
    const sc = 1 + (Math.min(rec.level || 0, 20000) / 20000) * 0.5; dot.style.width = dot.style.height = `${64 * sc}px`;
  }, 150);
}
async function saveAudio(date, out, peak) {
  const meta = await mediaMeta(out.blob, "AUDIO");
  const dur = meta.durationMs || out.durationMs;
  const ext = out.mime.includes("mp4") ? "m4a" : out.mime.includes("ogg") ? "ogg" : "webm";
  const id = await db.addEntry({ date, type: "AUDIO", content: "", blob: out.blob, mimeType: out.mime, fileName: `VOICE_${date}_${Date.now()}.${ext}`, fileSize: out.blob.size, durationMs: dur });
  toast(`Voice message saved (${mmss(dur)})`); changed();
  // Whisper invents text ("Thank you.") for silent clips, so only transcribe if something was heard.
  if (peak >= SILENCE_PEAK) transcribe(id, out.blob); else if (ai.hasKey) toast("Recording was silent, so it wasn't transcribed");
}
async function transcribe(id, blob) {
  if (!ai.hasKey) return;
  try {
    const text = await transcribeBlob(blob, lang2());
    if (text.trim()) { const e = await db.getEntry(id); await db.updateEntry(id, { transcript: text, content: e?.content || text }); toast(`Transcribed: ${text.slice(0, 60)}`); changed(); }
  } catch (e) { toast(`Transcription failed (audio is saved): ${e.message}`); }
}
function attachMenu(date, openCamera, focusText) {
  const items = [["Voice", "mic", () => attach.recordAudio(date)], ["Record video", "videocam", () => attach.recordVideo(date)], ["Video library", "video_library", () => attach.pickVideo(date)],
    ["Camera", "photo_camera", openCamera], ["Photos", "photo_library", () => attach.pickPhoto(date)], ["Document", "attach_file", () => attach.pickDocument(date)],
    ["Location", "my_location", () => attach.saveLocation(date)], ["Text", "notes", focusText]];
  const sh = bottomSheet(`<div class="titleMedium ink">Add to this page</div><div class="attach-grid">${items.map(([l, ic], i) =>
    `<button class="attach-item" data-i="${i}">${iconTile(ic, 56)}<span class="labelMedium">${l}</span></button>`).join("")}</div>`);
  $(".attach-grid", sh.el).onclick = (e) => { const b = e.target.closest("[data-i]"); if (b) { sh.close(); items[+b.dataset.i][2](); } };
}

// ---------- DayScreen.kt (HorizontalPager of every date) ----------
async function renderDay(startIso, initialAction) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso)) startIso = todayIso();
  let current = startIso;
  const app = $("#app");
  const comp = composer({ id: "dayComp", placeholder: "Write or speak… / எழுதுங்கள்…",
    leading: `<button class="plus-btn" id="plus" aria-label="Add to this page">${ms("add")}</button>`,
    onSend: async (t, voice) => { await db.addEntry({ date: current, type: voice ? "VOICE" : "TEXT", content: t.trim() }); changed(); } });
  app.innerHTML = `<div class="screen">
    <div class="day-top"><button class="icon-btn" id="dBack" aria-label="Back">${ms("arrow_back")}</button>
      <div class="grow"><div class="titleMedium ink" id="dTitle"></div><div class="labelMedium pencil" id="dSub"></div></div>
      <button class="icon-btn maroon" id="dToday" aria-label="Go to today">${ms("today")}</button>
      <button class="icon-btn maroon" id="dPick" aria-label="Pick date">${ms("calendar_month")}</button></div>
    <div class="pager" id="pager"><span class="orn bl">${ORN_SVG}</span><span class="orn br">${ORN_SVG}</span></div>
    <div class="day-bottom"><div class="chips">
      <button class="quick-chip" id="qVoice">${ms("mic", 16)}<span class="labelMedium">Voice message</span></button>
      <button class="quick-chip" id="qPhoto">${ms("photo_camera", 16)}<span class="labelMedium">Photo</span></button>
      <button class="quick-chip" id="qLoc">${ms("my_location", 16)}<span class="labelMedium">Location</span></button>
      <button class="quick-chip" id="qAsk">${ms("auto_awesome", 16)}<span class="labelMedium">Ask AI</span></button></div>
      ${comp.html}</div></div>`;
  const c = comp.mount(app);
  const pager = $("#pager");
  const head = () => { const d = fromIso(current); $("#dTitle").textContent = D.rel(d) || String(d.getFullYear()); $("#dSub").textContent = D.short(d); };
  const pageHtml = async (k) => {
    const d = fromIso(k), entries = await db.byDate(k);
    const start = new Date(d.getFullYear(), 0, 1), doy = Math.round((d - start) / 864e5) + 1;
    const yearLen = new Date(d.getFullYear(), 1, 29).getMonth() === 1 ? 366 : 365;
    return `<div class="page-head"><span class="orn tl">${ORN_SVG}</span><span class="orn tr">${ORN_SVG}</span><div class="date-block"><b>${d.getDate()}</b><span>${MON[d.getMonth()].slice(0, 3).toUpperCase()}</span></div>
      <div><div class="titleMedium ink">${WD[d.getDay()]} · ${D.weekdayTamil(d)}</div><div class="bodyMedium pencil">${D.monthName(d)} ${d.getFullYear()}</div>
      <div class="labelSmall pencil">Day ${doy} · ${yearLen - doy} days left${entries.length ? ` · ${entries.length} entr${entries.length === 1 ? "y" : "ies"}` : ""}</div></div></div>
      ${entries.length ? "" : emptyHint("A blank page. Write, speak, snap a photo, attach a file or save your location.")}
      ${entries.map(entryCard).join("")}<div style="height:24px"></div>`;
  };
  let page = null;
  const show = async (k, dir = 0) => {
    current = k; head();
    if (route().name === "day") history.replaceState(null, "", `#/day/${k}`);
    const html = await pageHtml(k);
    if (!pager.isConnected || current !== k) return;
    const el = document.createElement("div"); el.className = "page"; el.innerHTML = html; el.style.touchAction = "pan-y";
    if (dir && page) {
      const old = page; old.style.transition = "transform .28s cubic-bezier(.2,0,0,1)"; old.style.transform = `translateX(${dir > 0 ? -100 : 100}%)`;
      el.style.transform = `translateX(${dir > 0 ? 100 : -100}%)`; pager.appendChild(el);
      requestAnimationFrame(() => { el.style.transition = "transform .28s cubic-bezier(.2,0,0,1)"; el.style.transform = "translateX(0)"; });
      setTimeout(() => old.remove(), 300);
    } else { page?.remove(); pager.appendChild(el); }
    page = el;
  };
  const refresh = async () => { if (!page) return; const top = page.scrollTop; page.innerHTML = await pageHtml(current); page.scrollTop = top; };
  bindEntries(pager, (id) => db.getEntry(id));
  // swipe between dates
  let sx = 0, sy = 0, dx = 0, drag = false, locked = null;
  pager.addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse" && e.button !== 0) return; sx = e.clientX; sy = e.clientY; dx = 0; drag = true; locked = null; });
  pager.addEventListener("pointermove", (e) => {
    if (!drag || !page) return;
    const mx = e.clientX - sx, my = e.clientY - sy;
    if (locked == null && Math.hypot(mx, my) > 8) locked = Math.abs(mx) > Math.abs(my) * 1.2 ? "x" : "y";
    if (locked !== "x") return;
    dx = mx; page.style.transition = "none"; page.style.transform = `translateX(${dx}px)`;
  });
  const end = () => {
    if (!drag) return; drag = false;
    if (locked !== "x" || !page) return;
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    pager.addEventListener("click", swallow, { capture: true, once: true }); setTimeout(() => pager.removeEventListener("click", swallow, { capture: true }), 400);
    const w = pager.clientWidth;
    if (Math.abs(dx) > Math.min(90, w * 0.22)) show(iso(addDays(fromIso(current), dx < 0 ? 1 : -1)), dx < 0 ? 1 : -1);
    else { page.style.transition = "transform .2s"; page.style.transform = "translateX(0)"; }
  };
  pager.addEventListener("pointerup", end); pager.addEventListener("pointercancel", end);
  const onKey = (e) => { if (!pager.isConnected) return document.removeEventListener("keydown", onKey);
    if (e.target.closest("textarea, input")) return;
    if (e.key === "ArrowRight") show(iso(addDays(fromIso(current), 1)), 1); if (e.key === "ArrowLeft") show(iso(addDays(fromIso(current), -1)), -1); };
  document.addEventListener("keydown", onKey);

  $("#dBack").onclick = back;
  $("#dToday").onclick = () => { const t = todayIso(); if (t !== current) show(t, t > current ? 1 : -1); };
  $("#dPick").onclick = () => datePicker(current, "Open page", (k) => show(k));
  $("#plus").onclick = () => attachMenu(current, () => go(`camera/${current}`), () => c.focus());
  $("#qVoice").onclick = () => attach.recordAudio(current);
  $("#qPhoto").onclick = () => go(`camera/${current}`);
  $("#qLoc").onclick = () => attach.saveLocation(current);
  $("#qAsk").onclick = () => go(`voice/${current}`);
  onChanged = refresh;
  await show(current);
  if (initialAction) attach.run(initialAction, startIso);
}

// ---------- CameraScreen.kt ----------
async function renderCamera(initialDate, initialCaption) {
  const app = $("#app");
  const st = { date: initialDate || todayIso(), pendingCaption: initialCaption || null, lastPhotoId: null, lastPhotoUrl: null, shooting: false, facing: "environment", stream: null };
  const comp = composer({ id: "camComp", placeholder: "Caption… / விளக்கம்…", showCleanup: true, onSend: async (t) => {
    if (st.lastPhotoId != null) { await db.updateEntry(st.lastPhotoId, { content: t }); toast(`Caption saved on ${st.date}`); }
    else { st.pendingCaption = t; toast("Caption will be attached to the next photo"); drawCaptionLabel(); }
  } });
  app.innerHTML = `<div class="screen cam">
    <div class="cam-top"><span class="bodyLarge" style="color:#fff">Saving to </span>
      <button class="assist-chip" id="camDate">${ms("calendar_month", 18)}<span class="labelLarge" id="camDateL"></span></button>
      <span class="grow"></span><button class="btn btn-text" id="camOpen" >Open page</button></div>
    <div class="viewfinder"><video id="vf" autoplay playsinline muted></video><div class="cam-msg hidden" id="camMsg"></div>
      <div class="shutter-row"><div style="width:56px;height:56px" id="thumbBox"></div>
        <button class="shutter" id="shutter" aria-label="Take photo"></button>
        <button class="icon-btn" id="flip" style="width:56px;height:56px;color:#fff" aria-label="Switch camera">${ms("cameraswitch")}</button></div></div>
    <div class="cam-card"><div class="labelMedium pencil" id="capLabel" style="padding:12px 16px 0"></div><div class="bodySmall ink" id="nextCap" style="padding:0 12px"></div>${comp.html}</div>
    ${bottomBar("camera")}</div>`;
  comp.mount(app);
  const vf = $("#vf"), msg = $("#camMsg");
  const drawDate = () => { const d = fromIso(st.date); $("#camDateL").textContent = (D.rel(d) ? `${D.rel(d)} · ` : "") + D.short(d); };
  const drawCaptionLabel = () => {
    $("#capLabel").textContent = st.lastPhotoId != null ? "Caption for the last photo (speak in தமிழ் or English):" : "Say/type a caption first, or after you take the photo:";
    $("#nextCap").textContent = st.lastPhotoId == null && st.pendingCaption ? `Next photo caption: ${st.pendingCaption}` : "";
  };
  const drawThumb = () => { $("#thumbBox").innerHTML = st.lastPhotoUrl ? `<img class="thumb" src="${st.lastPhotoUrl}" alt="Last photo" data-go="day/${st.date}">` : ""; };
  drawDate(); drawCaptionLabel();
  const stop = () => st.stream?.getTracks().forEach((t) => t.stop());
  const start = async () => {
    stop();
    try {
      st.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: st.facing }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
      if (!vf.isConnected) return stop();
      vf.srcObject = st.stream; msg.classList.add("hidden"); $("#shutter").disabled = false;
    } catch {
      st.stream = null; $("#shutter").disabled = true;
      msg.innerHTML = `<div class="bodyLarge">Camera permission is needed to take diary photos.</div><button class="btn btn-filled" id="allowCam">Allow camera</button>`;
      msg.classList.remove("hidden"); $("#allowCam").onclick = start;
    }
  };
  const savePhoto = async (blob) => {
    const id = await db.addEntry({ date: st.date, type: "PHOTO", content: st.pendingCaption || "", blob, mimeType: blob.type || "image/jpeg", fileName: `IMG_${st.date}_${Date.now()}.jpg`, fileSize: blob.size });
    if (st.lastPhotoUrl) URL.revokeObjectURL(st.lastPhotoUrl);
    st.lastPhotoId = id; st.lastPhotoUrl = URL.createObjectURL(blob);
    toast(st.pendingCaption ? "Photo saved with caption" : "Photo saved — speak or type a caption below");
    st.pendingCaption = null; drawThumb(); drawCaptionLabel();
  };
  $("#shutter").onclick = () => {
    if (!st.stream || st.shooting) return;
    st.shooting = true; $("#shutter").disabled = true;
    const cv = document.createElement("canvas"); cv.width = vf.videoWidth; cv.height = vf.videoHeight;
    cv.getContext("2d").drawImage(vf, 0, 0);
    cv.toBlob(async (b) => { if (b) await savePhoto(b); else toast("Capture failed"); st.shooting = false; $("#shutter").disabled = false; }, "image/jpeg", 0.92);
  };
  $("#flip").onclick = () => { st.facing = st.facing === "environment" ? "user" : "environment"; start(); };
  $("#camOpen").onclick = () => go(`day/${st.date}`);
  $("#camDate").onclick = () => datePicker(st.date, "Use this date", (k) => { st.date = k; st.lastPhotoId = null; st.lastPhotoUrl = null; drawDate(); drawThumb(); drawCaptionLabel(); });
  cleanupFns.push(stop);
  onChanged = null;
  start();
}

// ---------- VoiceScreen.kt ----------
const EXAMPLES = ["Save in today: met the client at 11, order confirmed", "நேற்று பக்கத்தில் சேமி: மதுரையில் மழை பெய்தது", "Save my current location as hotel", "இந்த இடத்தை சேமி",
  "What did I write last Monday?", "போன வெள்ளிக்கிழமை என்ன எழுதினேன்?", "Take a photo note for today", "Search diesel"];
let viewingDate = null, listening = false;
function runAction(a) {
  if (a.type === "open") go(`day/${a.date}`);
  else if (a.type === "camera") go(`camera/${a.date}${a.caption ? `?caption=${encodeURIComponent(a.caption)}` : ""}`);
  else if (a.type === "page") go(`day/${a.date}?action=${a.action}`);
}
async function ask(text, vDate) {
  if (!text.trim() || S.busy) return;
  S.chat.push({ fromUser: true, text }); S.busy = true; voiceRefresh?.();
  const reply = await assistant.ask(text, vDate);
  S.chat.push({ fromUser: false, text: reply.text, detail: reply.toolLog.join("\n") || null });
  S.busy = false; voiceRefresh?.(); changed();
  if (S.speakReplies) { const err = speak(reply.text); if (err) toast(err); }
  reply.actions.forEach(runAction);
}
let voiceRefresh = null;
function renderVoice(vDate) {
  viewingDate = vDate && /^\d{4}-\d{2}-\d{2}$/.test(vDate) ? vDate : null;
  const app = $("#app");
  const comp = composer({ id: "askComp", placeholder: "…or type a command", sendLabel: "Ask", showCleanup: false, showLang: false, autoSendVoice: true, onSend: (t) => ask(t, viewingDate) });
  app.innerHTML = `<div class="screen">
    <div class="row" style="padding:calc(16px + env(safe-area-inset-top)) 8px 8px 20px"><div class="grow"><div class="headlineMedium ink">Assistant</div>
      <div class="row"><span class="dot7" style="background:${ai.hasKey ? "var(--success)" : "var(--pencil)"}"></span>
      <span class="labelSmall pencil">&nbsp;&nbsp;${ai.hasKey ? `Groq · ${esc(ai.model.split("/").pop())}` : "Offline mode · add a Groq key in Settings"}</span></div></div>
      <button class="icon-btn" id="clr" aria-label="Clear conversation" style="color:var(--pencil)">${ms("delete_sweep")}</button></div>
    <div class="scroll" id="chat" style="padding:8px 16px"></div>
    ${viewingDate ? `<div class="labelSmall pencil" style="padding:0 0 4px 20px">Context: page ${D.short(fromIso(viewingDate))}</div>` : ""}
    <div class="assist-panel"><div class="mic-stage" id="stage"><button class="big-mic" id="bigMic" aria-label="Talk to the diary">${ms("mic", 36)}</button></div>
      <div class="labelMedium" id="vStatus"></div><div style="height:8px"></div>${langToggle()}<div style="width:100%">${comp.html}</div><div style="height:2px"></div></div>
    ${bottomBar("voice")}</div>`;
  comp.mount(app); mountLang(app);
  const chat = $("#chat");
  const status = () => {
    const active = listening || S.busy, ta = S.sttLang === "ta-IN";
    const el = $("#vStatus"); if (!el) return;
    el.textContent = S.busy ? (ta ? "யோசிக்கிறேன்…" : "Thinking…") : listening ? (ta ? "கேட்கிறேன்…" : "Listening…") : (ta ? "தட்டி பேசுங்கள்" : "Tap and speak");
    el.style.color = active ? "var(--primary)" : "var(--pencil)";
    const stage = $("#stage"); $$(".ring", stage).forEach((r) => r.remove());
    if (active) stage.insertAdjacentHTML("afterbegin", '<span class="ring"></span><span class="ring"></span><span class="ring"></span>');
    $("#bigMic").disabled = S.busy;
  };
  const draw = () => {
    if (!chat.isConnected) return;
    chat.innerHTML = (S.chat.length ? "" : `<div class="col" style="align-items:center;padding-top:8px">${iconTile("auto_awesome", 56)}
        <div class="bodyMedium pencil" style="text-align:center;padding:14px 12px">Talk to your diary in தமிழ் or English. I can save notes to any date, save your location, open the camera, search and read your past pages.</div></div>
        <div class="labelSmall pencil" style="letter-spacing:1.2px;padding:0 0 6px 4px">TRY SAYING</div>${EXAMPLES.map((x) => `<button class="example bodyMedium" data-ex="${esc(x)}">${esc(x)}</button>`).join("")}`)
      + S.chat.map((c, i) => `<div class="bubble-row ${c.fromUser ? "me" : ""}"><div class="bubble"><div class="bodyMedium pre">${esc(c.text)}</div>
          ${c.detail ? `<div class="detail labelSmall" data-d="${i}">${c.open ? esc(c.detail) : "▸ actions taken"}</div>` : ""}</div></div>`).join("")
      + (S.busy ? '<div class="bubble-row"><div class="typing"><i></i><i></i><i></i></div></div>' : "");
    chat.scrollTop = chat.scrollHeight; status();
  };
  chat.onclick = (e) => {
    const ex = e.target.closest("[data-ex]"); if (ex) return ask(ex.dataset.ex, viewingDate);
    const b = e.target.closest(".bubble"); const d = b?.querySelector("[data-d]");
    if (d) { const c = S.chat[+d.dataset.d]; c.open = !c.open; draw(); }
  };
  $("#clr").onclick = () => { S.chat = []; assistant.reset(); draw(); };
  $("#bigMic").onclick = (e) => {
    if (S.busy) return;
    stopSpeaking();
    if (listening && activeDictation) { activeDictation.stop(); return; }
    listening = true; status();
    listen(null, (heard) => ask(heard, viewingDate), () => { listening = false; status(); });
  };
  voiceRefresh = draw; onChanged = null;
  cleanupFns.push(() => { voiceRefresh = null; });
  draw();
  // Like the app, ask for location access once when the assistant opens (so "save my location" works instantly).
  if (!S.askedLocation && navigator.geolocation) { S.askedLocation = true; sessionStorage.setItem("vd-asked-loc", "1"); navigator.geolocation.getCurrentPosition(() => {}, () => {}, { timeout: 10000 }); }
}

// ---------- SearchScreen.kt ----------
let searchQuery = "";
function renderSearch() {
  const app = $("#app");
  app.innerHTML = `<div class="screen"><div class="col" style="flex:1;min-height:0;padding:env(safe-area-inset-top) 16px 0">
    <div class="headlineMedium ink" style="padding-top:20px">Search</div><div class="dbl-rule" style="margin-left:0;margin-right:0"></div>
    <div class="bodySmall pencil">A word, or a date like 12/11/2026, last Monday, நேற்று</div>
    <div class="input-pill" style="margin-top:14px;min-height:52px">${ms("search", 24, 'style="color:var(--pencil)"')}
      <input id="q" type="search" placeholder="Search notes, files, dates…" style="padding:12px 10px" value="${esc(searchQuery)}" autocomplete="off" aria-label="Search">
      <button class="icon-btn ${searchQuery ? "" : "hidden"}" id="qClr" style="width:40px;height:40px;color:var(--pencil)" aria-label="Clear">${ms("close")}</button>
      <button class="mic-btn" id="qMic" aria-label="Speak">${ms("mic", 22)}</button></div>
    <div class="row" style="padding:10px 0">${langToggle()}<span class="grow"></span><button class="btn btn-text" id="jump">${ms("calendar_month", 18)}<span>&nbsp;Jump to a date</span></button></div>
    <div class="scroll" id="res" style="padding-bottom:24px"></div></div>${bottomBar("search")}</div>`;
  mountLang(app);
  const q = $("#q"), res = $("#res");
  const hl = (text, query) => {
    const ql = query.trim().toLowerCase(); if (!ql) return esc(text);
    let out = "", i = 0; const lower = text.toLowerCase();
    while (i < text.length) { const j = lower.indexOf(ql, i); if (j < 0) { out += esc(text.slice(i)); break; } out += esc(text.slice(i, j)) + `<mark>${esc(text.slice(j, j + ql.length))}</mark>`; i = j + ql.length; }
    return out;
  };
  let timer = null, seq = 0;
  const run = async () => {
    const my = ++seq, v = q.value; searchQuery = v;
    $("#qClr").classList.toggle("hidden", !v);
    const hit = resolveDate(v);
    const results = v.trim() ? await db.search(v) : [];
    if (my !== seq || !res.isConnected) return;
    res.innerHTML = (hit ? `<div class="soft-card click" style="margin:6px 0" data-go="day/${iso(hit)}"><div class="row" style="padding:14px">${iconTile("menu_book", 36)}
        <span class="titleSmall maroon">&nbsp;&nbsp;Open page: ${D.long(hit)}</span></div></div>` : "")
      + (v.trim() ? `<div class="labelMedium pencil" style="padding:8px 0">${results.length} matching ${results.length === 1 ? "entry" : "entries"}</div>`
        : emptyHint("Search across your notes, captions, voice transcripts, file names and places."))
      + results.map((e) => `<div class="soft-card click" style="margin:5px 0" data-go="day/${e.date}"><div class="row" style="padding:14px;align-items:flex-start">${iconTile(TYPE_ICON[e.type] || "edit_note", 34)}
          <div class="grow" style="margin-left:12px"><div class="labelMedium maroon">${D.short(fromIso(e.date))}</div>
          <div class="bodyMedium ink clamp3">${hl([e.content || null, e.fileName, e.transcript && e.transcript !== e.content ? e.transcript : null, e.address].filter(Boolean).join(" · "), v)}</div></div></div></div>`).join("");
  };
  q.oninput = () => { clearTimeout(timer); timer = setTimeout(run, 250); };
  $("#qClr").onclick = () => { q.value = ""; run(); };
  $("#qMic").onclick = (e) => listen(e.currentTarget, (heard) => { q.value = heard; run(); });
  $("#jump").onclick = () => datePicker(todayIso(), "Open", (k) => go(`day/${k}`));
  onChanged = run;
  run();
}

// ---------- SettingsScreen.kt ----------
let serverModels = [["openai/gpt-oss-120b", "GPT-OSS 120B — best on Groq (default)"], ["qwen/qwen3.8-27b", "Qwen 3.8 27B — good multilingual"], ["openai/gpt-oss-20b", "GPT-OSS 20B — fastest"]];
async function renderSettings() {
  const app = $("#app");
  const st = { key: ai.ownKey, showKey: false, model: ai.model, testing: false, test: null };
  const bio = await bioAvailable();
  const persist = () => {
    ai.ownKey = st.key.trim(); ai.model = st.model.trim() || "openai/gpt-oss-120b";
    if (ai.ownKey) LS.setItem("vd-groq-key", ai.ownKey); else LS.removeItem("vd-groq-key");
    LS.setItem("vd-model", ai.model);
  };
  const card = (title, inner) => `<div class="soft-card" style="margin:6px 0"><div style="padding:16px"><div class="titleMedium ink" style="padding-bottom:10px">${title}</div>${inner}</div></div>`;
  const draw = () => {
    const sc = $("#setScroll"); const top = sc ? sc.scrollTop : 0;
    app.innerHTML = `<div class="screen"><div class="scroll" id="setScroll"><div style="padding:env(safe-area-inset-top) 16px 24px">
      <div class="headlineMedium ink" style="padding:20px 0 0 4px">Settings</div><div class="dbl-rule"></div>
      ${S.profile.name ? `<div class="bodyMedium pencil" style="padding:0 0 8px 4px">Signed in as ${esc(S.profile.name)}</div>` : ""}
      ${card("Appearance", `<div class="bodyMedium ink" style="padding-bottom:8px">Theme</div><div class="seg-theme">${[["system", "System"], ["light", "Light"], ["dark", "Dark"]].map(([m, l]) =>
        `<button class="labelLarge ${S.theme === m ? "on" : ""}" data-mode="${m}">${l}</button>`).join("")}</div>`)}
      ${card("AI assistant · Groq", `<div class="bodySmall pencil">${ai.serverHasKey ? "✅ Built-in Groq key included. Leave the field blank to use it, or paste your own to override."
          : "No built-in Groq key — get one free at console.groq.com/keys (starts with gsk_)."}</div>
        <div class="bodySmall pencil" style="padding-top:4px">If Groq is unreachable the app still saves your words offline, so nothing is lost.</div>
        <div class="otf" style="margin:6px 0;--otf-r:14px;--otf-bg:var(--card)"><input id="key" type="${st.showKey ? "text" : "password"}" placeholder=" " autocomplete="off" spellcheck="false" value="${esc(st.key)}" style="padding-right:52px">
          <label for="key">${ai.serverHasKey ? "Groq key override (optional)" : "Groq API key"}</label><button class="icon-btn trail" id="eye" aria-label="Show key">${ms(st.showKey ? "visibility_off" : "visibility")}</button></div>
        <div class="row" style="gap:8px;padding:4px 0"><button class="btn btn-filled" id="saveKey" style="border-radius:14px">Save</button>
          <button class="btn btn-outlined" id="test" style="border-radius:14px" ${st.testing ? "disabled" : ""}>${st.testing ? "Testing…" : "Test Groq"}</button></div>
        ${st.test ? `<div class="bodyMedium ink" style="padding-top:6px">${esc(st.test)}</div>` : ""}`)}
      ${card("Model", serverModels.map(([id, label]) => `<div class="row" data-model="${id}" style="padding:2px 0;cursor:pointer"><span class="radio ${st.model === id ? "on" : ""}"><i></i></span>
          <div><div class="bodyLarge ink">${esc(label)}</div><div class="labelSmall ink">${esc(id)}</div></div></div>`).join("")
        + `<div class="otf" style="--otf-r:14px;--otf-bg:var(--card)"><input id="custom" type="text" placeholder=" " value="${esc(st.model)}" spellcheck="false"><label for="custom">Custom Groq model id</label></div>
        <a class="btn btn-outlined" href="https://console.groq.com/keys" target="_blank" rel="noopener" style="margin-top:8px;border-radius:14px;text-decoration:none">Get Groq key</a>`)}
      ${card("Voice", `<div class="row" style="padding:4px 0"><div class="grow bodyLarge ink">Default speech language</div>${langToggle()}</div>
        <div class="row"><div class="grow bodyLarge ink">Speak assistant replies aloud</div><button class="switch ${S.speakReplies ? "on" : ""}" id="spk" role="switch" aria-checked="${S.speakReplies}" aria-label="Speak assistant replies aloud"></button></div>
        <button class="btn btn-outlined" id="ttsBtn" style="margin-top:8px;border-radius:14px">Text-to-speech settings</button>
        <div class="bodySmall pencil" style="padding-top:8px">Tamil speech: open Google app › Settings › Voice › Languages and add தமிழ் (India). For offline use, download Tamil under 'Offline speech recognition'.</div>`)}
      ${card("Security", `<div class="row" style="padding:4px 0"><div class="grow"><div class="bodyLarge ink">Fingerprint unlock</div><div class="bodySmall pencil">${bio ? "Use this device's fingerprint or face to unlock" : "Not available in this browser"}</div></div>
          <button class="switch ${S.profile.credId ? "on" : ""}" id="bio" role="switch" aria-label="Fingerprint unlock" ${bio ? "" : "disabled"}></button></div>
        <button class="btn btn-outlined" id="lockBtn" style="margin-top:8px;border-radius:14px">Lock now</button>`)}
      <div class="bodySmall pencil" style="padding:8px 0 0 4px">Voice Diary 1.3 · all entries, photos and files are stored only in this browser on this device.</div>
    </div></div>${bottomBar("settings")}</div>`;
    mountLang(app); $("#setScroll").scrollTop = top;
    $$("[data-mode]").forEach((b) => b.onclick = () => { changeTheme(b.dataset.mode); draw(); });
    const key = $("#key"); key.oninput = () => { st.key = key.value.trim(); };
    $("#eye").onclick = () => { st.showKey = !st.showKey; draw(); };
    $("#saveKey").onclick = () => { persist(); toast("Saved"); };
    $("#test").onclick = async () => { persist(); st.testing = true; draw(); st.test = await testGroq(); st.testing = false; draw(); };
    $$("[data-model]").forEach((r) => r.onclick = () => { st.model = r.dataset.model; persist(); draw(); });
    const custom = $("#custom"); custom.oninput = () => { st.model = custom.value; }; custom.onchange = persist;
    $("#spk").onclick = () => { S.speakReplies = !S.speakReplies; LS.setItem("vd-speak", S.speakReplies ? "1" : "0"); draw(); };
    $("#ttsBtn").onclick = () => toast("Browsers speak with the voices installed on your phone: add a Tamil voice in your phone's Settings › Text-to-speech.");
    $("#bio").onclick = async () => {
      if (S.profile.credId) { delete S.profile.credId; await db.kv.set("profile", S.profile); return draw(); }
      try { await bioRegister(); toast("Fingerprint unlock on"); } catch (e) { toast(`Fingerprint setup failed: ${e.message || e.name}`); }
      draw();
    };
    $("#lockBtn").onclick = lockNow;
  };
  cleanupFns.push(persist); // DisposableEffect { onDispose { persist() } }
  onChanged = null;
  draw();
}

// ---------- root ----------
let cleanupFns = [];
async function render() {
  cleanupFns.forEach((f) => { try { f(); } catch {} }); cleanupFns = [];
  closeAllLayers(); stopPlayers(); clearUrls();
  if (activeDictation?.active) activeDictation.stop();
  if (!S.profile || !S.unlocked) return renderLock();
  const { name, arg, q } = route();
  switch (name) {
    case "day": return renderDay(arg, q.get("action"));
    case "camera": return renderCamera(arg || null, q.get("caption"));
    case "voice": return renderVoice(arg);
    case "search": return renderSearch();
    case "settings": return renderSettings();
    default: return renderHome();
  }
}
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", applyTheme);
if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
(async () => {
  applyTheme();
  S.profile = (await db.kv.get("profile")) || null;
  if (!S.profile) S.unlocked = false;
  try { const st = await (await fetch("/api/status")).json(); ai.serverHasKey = !!st.ai; if (st.models?.length) serverModels = st.models; } catch {}
  render();
})();
