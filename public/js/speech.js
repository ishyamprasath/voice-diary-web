// Speech: browser STT (Web Speech API) with Groq Whisper fallback, audio recording, and TTS.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const hasWebSpeech = !!SR;
export const langCode = (l) => (l === "ta" ? "ta-IN" : "en-IN");

export function pickAudioMime() {
  if (!window.MediaRecorder) return null;
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/aac"])
    if (MediaRecorder.isTypeSupported?.(m)) return m;
  return "";
}

/** Records audio from the mic. stop() resolves {blob, mime, durationMs}. */
export class AudioRecorder {
  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mime = pickAudioMime();
    this.rec = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
    this.chunks = [];
    this.rec.ondataavailable = (e) => e.data?.size && this.chunks.push(e.data);
    this.t0 = Date.now();
    this.peak = 0; this.level = 0;
    try {
      // Level meter (drives the pulsing record button) + peak, used to skip Whisper on silent clips.
      this.ac = new (window.AudioContext || window.webkitAudioContext)();
      const an = this.ac.createAnalyser(); an.fftSize = 1024;
      this.ac.createMediaStreamSource(this.stream).connect(an);
      const buf = new Float32Array(an.fftSize);
      this.meter = setInterval(() => {
        an.getFloatTimeDomainData(buf);
        let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v));
        this.level = Math.round(m * 32767); this.peak = Math.max(this.peak, this.level);
      }, 100);
    } catch { this.peak = 32767; }
    this.rec.start(250);
  }
  #closeMeter() { clearInterval(this.meter); try { this.ac?.close(); } catch {} }
  get elapsed() { return this.t0 ? Date.now() - this.t0 : 0; }
  stop() {
    return new Promise((res) => {
      if (!this.rec || this.rec.state === "inactive") return res(null);
      this.rec.onstop = () => {
        this.#closeMeter();
        this.stream.getTracks().forEach((t) => t.stop());
        const type = this.rec.mimeType || "audio/webm";
        res({ blob: new Blob(this.chunks, { type }), mime: type, durationMs: Date.now() - this.t0 });
      };
      this.rec.stop();
    });
  }
  cancel() { this.#closeMeter(); try { this.rec?.stop(); } catch {} this.stream?.getTracks().forEach((t) => t.stop()); }
}

export async function transcribeBlob(blob, lang) {
  const fd = new FormData();
  fd.append("language", lang === "ta" ? "ta" : "en");
  fd.append("file", blob, "audio");
  const own = localStorage.getItem("vd-groq-key");
  const r = await fetch("/api/transcribe", { method: "POST", body: fd, headers: own ? { "X-Groq-Key": own } : {} });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Transcription failed (${r.status})`);
  return j.text || "";
}

/**
 * Push-to-toggle dictation. Calls onUpdate(finalText, interimText) and onState("listening"|"processing"|"idle").
 * Uses Web Speech when available, otherwise records audio and sends it to Groq Whisper.
 */
export class Dictation {
  constructor({ onUpdate, onState, onError }) { Object.assign(this, { onUpdate, onState, onError }); this.active = false; }
  async start(lang) {
    if (this.active) return;
    this.active = true; this.lang = lang;
    if (SR && !Dictation.webSpeechBroken) return this.#startWebSpeech(lang);
    return this.#startWhisper(lang);
  }
  #startWebSpeech(lang) {
    const r = new SR();
    this.sr = r; this.finalText = "";
    r.lang = langCode(lang); r.interimResults = true; r.continuous = !!this.continuous; r.maxAlternatives = 1;
    r.onresult = (ev) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res.isFinal) this.finalText += (this.finalText ? " " : "") + res[0].transcript.trim();
        else interim += res[0].transcript;
      }
      this.onUpdate?.(this.finalText, interim);
    };
    r.onerror = (ev) => {
      if (["network", "service-not-allowed", "language-not-supported"].includes(ev.error)) {
        // Fall back to Whisper for this and future sessions.
        Dictation.webSpeechBroken = true; this.sr = null; this.active = false;
        this.start(lang);
        return;
      }
      if (ev.error !== "no-speech" && ev.error !== "aborted") this.onError?.(`Mic: ${ev.error}`);
    };
    r.onend = () => { if (this.sr === r) { this.active = false; this.sr = null; this.onState?.("idle", this.finalText); } };
    r.start();
    this.onState?.("listening");
  }
  async #startWhisper(lang) {
    try {
      this.rec = new AudioRecorder();
      await this.rec.start();
      this.onState?.("listening");
    } catch (e) { this.active = false; this.onError?.("Microphone permission denied."); this.onState?.("idle", ""); }
  }
  async stop() {
    if (!this.active) return;
    if (this.sr) { this.sr.stop(); return; }
    if (this.rec) {
      const out = await this.rec.stop(); this.rec = null;
      this.onState?.("processing");
      let text = "";
      try { if (out && out.blob.size > 1500) text = await transcribeBlob(out.blob, this.lang); }
      catch (e) { this.onError?.(e.message); }
      this.active = false;
      this.onUpdate?.(text, "");
      this.onState?.("idle", text);
    }
  }
  toggle(lang) { return this.active ? this.stop() : this.start(lang); }
}

// ---- TTS ----
let voices = [];
const loadVoices = () => { voices = window.speechSynthesis?.getVoices() || []; };
if (window.speechSynthesis) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
/** Chooses Tamil (ta-IN) or English (en-IN) by script, like the Android Tts wrapper. Returns an error string or null. */
export function speak(text, tamil = /[\u0B80-\u0BFF]/.test(text || "")) {
  if (!window.speechSynthesis) return "Text-to-speech engine not available";
  if (!text) return null;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = tamil ? "ta-IN" : "en-IN";
  const v = voices.find((v) => v.lang === u.lang) || voices.find((v) => v.lang?.startsWith(tamil ? "ta" : "en"));
  if (v) u.voice = v;
  u.rate = 1.0;
  speechSynthesis.speak(u);
  return tamil && voices.length && !voices.some((x) => x.lang?.startsWith("ta")) ? "Tamil voice not installed — install it in Settings › Text-to-speech." : null;
}
export const stopSpeaking = () => window.speechSynthesis?.cancel();
