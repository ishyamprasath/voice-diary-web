// Apply saved theme before first paint (avoids a white flash in dark mode).
(function () {
  try {
    var t = localStorage.getItem("vd-theme") || "system";
    var dark = t === "dark" || (t === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  } catch (e) {}
})();
