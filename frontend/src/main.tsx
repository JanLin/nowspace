import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import { installDragAutoScroll } from "./dragScroll";
// Extensions register here, before the first render. Empty in the baseline.
import "./addons.generated";

// iOS zooms the page in on any field with text under 16px and stays there,
// with the left of the page cut off. A maximum scale stops that and nothing
// else: Safari ignores it for pinching. Only there, because Android obeys it.
if (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (viewport) viewport.content += ", maximum-scale=1";
}

// One listener for every drag in the app — tasks, groups, bucket and carry
// rows — so a drag can reach past the edge of the screen.
installDragAutoScroll();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

// Offline support: the service worker precaches the shell and serves the
// last-known data when the backend is unreachable. Skipped in dev (HMR
// and service workers fight over freshness).
if ("serviceWorker" in navigator && !import.meta.env.DEV) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => { /* offline support is best-effort */ });
  });
}

// Installed as an app, ask the device not to clear the plan and the unsynced
// edits when it runs short of space. Only there: some browsers put it to the
// user as a question, which a visit in a tab has not earned.
if (window.matchMedia("(display-mode: standalone)").matches) {
  void navigator.storage?.persist?.().catch(() => { /* its choice */ });
}
