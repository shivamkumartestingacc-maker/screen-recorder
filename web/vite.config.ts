// Standalone browser build of Mobile Studio: `npx vite build --config web/vite.config.ts`.
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
	root: __dirname,
	base: "./",
	plugins: [react()],
	resolve: { alias: { "@": path.resolve(__dirname, "../src") } },
	css: { postcss: path.resolve(__dirname, "..") },
	build: { outDir: path.resolve(__dirname, "../dist-web"), emptyOutDir: true },
});
