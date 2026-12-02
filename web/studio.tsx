// Browser build of Mobile Studio (no Electron), opened on a demo recording.
import { createRoot } from "react-dom/client";
import "../src/index.css";
import "../src/styles/design-tokens.css";
import MobileStudio from "../src/components/mobile-studio/MobileStudio";

const demo = {
	url: "demo.mp4",
	name: "demo-trip-app.mp4",
	backdrop: "backdrop.jpg",
};

createRoot(document.getElementById("root") as HTMLElement).render(<MobileStudio demo={demo} />);
