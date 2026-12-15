import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/globals.css";

// Block the WebView's own context menu and file-drop navigation; MLV Mail
// provides its own menus and handles dropped files natively.
window.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement | null;
  if (!t?.closest("input, textarea, [contenteditable='true']")) e.preventDefault();
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

async function boot() {
  // UI development in a plain browser: substitute a fake backend (dev builds only).
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    const { installMockBackend } = await import("./dev/mockBackend");
    installMockBackend();
  }
  const { App } = await import("./app/App");
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void boot();
