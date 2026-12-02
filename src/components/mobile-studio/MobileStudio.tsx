import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	GESTURE_COLORS,
	GESTURE_LABELS,
	type Gesture,
	type GestureType,
	gestureDuration,
	type HandMode,
	newGestureId,
} from "./gestures";
import { detectTransitions, exportVideo } from "./media";
import {
	DEFAULT_SETTINGS,
	type DeviceStyle,
	type HandStyle,
	StudioScene,
	type StudioSettings,
	type TouchStyle,
} from "./scene";

const SKINS = [
	"#ffffff",
	"#f0a878",
	"#f1c9a5",
	"#e0a77f",
	"#c68863",
	"#8d5a3b",
	"#5a3825",
	"#2e1c14",
	"#b7a6f2",
	"#9fe3c8",
	"#f6a6a1",
	"#ededed",
];
// Deep purple, space black, silver, natural titanium, gold, blue.
const FRAMES = ["#4b4255", "#2b2b2e", "#d9d9de", "#b8b2a7", "#e3cfa6", "#3b4a6b"];
const BACKGROUNDS: [string, string][] = [
	["#2a2d8f", "#0d0f3a"],
	["#f4f5f7", "#b9bec7"],
	["#3a2a20", "#120c09"],
	["#10b981", "#064e3b"],
	["#fde2e4", "#f8b4c0"],
	["#111111", "#000000"],
];
const ASPECTS: { label: string; w: number; h: number }[] = [
	{ label: "9:16", w: 1080, h: 1920 },
	{ label: "4:5", w: 1080, h: 1350 },
	{ label: "1:1", w: 1080, h: 1080 },
	{ label: "16:9", w: 1920, h: 1080 },
];
const TOOLS = Object.keys(GESTURE_LABELS) as GestureType[];
const PREVIEW_SCALE = 0.5;

interface Saved {
	settings: StudioSettings;
	gestures: Gesture[];
}

const storageKey = (f: File) => `mobile-studio:${f.name}:${f.size}`;

function load(f: File): Saved | null {
	try {
		const raw = localStorage.getItem(storageKey(f));
		return raw ? (JSON.parse(raw) as Saved) : null;
	} catch {
		return null;
	}
}

function formatTime(t: number) {
	const m = Math.floor(t / 60);
	const s = (t % 60).toFixed(2).padStart(5, "0");
	return `${m}:${s}`;
}

/** A recording to open on start, with gestures already placed (used by the web demo). */
export interface StudioDemo {
	url: string;
	name: string;
	gestures: Gesture[];
	/** Optional image or video shown behind the phone. */
	backdrop?: string;
}

