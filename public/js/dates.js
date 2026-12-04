// Date helpers + English/Tamil date phrase resolver (port of the Android DateResolver).
export const pad = (n) => String(n).padStart(2, "0");
export const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fromIso = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const today = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); };
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const addMonths = (d, n) => { const r = new Date(d.getFullYear(), d.getMonth() + n, 1); const last = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate(); r.setDate(Math.min(d.getDate(), last)); return r; };
export const todayIso = () => iso(today());

const TA_WEEKDAYS = ["ஞாயிறு", "திங்கள்", "செவ்வாய்", "புதன்", "வியாழன்", "வெள்ளி", "சனி"];
const TA_MONTHS = ["ஜனவரி", "பிப்ரவரி", "மார்ச்", "ஏப்ரல்", "மே", "ஜூன்", "ஜூலை", "ஆகஸ்ட்", "செப்டம்பர்", "அக்டோபர்", "நவம்பர்", "டிசம்பர்"];
export const fmtLong = (s) => fromIso(s).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
export const fmtShort = (s) => fromIso(s).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
export const fmtTamil = (s) => { const d = fromIso(s); return `${TA_WEEKDAYS[d.getDay()]}, ${d.getDate()} ${TA_MONTHS[d.getMonth()]}`; };
export const relLabel = (s) => {
  const diff = Math.round((fromIso(s) - today()) / 86400000);
  return diff === 0 ? "Today" : diff === -1 ? "Yesterday" : diff === 1 ? "Tomorrow" : null;
};

// JS getDay(): 0=Sun..6=Sat
const WEEKDAYS = [
  [1, ["monday", "mon", "திங்க", "thingal", "thingal kizhamai"]],
  [2, ["tuesday", "tue", "tues", "செவ்வா", "sevvai"]],
  [3, ["wednesday", "wed", "புதன்", "budhan", "puthan"]],
  [4, ["thursday", "thu", "thur", "thurs", "வியாழ", "viyazhan", "viyalan"]],
  [5, ["friday", "fri", "வெள்ளி", "velli"]],
  [6, ["saturday", "sat", "சனி", "sani"]],
  [0, ["sunday", "sun", "ஞாயி", "gnayiru", "nyayiru"]],
];
const MONTHS = [
  [1, ["january", "jan", "ஜனவரி"]], [2, ["february", "feb", "பிப்ரவரி"]], [3, ["march", "mar", "மார்ச்"]],
  [4, ["april", "apr", "ஏப்ரல்"]], [5, ["may", "மே"]], [6, ["june", "jun", "ஜூன்"]], [7, ["july", "jul", "ஜூலை"]],
  [8, ["august", "aug", "ஆகஸ்ட்"]], [9, ["september", "sept", "sep", "செப்டம்பர்"]], [10, ["october", "oct", "அக்டோபர்"]],
  [11, ["november", "nov", "நவம்பர்"]], [12, ["december", "dec", "டிசம்பர்"]],
];
const LAST = ["last", "previous", "past", "போன", "கடந்த", "pona", "kadantha"];
const NEXT = ["next", "coming", "upcoming", "அடுத்த", "வரும்", "வர்ற", "adutha", "varum"];
const THIS = ["this", "இந்த", "intha", "indha"];

const isAscii = (w) => /^[\x00-\x7f]*$/.test(w);
const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isLetterOrDigit = (c) => /[\p{L}\p{N}\p{M}]/u.test(c);
const isWordStart = (s, i) => i === 0 || !isLetterOrDigit(s[i - 1]);
const has = (s, ...words) => words.some((w) => isAscii(w) ? new RegExp(`(^|[^a-z])${esc(w)}([^a-z]|$)`).test(s) : s.includes(w));
const safeDate = (y, m, d) => { const r = new Date(y, m - 1, d); return r.getFullYear() === y && r.getMonth() === m - 1 && r.getDate() === d ? r : null; };

function indexOfWord(s, word) {
  let from = 0;
  for (;;) {
    const i = s.indexOf(word, from);
    if (i < 0) return null;
    const end = i + word.length;
    const endOk = isAscii(word) ? end >= s.length || !/\p{L}/u.test(s[end]) : true;
    if (isWordStart(s, i) && endOk) return i;
    from = i + 1;
  }
}

