import React from "react";
import ReactDOM from "react-dom/client";
import "../styles/globals.css";

// The popup window is transparent; only the cards are drawn.
document.documentElement.style.background = "transparent";
document.body.style.background = "transparent";
window.addEventListener("contextmenu", (e) => e.preventDefault());

async function boot() {
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    const { installMockBackend } = await import("../dev/mockBackend");
    installMockBackend();
  }
  const { NotifyPopup } = await import("./NotifyPopup");
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <NotifyPopup />
    </React.StrictMode>,
  );
}

void boot();
