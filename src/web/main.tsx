import "@/lib/zod-setup";
import "@/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/app";
import { initToken } from "@/lib/api";
import { connectStore } from "@/lib/data";
import { initFontSize } from "@/lib/font-size";
import { startLive } from "@/lib/live";
import { initTheme } from "@/lib/theme";

initToken();
// Before the first render: the first requests wait for the live connection (connectStore).
connectStore();
startLive();
// assets/theme.js already set the class before first paint; this follows later changes.
initTheme();
initFontSize();

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
