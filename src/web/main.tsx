import "@/lib/zod-setup";
import "@/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/app";
import { initToken } from "@/lib/api";
import { initTheme } from "@/lib/theme";

initToken();
// assets/theme.js already set the class before first paint; this follows later changes.
initTheme();

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
