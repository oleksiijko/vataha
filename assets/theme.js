// Runs in <head> before the first paint so the page never flashes the wrong theme. The
// page's CSP forbids inline scripts, so this lives in its own file. Keep in step with
// src/web/lib/theme.ts (same storage key and values).
(() => {
  let preference = "auto";
  try {
    preference = localStorage.getItem("vataha.theme") ?? "auto";
  } catch {
    // Storage can be blocked; fall back to the system setting.
  }
  const dark =
    preference === "dark" ||
    (preference !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
})();
