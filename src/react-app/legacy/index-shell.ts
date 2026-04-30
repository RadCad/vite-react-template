export function extractBodyMarkup(html: string) {
	const match = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
	const body = match ? match[1] : html;
	return body.replace(/<script[\s\S]*?<\/script>/gi, "");
}

export function ensureLegacyScript(id: string, src: string) {
	if (document.getElementById(id)) return;
	const script = document.createElement("script");
	script.id = id;
	script.src = src;
	script.defer = true;
	document.body.appendChild(script);
}

export function bootLegacyApp(apiScriptUrl: string, gameScriptUrl: string) {
	ensureLegacyScript("sky-sprint-api-script", apiScriptUrl);
	ensureLegacyScript("sky-sprint-game-script", gameScriptUrl);
}
