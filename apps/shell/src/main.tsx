import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { loadRegistry } from "./registry.ts";
import "./shell.css";

const container = document.getElementById("root");
if (!container) throw new Error("#root is missing from index.html");

const registry = await loadRegistry();
createRoot(container).render(
  <StrictMode>
    <App registry={registry} />
  </StrictMode>,
);
