import legacyHtml from "./legacy/index.api.html?raw";
import { extractBodyMarkup } from "./legacy/index-shell";
import "./legacy/styles.css";

const legacyMarkup = extractBodyMarkup(legacyHtml);

function App() {
	return (
		<div
			className="sky-sprint-app"
			dangerouslySetInnerHTML={{ __html: legacyMarkup }}
		/>
	);
}

export default App;
