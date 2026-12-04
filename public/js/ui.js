// Shared UI building blocks mirroring ui/components (SoftCard, IconTile, LangToggle, MicButton, EmptyPageHint, dialogs, toast).
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const ms = (name, size, extra = "") => `<span class="ms" ${size ? `style="font-size:${size}px"` : ""} ${extra} aria-hidden="true">${name}</span>`;
export const iconTile = (name, size = 32) =>
  `<span class="icon-tile" style="width:${size}px;height:${size}px;border-radius:${(size * 0.32).toFixed(1)}px">${ms(name, Math.round(size * 0.55))}</span>`;
export const emptyHint = (text) => `<div class="empty-hint">${iconTile("edit_note", 56)}<div class="bodyMedium" style="margin-top:12px">${esc(text)}</div></div>`;

// ---- toast queue (Android Toast.LENGTH_LONG ≈ 3.5 s) ----
const queue = []; let showing = false;
export function toast(msg) { if (!msg) return; queue.push(String(msg)); while (queue.length > 1) queue.shift(); if (!showing) next(); }
function next() {
  const el = document.getElementById("toast"); const m = queue.shift();
  if (!m) { showing = false; return; }
  showing = true; el.textContent = m; el.classList.add("show");
  setTimeout(() => { el.classList.remove("show"); setTimeout(next, 250); }, 3500);
}

// ---- dialogs ----
let openLayers = [];
export function closeAllLayers() { openLayers.forEach((l) => l.remove()); openLayers = []; }
function layer(html, cls, { dismissable = true } = {}) {
  const o = document.createElement("div"); o.className = `scrim ${cls || ""}`; o.innerHTML = html;
  document.body.appendChild(o); openLayers.push(o);
  const close = () => { o.remove(); openLayers = openLayers.filter((x) => x !== o); };
  if (dismissable) o.addEventListener("click", (e) => { if (e.target === o) close(); });
  return { el: o, close };
}
/** Material 3 AlertDialog. buttons: [{label, cls, onClick(close) }] right-aligned in the given order. */
export function alertDialog({ title, body, buttons, dismissable = true }) {
  const d = layer(`<div class="dialog" role="dialog" aria-modal="true">${title ? `<div class="title">${title}</div>` : ""}<div class="text">${body || ""}</div>
    <div class="actions">${buttons.map((b, i) => `<button class="btn btn-text ${b.cls || ""}" data-b="${i}">${b.label}</button>`).join("")}</div></div>`, "", { dismissable });
  d.el.querySelector(".actions").onclick = (e) => { const b = e.target.closest("[data-b]"); if (b) buttons[+b.dataset.b].onClick?.(d.close); };
  return d;
}
export function bottomSheet(html) {
  const d = layer(`<div class="sheet" role="dialog" aria-modal="true"><div class="handle"></div>${html}</div>`, "sheet-scrim");
  return d;
}
export function viewer(html) {
  const o = document.createElement("div"); o.className = "viewer"; o.innerHTML = html + `<button class="icon-btn close" aria-label="Close">${ms("arrow_back")}</button>`;
  document.body.appendChild(o); openLayers.push(o);
  const close = () => { o.querySelectorAll("video").forEach((v) => v.pause()); o.remove(); openLayers = openLayers.filter((x) => x !== o); };
  o.addEventListener("click", (e) => { if (e.target.closest(".close") || e.target === o || e.target.tagName === "IMG") close(); });
  return { el: o, close };
}
