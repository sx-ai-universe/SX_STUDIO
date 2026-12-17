import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startPageTranslation } from "./i18n";
import App from "./App";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

startPageTranslation();
