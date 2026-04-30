import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import gameScriptUrl from "./legacy/game.js?url";
import apiScriptUrl from "./legacy/sky-sprint-api.js?url";
import { bootLegacyApp } from "./legacy/index-shell";

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<App />
	</StrictMode>,
);

queueMicrotask(() => {
	bootLegacyApp(apiScriptUrl, gameScriptUrl);
});
