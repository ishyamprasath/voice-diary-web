// Light cream-parchment is the only theme. Ignore any leftover preference.
(function () {
  try {
    document.documentElement.removeAttribute("data-theme");
    localStorage.removeItem("vd-theme");
  } catch (e) {}
})();