function parseWeekday(s, t) {
  for (const [dow, names] of WEEKDAYS) for (const name of names) {
    const idx = indexOfWord(s, name);
    if (idx == null) continue;
    const before = s.slice(0, idx);
    const cur = t.getDay();
    if (LAST.some((w) => before.includes(w))) return addDays(t, -(((cur - dow + 7) % 7) || 7));
    if (NEXT.some((w) => before.includes(w))) return addDays(t, ((dow - cur + 7) % 7) || 7);
    if (THIS.some((w) => before.includes(w))) { const monOff = (cur + 6) % 7; const mon = addDays(t, -monOff); return addDays(mon, (dow + 6) % 7); }
    return addDays(t, -((cur - dow + 7) % 7));
  }
  return null;
}

function parseMonthDay(s, t) {
  for (const [month, names] of MONTHS) for (const name of names) {
    const n = esc(name);
    const dayFirst = new RegExp(`(\\d{1,2})(st|nd|rd|th)?\\s*(of\\s+)?${n}[\\p{L}\\p{M}]*\\s*,?\\s*(\\d{4})?`, "u");
    const monthFirst = new RegExp(`${n}[\\p{L}\\p{M}]*\\s+(\\d{1,2})(st|nd|rd|th)?\\s*,?\\s*(\\d{4})?`, "u");
    let m = dayFirst.exec(s);
    if (m && isWordStart(s, m.index)) return safeDate(m[4] ? +m[4] : t.getFullYear(), month, +m[1]);
    m = monthFirst.exec(s);
    if (m && isWordStart(s, m.index)) return safeDate(m[3] ? +m[3] : t.getFullYear(), month, +m[1]);
  }
  return null;
}

/** Returns a Date or null when nothing date-like is found. */
export function resolveDate(input, t = today()) {
  if (!input || !input.trim()) return null;
  const s = input.trim().toLowerCase();
  let m;
  if ((m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) return safeDate(+m[1], +m[2], +m[3]);
  if ((m = /\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})\b/.exec(s))) return safeDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  if (has(s, "day before yesterday", "முந்தாநாள்", "முந்தா நாள்", "முந்தைய நாள்", "munthanaal", "mundhanaal", "munthanal")) return addDays(t, -2);
  if (has(s, "day after tomorrow", "நாளை மறுநாள்", "நாளன்னைக்கு", "நாளை மறு நாள்", "nalai marunaal")) return addDays(t, 2);
  if ((m = /(\d+)\s*(days?|நாள்|நாட்கள்|நாளைக்கு முன்|நாட்களுக்கு)\s*(ago|back|முன்|முன்பு|முன்னாடி|before)/.exec(s))) return addDays(t, -m[1]);
  if ((m = /\bin\s+(\d+)\s+days?\b|(\d+)\s+days?\s+(later|from now)/.exec(s))) return addDays(t, +(m[1] || m[2]));
  if ((m = /(\d+)\s*weeks?\s*ago/.exec(s))) return addDays(t, -7 * m[1]);
  if (has(s, "yesterday", "நேற்று", "நேத்து", "நேற்றைக்கு", "நேத்திக்கு", "netru", "nethu", "nethiku")) return addDays(t, -1);
  if (has(s, "tomorrow", "நாளைக்கு", "நாளை", "naalai", "nalaiku", "naalaiku", "nalai")) return addDays(t, 1);
  if (has(s, "today", "tonight", "this morning", "this evening", "now", "இன்று", "இன்னைக்கு", "இன்னிக்கு", "இப்போ", "இப்போது", "indru", "innaiku", "inniki", "innaikku")) return t;
  if (has(s, "last week", "போன வாரம்", "கடந்த வாரம்")) return addDays(t, -7);
  if (has(s, "next week", "அடுத்த வாரம்")) return addDays(t, 7);
  if (has(s, "last month", "போன மாதம்", "போன மாசம்", "கடந்த மாதம்")) return addMonths(t, -1);
  return parseMonthDay(s, t) || parseWeekday(s, t);
}
export const resolveIsoOrToday = (input) => iso(resolveDate(input) || today());
export const containsTamil = (s) => /[\u0B80-\u0BFF]/.test(s || "");
