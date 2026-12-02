// Browser build of Mobile Studio (no Electron), opened on a demo recording with an example
// camera animation and taps.
import { createRoot } from "react-dom/client";
import "../src/index.css";
import "../src/styles/design-tokens.css";
import MobileStudio from "../src/components/mobile-studio/MobileStudio";

const still = { panX: 0, panY: 0, ease: "smooth" as const };
const demo = {
	url: "demo.mp4",
	name: "demo-trip-app.mp4",
	backdrop: "backdrop.jpg",
	keyframes: [
		{ id: "k0", t: 0, zoom: 0.85, rotX: 10, rotY: -28, rotZ: 6, ...still },
		{ id: "k1", t: 1.8, zoom: 1.1, rotX: 0, rotY: 0, rotZ: 0, ...still },
		{ id: "k2", t: 3.8, zoom: 1.25, rotX: 0, rotY: 0, rotZ: 0, ...still },
		{ id: "k3", t: 5.8, zoom: 0.95, rotX: 8, rotY: 24, rotZ: -4, ...still },
	],
	taps: [
		{ id: "t1", t: 2.42, x: 0.42, y: 0.53 },
		{ id: "t2", t: 4.12, x: 0.5, y: 0.925 },
	],
};

createRoot(document.getElementById("root") as HTMLElement).render(<MobileStudio demo={demo} />);
