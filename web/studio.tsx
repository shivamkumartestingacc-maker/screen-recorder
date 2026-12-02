// Browser build of Mobile Studio (no Electron), opened on a demo recording.
import { createRoot } from "react-dom/client";
import "../src/index.css";
import "../src/styles/design-tokens.css";
import MobileStudio from "../src/components/mobile-studio/MobileStudio";

const demo = {
	url: "demo.mp4",
	name: "demo-trip-app.mp4",
	backdrop: "backdrop.jpg",
	gestures: [
		{ id: "scroll", type: "scrollUp" as const, t: 0.62, x: 0.52, y: 0.74, duration: 0.5 },
		{ id: "card", type: "tap" as const, t: 2.42, x: 0.42, y: 0.53 },
		{ id: "book", type: "tap" as const, t: 4.12, x: 0.5, y: 0.925 },
	],
};

createRoot(document.getElementById("root") as HTMLElement).render(<MobileStudio demo={demo} />);