export default function MobileStudio({ demo }: { demo?: StudioDemo } = {}) {
	const [file, setFile] = useState<File | null>(null);
	const [url, setUrl] = useState<string | null>(null);
	const [settings, setSettings] = useState<StudioSettings>(DEFAULT_SETTINGS);
	const [gestures, setGestures] = useState<Gesture[]>([]);
	const [selected, setSelected] = useState<string | null>(null);
	const [tool, setTool] = useState<GestureType>("tap");
	const [duration, setDuration] = useState(0);
	const [time, setTime] = useState(0);
	const [playing, setPlaying] = useState(false);
	const [videoSize, setVideoSize] = useState({ w: 886, h: 1920 });
	const [busy, setBusy] = useState<{ label: string; progress: number } | null>(null);
	const [error, setError] = useState<string | null>(null);

	const videoRef = useRef<HTMLVideoElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const sceneRef = useRef<StudioScene | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const dirtyRef = useRef(true);
	// Optional image or video behind the phone.
	const [backdrop, setBackdrop] = useState<{ file: File; url: string; video: boolean } | null>(
		null,
	);
	const backdropImg = useRef<HTMLImageElement>(null);
	const backdropVideo = useRef<HTMLVideoElement>(null);

	const update = <K extends keyof StudioSettings>(key: K, value: StudioSettings[K]) =>
		setSettings((s) => ({ ...s, [key]: value }));

	// --- scene lifecycle
	useEffect(() => {
		if (!canvasRef.current) return;
		const scene = new StudioScene(canvasRef.current);
		sceneRef.current = scene;
		if (import.meta.env.DEV) Object.assign(window, { __studio: scene });
		void scene.ready.then(() => {
			dirtyRef.current = true;
		});
		let raf = 0;
		let drawn = { t: -1, ready: false };
		// Renders only when something changed: while playing, after a seek, or after an edit.
		const loop = () => {
			const v = videoRef.current;
			const ready = !!v && v.readyState >= 2;
			const t = v?.currentTime ?? 0;
			const bgv = backdropVideo.current;
			const bgImg = backdropImg.current;
			// A background video loops under the recording, kept in step with it.
			if (bgv && bgv.readyState >= 2 && bgv.duration > 0) {
				const want = t % bgv.duration;
				if (Math.abs(bgv.currentTime - want) > 0.3) bgv.currentTime = want;
				if (v && !v.paused && bgv.paused) void bgv.play().catch(() => {});
				if (v?.paused && !bgv.paused) bgv.pause();
			}
			const bg =
				bgv && bgv.readyState >= 2 ? bgv : bgImg?.complete && bgImg.naturalWidth ? bgImg : null;
			if (dirtyRef.current || t !== drawn.t || ready !== drawn.ready || (bgv && !bgv.paused)) {
				dirtyRef.current = false;
				drawn = { t, ready };
				scene.render(t, ready ? v : null, bg);
				setTime(t);
			}
			raf = requestAnimationFrame(loop);
		};
		raf = requestAnimationFrame(loop);
		return () => {
			cancelAnimationFrame(raf);
			scene.dispose();
			sceneRef.current = null;
		};
	}, []);

	useEffect(() => {
		sceneRef.current?.configure(
			{
				...settings,
				width: Math.round(settings.width * PREVIEW_SCALE),
				height: Math.round(settings.height * PREVIEW_SCALE),
			},
			gestures,
			videoSize.w,
			videoSize.h,
		);
		dirtyRef.current = true;
	}, [settings, gestures, videoSize]);

	useEffect(() => {
		if (!file) return;
		try {
			localStorage.setItem(
				storageKey(file),
				JSON.stringify({ settings, gestures } satisfies Saved),
			);
		} catch {
			// Storage full or unavailable: autosave is a convenience only.
		}
	}, [file, settings, gestures]);

	// --- file handling
	const openFile = useCallback((f: File) => {
		setError(null);
		setFile(f);
		setUrl((old) => {
			if (old) URL.revokeObjectURL(old);
			return URL.createObjectURL(f);
		});
		const saved = load(f);
		setGestures(saved?.gestures ?? []);
		if (saved?.settings) setSettings({ ...DEFAULT_SETTINGS, ...saved.settings });
		setSelected(null);
		setPlaying(false);
	}, []);

	useEffect(() => {
		if (!demo) return;
		let cancelled = false;
		fetch(demo.url)
			.then((r) => r.blob())
			.then((blob) => {
				if (cancelled) return;
				const f = new File([blob], demo.name, { type: blob.type || "video/mp4" });
				openFile(f);
				if (!load(f)) setGestures(demo.gestures);
			})
			.then(() => (demo.backdrop ? fetch(demo.backdrop).then((r) => r.blob()) : null))
			.then((blob) => {
				if (cancelled || !blob) return;
				const f = new File([blob], "backdrop", { type: blob.type });
				setBackdrop({
					file: f,
					url: URL.createObjectURL(f),
					video: blob.type.startsWith("video/"),
				});
			})
			.catch((err) => setError(`Couldn't load the demo video: ${(err as Error).message}`));
		return () => {
			cancelled = true;
		};
	}, [demo, openFile]);

	const onDrop = (e: React.DragEvent) => {
		e.preventDefault();
		const f = e.dataTransfer.files[0];
		if (f) openFile(f);
	};

	// --- playback
	const togglePlay = useCallback(() => {
		const v = videoRef.current;
		if (!v) return;
		if (v.paused) {
			if (v.ended) v.currentTime = 0;
			void v.play();
		} else v.pause();
	}, []);

	const seek = (t: number) => {
		const v = videoRef.current;
		if (v) v.currentTime = Math.min(Math.max(0, t), duration);
	};

	// --- gestures
	const selectedGesture = gestures.find((g) => g.id === selected) ?? null;
	const patch = (id: string, p: Partial<Gesture>) =>
		setGestures((gs) =>
			gs.map((g) => (g.id === id ? { ...g, ...p } : g)).sort((a, b) => a.t - b.t),
		);
	const remove = (id: string) => {
		setGestures((gs) => gs.filter((g) => g.id !== id));
		setSelected(null);
	};

	const onCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
		const scene = sceneRef.current;
		if (!scene || !file) return;
		const r = e.currentTarget.getBoundingClientRect();
		const hit = scene.pick((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
		if (!hit) {
			setSelected(null);
			return;
		}
		if (selectedGesture && !playing) {
			patch(selectedGesture.id, hit);
			return;
		}
		const g: Gesture = {
			id: newGestureId(),
			type: tool,
			t: videoRef.current?.currentTime ?? 0,
			...hit,
		};
		setGestures((gs) => [...gs, g].sort((a, b) => a.t - b.t));
		if (!playing) setSelected(g.id);
	};

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.target as HTMLElement).closest("input, select, textarea")) return;
			if (e.code === "Space") {
				e.preventDefault();
				togglePlay();
			} else if ((e.key === "Backspace" || e.key === "Delete") && selected) {
				remove(selected);
			} else if (e.key === "Escape") setSelected(null);
			else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
				const v = videoRef.current;
				if (v) v.currentTime += (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 1 : 1 / 30);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	// Dragging a marker along the timeline.
	const trackRef = useRef<HTMLDivElement>(null);
	const dragMarker = (id: string) => (e: React.PointerEvent) => {
		e.stopPropagation();
		setSelected(id);
		const track = trackRef.current;
		if (!track) return;
		const move = (ev: PointerEvent) => {
			const r = track.getBoundingClientRect();
			const t = ((ev.clientX - r.left) / r.width) * duration;
			patch(id, { t: Math.min(Math.max(0, t), duration) });
		};
		const up = () => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	};

	// --- long jobs
	const runDetect = async () => {
		if (!file) return;
		setBusy({ label: "Finding transitions", progress: 0 });
		try {
			const found = await detectTransitions(file, (p) =>
				setBusy({ label: "Finding transitions", progress: p }),
			);
			// Keep gestures the user already placed; add detections that aren't near one.
			setGestures((gs) =>
				[...gs, ...found.filter((f) => !gs.some((g) => Math.abs(g.t - f.t) < 0.4))].sort(
					(a, b) => a.t - b.t,
				),
			);
		} catch (err) {
			setError(`Couldn't analyse this video: ${(err as Error).message}`);
		} finally {
			setBusy(null);
		}
	};

	const runExport = async () => {
		if (!file) return;
		videoRef.current?.pause();
		const ctl = new AbortController();
		abortRef.current = ctl;
		setBusy({ label: "Exporting", progress: 0 });
		try {
			const blob = await exportVideo(
				file,
				settings,
				gestures,
				(p) => setBusy({ label: "Exporting", progress: p }),
				ctl.signal,
				backdrop?.file ?? null,
			);
			const a = document.createElement("a");
			a.href = URL.createObjectURL(blob);
			a.download = `${file.name.replace(/\.[^.]+$/, "")}-studio.mp4`;
			a.click();
			setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
		} catch (err) {
			if ((err as Error).name !== "AbortError")
				setError(`Export failed: ${(err as Error).message}`);
		} finally {
			setBusy(null);
			abortRef.current = null;
		}
	};

	const aspectStyle = useMemo(
		() => ({ aspectRatio: `${settings.width} / ${settings.height}` }),
		[settings.width, settings.height],
	);

	return (
		<div
			className="flex h-screen w-screen flex-col bg-[var(--bg)] text-[var(--fg)] text-[13px] select-none"
			onDragOver={(e) => e.preventDefault()}
			onDrop={onDrop}
		>
			<header className="flex h-12 shrink-0 items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 [-webkit-app-region:drag]">
				<div className="pl-16 font-semibold">Mobile Studio</div>
				<div className="truncate text-[var(--muted)]">
					{file?.name ?? "Drop a phone recording to start"}
				</div>
				<div className="ml-auto flex gap-2 [-webkit-app-region:no-drag]">
					<label className="cursor-pointer rounded-md border border-[var(--border)] px-3 py-1.5 hover:bg-[var(--surface-1)]">
						{file ? "Replace video" : "Open video"}
						<input
							type="file"
							accept="video/*"
							className="hidden"
							onChange={(e) => e.target.files?.[0] && openFile(e.target.files[0])}
						/>
					</label>
					<button
						type="button"
						disabled={!file || !!busy}
						onClick={runExport}
						className="rounded-md bg-[var(--brand)] px-4 py-1.5 font-medium text-white disabled:opacity-40"
					>
						Export MP4
					</button>
				</div>
			</header>

			<div className="flex min-h-0 flex-1">
				<main className="flex min-w-0 flex-1 flex-col">
					<div className="relative flex min-h-0 flex-1 items-center justify-center p-6">
						<canvas
							ref={canvasRef}
							onClick={onCanvasClick}
							style={aspectStyle}
							className="max-h-full max-w-full cursor-crosshair rounded-xl shadow-2xl"
						/>
						{!file && (
							<div className="pointer-events-none absolute inset-0 flex items-center justify-center">
								<div className="rounded-xl bg-black/50 px-6 py-4 text-center text-white backdrop-blur">
									<div className="text-base font-semibold">Drop a phone screen recording here</div>
									<div className="opacity-75">
										MP4 or MOV from iPhone, Android, Figma, or the simulator
									</div>
								</div>
							</div>
						)}
						{busy && (
							<div className="absolute inset-0 flex items-center justify-center bg-black/40">
								<div className="w-72 rounded-xl bg-[var(--surface)] p-4 shadow-xl">
									<div className="mb-2 font-medium">
										{busy.label}… {Math.round(busy.progress * 100)}%
									</div>
									<div className="h-1.5 overflow-hidden rounded bg-[var(--surface-2)]">
										<div
											className="h-full bg-[var(--brand)]"
											style={{ width: `${busy.progress * 100}%` }}
										/>
									</div>
									{abortRef.current && (
										<button
											type="button"
											className="mt-3 text-[var(--muted)] underline"
											onClick={() => abortRef.current?.abort()}
										>
											Cancel
										</button>
									)}
								</div>
							</div>
						)}
					</div>
					{error && (
						<button
							type="button"
							className="mx-6 mb-2 rounded-md bg-red-500/10 px-3 py-2 text-left text-red-600"
							onClick={() => setError(null)}
						>
							{error} (click to dismiss)
						</button>
					)}

					{/* Timeline */}
					<div className="shrink-0 border-t border-[var(--border)] bg-[var(--surface)] px-4 py-3">
						<div className="mb-2 flex items-center gap-3">
							<button
								type="button"
								disabled={!file}
								onClick={togglePlay}
								className="w-16 rounded-md border border-[var(--border)] py-1 disabled:opacity-40"
							>
								{playing ? "Pause" : "Play"}
							</button>
							<span className="tabular-nums text-[var(--muted)]">
								{formatTime(time)} / {formatTime(duration)}
							</span>
							<span className="ml-auto text-[var(--muted)]">
								Click the phone screen to add a{" "}
								<b style={{ color: GESTURE_COLORS[tool] }}>{GESTURE_LABELS[tool]}</b> at the
								playhead · works while playing too
							</span>
						</div>
						<div
							ref={trackRef}
							className="relative h-12 cursor-pointer rounded-md bg-[var(--surface-1)]"
							onPointerDown={(e) => {
								const r = e.currentTarget.getBoundingClientRect();
								seek(((e.clientX - r.left) / r.width) * duration);
								setSelected(null);
							}}
						>
							{duration > 0 &&
								gestures.map((g) => (
									<div
										key={g.id}
										title={`${GESTURE_LABELS[g.type]} @ ${g.t.toFixed(2)}s`}
										onPointerDown={dragMarker(g.id)}
										className={`absolute top-1.5 h-9 cursor-grab rounded ${g.id === selected ? "ring-2 ring-[var(--fg)]" : ""}`}
										style={{
											left: `${(g.t / duration) * 100}%`,
											width: `max(6px, ${(gestureDuration(g) / duration) * 100}%)`,
											background: GESTURE_COLORS[g.type],
										}}
									/>
								))}
							{duration > 0 && (
								<div
									className="pointer-events-none absolute -top-1 -bottom-1 w-0.5 bg-[var(--fg)]"
									style={{ left: `${(time / duration) * 100}%` }}
								/>
							)}
						</div>
					</div>
				</main>

				<aside className="w-80 shrink-0 overflow-y-auto border-l border-[var(--border)] bg-[var(--surface)] p-4">
					<Section title="Gestures">
						<div className="grid grid-cols-3 gap-1.5">
							{TOOLS.map((t) => (
								<button
									type="button"
									key={t}
									onClick={() => {
										setTool(t);
										if (selectedGesture)
											patch(selectedGesture.id, { type: t, duration: undefined });
									}}
									className={`rounded-md border px-1.5 py-1.5 text-[12px] ${tool === t ? "border-transparent text-white" : "border-[var(--border)]"}`}
									style={tool === t ? { background: GESTURE_COLORS[t] } : undefined}
								>
									{GESTURE_LABELS[t]}
								</button>
							))}
						</div>
						<button
							type="button"
							disabled={!file || !!busy}
							onClick={runDetect}
							className="mt-2 w-full rounded-md border border-[var(--border)] py-1.5 hover:bg-[var(--surface-1)] disabled:opacity-40"
						>
							Auto-detect transitions
						</button>
						{selectedGesture ? (
							<div className="mt-3 space-y-2 rounded-md bg-[var(--surface-1)] p-2.5">
								<div
									className="font-medium"
									style={{ color: GESTURE_COLORS[selectedGesture.type] }}
								>
									{GESTURE_LABELS[selectedGesture.type]} selected
								</div>
								<Row label="Time (s)">
									<NumberField
										value={selectedGesture.t}
										step={0.05}
										onChange={(t) => patch(selectedGesture.id, { t })}
									/>
								</Row>
								<Row label="Duration (s)">
									<NumberField
										value={gestureDuration(selectedGesture)}
										step={0.05}
										onChange={(d) => patch(selectedGesture.id, { duration: Math.max(0.05, d) })}
									/>
								</Row>
								<div className="text-[var(--muted)]">
									Click the screen to move it. Pick a type above to change it.
								</div>
								<button
									type="button"
									className="text-red-600"
									onClick={() => remove(selectedGesture.id)}
								>
									Delete gesture
								</button>
							</div>
						) : (
							<div className="mt-2 text-[var(--muted)]">
								{gestures.length} gesture{gestures.length === 1 ? "" : "s"}. Select a marker on the
								timeline to edit it.
							</div>
						)}
					</Section>

					<Section title="Hands">
						<div className="mb-2">
							<Segmented<HandStyle>
								value={settings.handStyle}
								options={[
									["clay3d", "Clay 3D"],
									["paper3d", "Paper 3D"],
									["sculpted", "Sculpted"],
									["soft", "Soft"],
									["glove", "Glove"],
									["illustrated", "Outlined"],
								]}
								onChange={(v) =>
									setSettings((st) => ({
										...st,
										handStyle: v,
										skin: v === "glove" ? "#ffffff" : v === "illustrated" ? "#c68863" : "#f0a878",
									}))
								}
							/>
						</div>
						<Segmented<HandMode>
							value={settings.mode}
							options={[
								["left", "Left hand"],
								["right", "Right hand"],
								["both", "Both"],
							]}
							onChange={(v) => update("mode", v)}
						/>
						<label className="mt-2 flex items-center gap-2">
							<input
								type="checkbox"
								checked={settings.showHands}
								onChange={(e) => update("showHands", e.target.checked)}
							/>
							Show hands
						</label>
						<Swatches colors={SKINS} value={settings.skin} onChange={(c) => update("skin", c)} />
					</Section>

					<Section title="Device">
						<Segmented<DeviceStyle>
							value={settings.device}
							options={[
								["iphone", "iPhone"],
								["android", "Android"],
								["minimal", "Minimal"],
							]}
							onChange={(v) => update("device", v)}
						/>
						<Swatches
							colors={FRAMES}
							value={settings.frameColor}
							onChange={(c) => update("frameColor", c)}
						/>
						<label className="mt-2 flex items-center gap-2">
							<input
								type="checkbox"
								checked={settings.statusBar}
								onChange={(e) => update("statusBar", e.target.checked)}
							/>
							Add status bar (9:41, signal, battery)
						</label>
					</Section>

					<Section title="Touch indicator">
						<Segmented<TouchStyle>
							value={settings.touchStyle}
							options={[
								["circle", "Circle"],
								["ripple", "Ripple"],
								["none", "None"],
							]}
							onChange={(v) => update("touchStyle", v)}
						/>
						<Swatches
							colors={["#ffffff", "#111111", "#10b981", "#3b82f6", "#f43f5e"]}
							value={settings.touchColor}
							onChange={(c) => update("touchColor", c)}
						/>
					</Section>

					<Section title="Background">
						<div className="flex flex-wrap gap-1.5">
							{BACKGROUNDS.map((bg) => (
								<button
									type="button"
									key={bg.join()}
									onClick={() => update("background", bg)}
									className={`h-7 w-7 rounded-full border ${settings.background.join() === bg.join() ? "ring-2 ring-[var(--brand)]" : "border-[var(--border)]"}`}
									style={{ background: `radial-gradient(circle at 50% 30%, ${bg[0]}, ${bg[1]})` }}
								/>
							))}
							<input
								type="color"
								value={settings.background[0]}
								onChange={(e) => update("background", [e.target.value, settings.background[1]])}
							/>
							<input
								type="color"
								value={settings.background[1]}
								onChange={(e) => update("background", [settings.background[0], e.target.value])}
							/>
						</div>
						<div className="mt-2 flex items-center gap-2">
							<label className="cursor-pointer rounded-md border border-[var(--border)] px-2.5 py-1 hover:bg-[var(--surface-1)]">
								{backdrop ? "Replace image / video" : "Image or video…"}
								<input
									type="file"
									accept="image/*,video/*"
									className="hidden"
									onChange={(e) => {
										const f = e.target.files?.[0];
										if (!f) return;
										setBackdrop((old) => {
											if (old) URL.revokeObjectURL(old.url);
											return {
												file: f,
												url: URL.createObjectURL(f),
												video: f.type.startsWith("video/"),
											};
										});
										dirtyRef.current = true;
									}}
								/>
							</label>
							{backdrop && (
								<button
									type="button"
									className="text-[var(--muted)] underline"
									onClick={() => {
										URL.revokeObjectURL(backdrop.url);
										setBackdrop(null);
										dirtyRef.current = true;
									}}
								>
									Remove
								</button>
							)}
						</div>
						{backdrop && (
							<Row label="Blur">
								<input
									type="range"
									min={0}
									max={40}
									step={1}
									value={settings.backdropBlur}
									onChange={(e) => update("backdropBlur", Number(e.target.value))}
									className="h-1.5 w-40 rounded-full bg-[var(--surface-2)] [&::-webkit-slider-thumb]:!bg-[var(--brand)] [&::-webkit-slider-thumb]:!border-[var(--brand)]"
								/>
							</Row>
						)}
					</Section>

					<Section title="Canvas">
						<Segmented<string>
							value={`${settings.width}x${settings.height}`}
							options={ASPECTS.map((a) => [`${a.w}x${a.h}`, a.label] as [string, string])}
							onChange={(v) => {
								const [w, h] = v.split("x").map(Number);
								setSettings((s) => ({ ...s, width: w, height: h }));
							}}
						/>
						<Row label="Zoom">
							<input
								type="range"
								className="h-1.5 w-40 rounded-full bg-[var(--surface-2)] [&::-webkit-slider-thumb]:!bg-[var(--brand)] [&::-webkit-slider-thumb]:!border-[var(--brand)]"
								min={0.6}
								max={1.8}
								step={0.01}
								value={settings.zoom}
								onChange={(e) => update("zoom", Number(e.target.value))}
							/>
						</Row>
						<Row label="Tilt">
							<input
								type="range"
								className="h-1.5 w-40 rounded-full bg-[var(--surface-2)] [&::-webkit-slider-thumb]:!bg-[var(--brand)] [&::-webkit-slider-thumb]:!border-[var(--brand)]"
								min={0}
								max={1}
								step={0.01}
								value={settings.tilt}
								onChange={(e) => update("tilt", Number(e.target.value))}
							/>
						</Row>
					</Section>
				</aside>
			</div>

			{url && (
				<video
					ref={videoRef}
					src={url}
					className="hidden"
					playsInline
					loop
					muted={!!demo && file?.name === demo.name}
					autoPlay={!!demo && file?.name === demo.name}
					onLoadedMetadata={(e) => {
						const v = e.currentTarget;
						setDuration(v.duration);
						setVideoSize({ w: v.videoWidth, h: v.videoHeight });
					}}
					onPlay={() => setPlaying(true)}
					onPause={() => setPlaying(false)}
				/>
			)}
			{backdrop?.video && (
				<video
					ref={backdropVideo}
					src={backdrop.url}
					className="hidden"
					muted
					loop
					playsInline
					onLoadedData={() => {
						dirtyRef.current = true;
					}}
				/>
			)}
			{backdrop && !backdrop.video && (
				<img
					ref={backdropImg}
					src={backdrop.url}
					alt=""
					className="hidden"
					onLoad={() => {
						dirtyRef.current = true;
					}}
				/>
			)}
		</div>
	);
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<section className="mb-5">
			<h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
				{title}
			</h3>
			{children}
		</section>
	);
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<label className="mt-2 flex items-center justify-between gap-3">
			<span className="text-[var(--muted)]">{label}</span>
			{children}
		</label>
	);
}

