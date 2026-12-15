(() => {
  const root = document.documentElement;
  root.dataset.build = "mini-app";

  function connectTelegram() {
    const app = globalThis.Telegram?.WebApp;
    if (!app || (!app.initData && (!app.platform || app.platform === "unknown"))) return false;

    const styles = getComputedStyle(root);
    const background = styles.getPropertyValue("--page").trim();
    if (app.isVersionAtLeast("6.1")) app.setBackgroundColor(background);
    if (app.isVersionAtLeast("6.9")) app.setHeaderColor("#ffffff");
    if (app.isVersionAtLeast("7.10")) app.setBottomBarColor("#ffffff");
    app.ready();
    app.expand();
    return true;
  }

  document.addEventListener("DOMContentLoaded", () => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./offline.js").catch(() => {
        // The diary remains usable in embedded clients without service worker support.
      });
    }
    if (connectTelegram()) return;
    document.querySelector("#telegram-sdk")?.addEventListener("load", connectTelegram, { once: true });
  }, { once: true });
})();