function NumberField({
	value,
	step,
	onChange,
}: {
	value: number;
	step: number;
	onChange: (v: number) => void;
}) {
	return (
		<input
			type="number"
			step={step}
			value={Number(value.toFixed(2))}
			onChange={(e) => Number.isFinite(e.target.valueAsNumber) && onChange(e.target.valueAsNumber)}
			className="w-20 rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-right"
		/>
	);
}

function Segmented<T extends string>({
	value,
	options,
	onChange,
}: {
	value: T;
	options: [T, string][];
	onChange: (v: T) => void;
}) {
	return (
		<div className="flex flex-wrap rounded-md bg-[var(--surface-1)] p-0.5">
			{options.map(([v, label]) => (
				<button
					type="button"
					key={v}
					onClick={() => onChange(v)}
					className={`min-w-[30%] flex-1 rounded px-2 py-1 ${v === value ? "bg-[var(--surface)] font-medium shadow-sm" : "text-[var(--muted)]"}`}
				>
					{label}
				</button>
			))}
		</div>
	);
}

function Swatches({
	colors,
	value,
	onChange,
}: {
	colors: string[];
	value: string;
	onChange: (c: string) => void;
}) {
	return (
		<div className="mt-2 flex flex-wrap items-center gap-1.5">
			{colors.map((c) => (
				<button
					type="button"
					key={c}
					aria-label={c}
					onClick={() => onChange(c)}
					className={`h-6 w-6 rounded-full border border-black/10 ${c === value ? "ring-2 ring-[var(--brand)] ring-offset-1" : ""}`}
					style={{ background: c }}
				/>
			))}
			<input
				type="color"
				value={value}
				onChange={(e) => onChange(e.target.value)}
				className="h-6 w-8"
			/>
		</div>
	);
}
