import {
	Download,
	Film,
	Image as ImageIcon,
	Maximize2,
	Pause,
	Play,
	Plus,
	RotateCcw,
	Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { exportVideo, thumbnails } from "./media";
import { DEFAULT_SETTINGS, type DeviceStyle, StudioScene, type StudioSettings } from "./scene";

// Deep purple, space black, silver, natural titanium, desert gold, blue.
const FRAMES = ["#4b4255", "#2b2b2e", "#d9d9de", "#b8b2a7", "#d8c2a0", "#3b4a6b"];
const BACKGROUNDS: [string, string][] = [
	["#2a2d8f", "#0d0f3a"],
	["#f4f5f7", "#b9bec7"],
	["#3a2a20", "#120c09"],
	["#10b981", "#064e3b"],
	["#fde2e4", "#f8b4c0"],
	["#111111", "#000000"],
	["#ffffff", "#ffffff"],
];
const ASPECTS: { label: string; w: number; h: number }[] = [
	{ label: "9:16", w: 1080, h: 1920 },
	{ label: "4:5", w: 1080, h: 1350 },
	{ label: "1:1", w: 1080, h: 1080 },
	{ label: "16:9", w: 1920, h: 1080 },
];
/** Camera angle presets: rotation X, Y, Z in degrees. */
const ANGLES: { label: string; rot: [number, number, number] }[] = [
	{ label: "Front", rot: [0, 0, 0] },
	{ label: "Left", rot: [0, 28, 0] },
	{ label: "Right", rot: [0, -28, 0] },
	{ label: "Hero", rot: [12, -22, 6] },
	{ label: "Tilt back", rot: [-24, 0, 0] },
	{ label: "Back", rot: [0, 180, 0] },
];
const PREVIEW_SCALE = 0.5;
const SETTINGS_KEY = "mobile-studio:settings";
const ACCENT = "#ff6b57";

/** A recording to open on start (used by the web demo). */
export interface StudioDemo {
	url: string;
	name: string;
	/** Optional image or video shown behind the phone. */
	backdrop?: string;
}

interface Clip {
	file: File;
	url: string;
	thumbs: string[];
}

interface Backdrop {
	file: File;
	url: string;
	video: boolean;
}

type LeftTab = "media" | "background";
type RightTab = "camera" | "device" | "canvas";

function loadSettings(): StudioSettings {
	try {
		const raw = localStorage.getItem(SETTINGS_KEY);
		return raw
			? { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<StudioSettings>) }
			: DEFAULT_SETTINGS;
	} catch {
		return DEFAULT_SETTINGS;
	}
}

function formatTime(t: number) {
	const m = Math.floor(t / 60);
	const s = Math.floor(t % 60);
	return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function MobileStudio({ demo }: { demo?: StudioDemo } = {}) {
	const [clips, setClips] = useState<Clip[]>([]);
	const [active, setActive] = useState(0);
	const [settings, setSettings] = useState<StudioSettings>(loadSettings);
	const [duration, setDuration] = useState(0);
	const [time, setTime] = useState(0);
	const [playing, setPlaying] = useState(false);
	const [videoSize, setVideoSize] = useState({ w: 886, h: 1920 });
	const [backdrop, setBackdrop] = useState<Backdrop | null>(null);
	const [busy, setBusy] = useState<number | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [leftTab, setLeftTab] = useState<LeftTab>("media");
	const [rightTab, setRightTab] = useState<RightTab>("camera");

	const clip = clips[active] ?? null;
	const videoRef = useRef<HTMLVideoElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const stageRef = useRef<HTMLDivElement>(null);
	const sceneRef = useRef<StudioScene | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const backdropImg = useRef<HTMLImageElement>(null);
	const backdropVideo = useRef<HTMLVideoElement>(null);
	const dirtyRef = useRef(true);

	const update = <K extends keyof StudioSettings>(key: K, value: StudioSettings[K]) =>
		setSettings((s) => ({ ...s, [key]: value }));

	// --- scene and render loop: draws only when something changed
	useEffect(() => {
		if (!canvasRef.current) return;
		const scene = new StudioScene(canvasRef.current);
		sceneRef.current = scene;
		let raf = 0;
		let drawn = { t: -1, ready: false };
		const loop = () => {
			const v = videoRef.current;
			const ready = !!v && v.readyState >= 2;
			const t = v?.currentTime ?? 0;
			const bgv = backdropVideo.current;
			const bgImg = backdropImg.current;
			const bgPlaying = !!bgv && !bgv.paused;
			if (dirtyRef.current || t !== drawn.t || ready !== drawn.ready || bgPlaying) {
				dirtyRef.current = false;
				drawn = { t, ready };
				const bg =
					bgv && bgv.readyState >= 2 ? bgv : bgImg?.complete && bgImg.naturalWidth ? bgImg : null;
				scene.render(ready ? (v as HTMLVideoElement) : null, bg);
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
			videoSize.w,
			videoSize.h,
		);
		dirtyRef.current = true;
		try {
			localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
		} catch {
			// Remembering settings is a convenience only.
		}
	}, [settings, videoSize]);

	// --- media
	const addClip = useCallback((f: File) => {
		setError(null);
		const url = URL.createObjectURL(f);
		let index = 0;
		setClips((cs) => {
			index = cs.length;
			return [...cs, { file: f, url, thumbs: [] }];
		});
		setActive(index);
		setPlaying(false);
		thumbnails(f, 14)
			.then((thumbs) => setClips((cs) => cs.map((c) => (c.url === url ? { ...c, thumbs } : c))))
			.catch(() => {
				// Thumbnails are decoration; the clip still plays without them.
			});
	}, []);

	const removeClip = (i: number) => {
		setClips((cs) => {
			URL.revokeObjectURL(cs[i].url);
			return cs.filter((_, k) => k !== i);
		});
		setActive((a) => Math.max(0, a > i ? a - 1 : a === i ? 0 : a));
	};

	const setBackdropFile = useCallback((f: File | null) => {
		setBackdrop((old) => {
			if (old) URL.revokeObjectURL(old.url);
			return f
				? { file: f, url: URL.createObjectURL(f), video: f.type.startsWith("video/") }
				: null;
		});
		dirtyRef.current = true;
	}, []);

	useEffect(() => {
		if (!demo) return;
		let cancelled = false;
		const get = (u: string, name: string) =>
			fetch(u)
				.then((r) => r.blob())
				.then((b) => new File([b], name, { type: b.type }));
		get(demo.url, demo.name)
			.then((f) => !cancelled && addClip(f))
			.then(() => (demo.backdrop ? get(demo.backdrop, "backdrop.jpg") : null))
			.then((f) => !cancelled && f && setBackdropFile(f))
			.catch((err) => setError(`Couldn't load the demo: ${(err as Error).message}`));
		return () => {
			cancelled = true;
		};
	}, [demo, addClip, setBackdropFile]);

	const onDrop = (e: React.DragEvent) => {
		e.preventDefault();
		for (const f of Array.from(e.dataTransfer.files)) {
			if (f.type.startsWith("video/")) addClip(f);
		}
	};

	// --- playback (a background video follows the recording)
	const togglePlay = useCallback(() => {
		const v = videoRef.current;
		if (!v) return;
		if (v.paused) void v.play();
		else v.pause();
	}, []);

	useEffect(() => {
		const bgv = backdropVideo.current;
		if (!bgv) return;
		if (playing) void bgv.play().catch(() => {});
		else bgv.pause();
	}, [playing, backdrop]);

	const seek = (t: number) => {
		const v = videoRef.current;
		if (!v) return;
		v.currentTime = Math.min(Math.max(0, t), duration || 0);
		const bgv = backdropVideo.current;
		if (bgv?.duration) bgv.currentTime = v.currentTime % bgv.duration;
	};

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.target as HTMLElement).closest("input, select, textarea, button")) return;
			if (e.code === "Space") {
				e.preventDefault();
				togglePlay();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [togglePlay]);

	// --- export
	const runExport = async () => {
		if (!clip) return;
		videoRef.current?.pause();
		const ctl = new AbortController();
		abortRef.current = ctl;
		setBusy(0);
		try {
			const blob = await exportVideo(
				clip.file,
				settings,
				setBusy,
				ctl.signal,
				backdrop?.file ?? null,
			);
			const a = document.createElement("a");
			a.href = URL.createObjectURL(blob);
			a.download = `${clip.file.name.replace(/\.[^.]+$/, "")}-mockup.mp4`;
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

	return (
		<div
			className="flex h-screen w-screen select-none flex-col gap-3 bg-[#ececec] p-3 text-[13px] text-[#1b1b1f]"
			onDragOver={(e) => e.preventDefault()}
			onDrop={onDrop}
		>
			{/* Top bar */}
			<header className="flex h-12 shrink-0 items-center rounded-2xl bg-[#fafafa] px-4 [-webkit-app-region:drag]">
				<div className="flex items-center gap-2 pl-16 text-[15px] font-semibold">
					Mobile<span className="font-normal text-[#8a8a8f]">Studio</span>
				</div>
				<div className="mx-auto truncate text-[#55555a]">{clip?.file.name ?? "Untitled"}</div>
				<button
					type="button"
					disabled={!clip || busy !== null}
					onClick={runExport}
					className="flex items-center gap-1.5 rounded-full bg-[#111] px-4 py-2 font-medium text-white disabled:opacity-40 [-webkit-app-region:no-drag]"
				>
					<Download size={15} /> Export
				</button>
			</header>

			<div className="flex min-h-0 flex-1 gap-3">
				{/* Icon rail */}
				<nav className="flex w-[72px] shrink-0 flex-col gap-1 rounded-2xl bg-[#f4f4f5] p-2">
					<RailButton
						icon={<Film size={18} />}
						label="Media"
						on={leftTab === "media"}
						onClick={() => setLeftTab("media")}
					/>
					<RailButton
						icon={<ImageIcon size={18} />}
						label="Background"
						on={leftTab === "background"}
						onClick={() => setLeftTab("background")}
					/>
				</nav>

				{/* Left panel */}
				<section className="flex w-56 shrink-0 flex-col overflow-y-auto rounded-2xl bg-[#f4f4f5] p-3">
					{leftTab === "media" ? (
						<>
							<label className="mb-3 flex cursor-pointer items-center gap-1.5 font-medium">
								<Plus size={15} /> Import recording
								<input
									type="file"
									accept="video/*"
									multiple
									className="hidden"
									onChange={(e) => {
										for (const f of Array.from(e.target.files ?? [])) addClip(f);
										e.target.value = "";
									}}
								/>
							</label>
							{clips.length === 0 && (
								<p className="text-[#8a8a8f]">
									Drop 9:16 screen recordings here or anywhere in the window.
								</p>
							)}
							<div className="flex flex-col gap-3">
								{clips.map((c, i) => (
									<div key={c.url} className="group">
										<button
											type="button"
											onClick={() => setActive(i)}
											className={`relative block w-full overflow-hidden rounded-xl bg-[#e4e4e7] ${i === active ? "ring-2 ring-[#111]" : ""}`}
											style={{ aspectRatio: "16 / 10" }}
										>
											{c.thumbs[0] && (
												<img src={c.thumbs[0]} alt="" className="h-full w-full object-cover" />
											)}
											{i === active && (
												<span className="absolute left-2 top-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] text-white">
													In use
												</span>
											)}
										</button>
										<div className="mt-1 flex items-center justify-between text-[#55555a]">
											<span className="truncate">{c.file.name}</span>
											<button
												type="button"
												aria-label={`Remove ${c.file.name}`}
												onClick={() => removeClip(i)}
												className="opacity-0 group-hover:opacity-100"
											>
												<Trash2 size={14} />
											</button>
										</div>
									</div>
								))}
							</div>
						</>
					) : (
						<>
							<Label>Gradient</Label>
							<div className="flex flex-wrap items-center gap-1.5">
								{BACKGROUNDS.map((bg) => (
									<button
										type="button"
										key={bg.join()}
										aria-label={bg.join(" to ")}
										onClick={() => update("background", bg)}
										className={`h-8 w-8 rounded-full border border-black/10 ${settings.background.join() === bg.join() && !backdrop ? "ring-2 ring-[#111] ring-offset-2" : ""}`}
										style={{ background: `radial-gradient(circle at 50% 30%, ${bg[0]}, ${bg[1]})` }}
									/>
								))}
							</div>
							<div className="mt-2 flex items-center gap-2 text-[#55555a]">
								<input
									type="color"
									aria-label="Inner colour"
									value={settings.background[0]}
									onChange={(e) => update("background", [e.target.value, settings.background[1]])}
								/>
								<input
									type="color"
									aria-label="Outer colour"
									value={settings.background[1]}
									onChange={(e) => update("background", [settings.background[0], e.target.value])}
								/>
								Custom
							</div>
							<Label>Image or video</Label>
							<label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#c7c7cc] bg-white px-3 py-3 text-[#55555a] hover:bg-[#fafafa]">
								<Plus size={15} /> {backdrop ? "Replace" : "Choose file"}
								<input
									type="file"
									accept="image/*,video/*"
									className="hidden"
									onChange={(e) => setBackdropFile(e.target.files?.[0] ?? null)}
								/>
							</label>
							{backdrop && (
								<>
									<button
										type="button"
										onClick={() => setBackdropFile(null)}
										className="mt-2 self-start text-[#8a8a8f] underline"
									>
										Remove background
									</button>
									<Slider
										label="Size"
										value={settings.backdropScale}
										min={0.5}
										max={2.5}
										step={0.01}
										format={(v) => `${Math.round(v * 100)}%`}
										onChange={(v) => update("backdropScale", v)}
									/>
									<Slider
										label="Blur"
										value={settings.backdropBlur}
										min={0}
										max={40}
										step={1}
										format={(v) => `${v}px`}
										onChange={(v) => update("backdropBlur", v)}
									/>
								</>
							)}
						</>
					)}
				</section>

				{/* Centre: player and timeline */}
				<div className="flex min-w-0 flex-1 flex-col gap-3">
					<div className="flex min-h-0 flex-1 flex-col rounded-2xl bg-[#f4f4f5]">
						<div className="px-4 pt-3 font-medium text-[#8a8a8f]">Preview</div>
						<div
							ref={stageRef}
							className="relative flex min-h-0 flex-1 items-center justify-center p-4"
						>
							<canvas
								ref={canvasRef}
								style={{ aspectRatio: `${settings.width} / ${settings.height}` }}
								className="max-h-full max-w-full rounded-lg shadow-[0_12px_40px_rgba(0,0,0,0.12)]"
							/>
							{!clip && (
								<div className="pointer-events-none absolute inset-0 flex items-center justify-center">
									<div className="rounded-2xl bg-white/90 px-6 py-4 text-center shadow-lg">
										<div className="text-[15px] font-semibold">Drop a screen recording</div>
										<div className="text-[#8a8a8f]">or use Import recording on the left</div>
									</div>
								</div>
							)}
							{busy !== null && (
								<div className="absolute inset-0 flex items-center justify-center bg-white/60 backdrop-blur-sm">
									<div className="w-72 rounded-2xl bg-white p-4 shadow-xl">
										<div className="mb-2 font-medium">Exporting… {Math.round(busy * 100)}%</div>
										<div className="h-1.5 overflow-hidden rounded-full bg-[#e5e5ea]">
											<div
												className="h-full"
												style={{ width: `${busy * 100}%`, background: ACCENT }}
											/>
										</div>
										<button
											type="button"
											className="mt-3 text-[#8a8a8f] underline"
											onClick={() => abortRef.current?.abort()}
										>
											Cancel
										</button>
									</div>
								</div>
							)}
						</div>
						<div className="flex items-center gap-3 px-4 pb-3">
							<span className="tabular-nums">
								<b>{formatTime(time)}</b>{" "}
								<span className="text-[#8a8a8f]">/ {formatTime(duration)}</span>
							</span>
							{error && (
								<button
									type="button"
									className="truncate text-red-600"
									onClick={() => setError(null)}
								>
									{error}
								</button>
							)}
							<div className="ml-auto flex items-center gap-3 text-[#55555a]">
								<button
									type="button"
									aria-label={playing ? "Pause" : "Play"}
									disabled={!clip}
									onClick={togglePlay}
								>
									{playing ? <Pause size={17} /> : <Play size={17} />}
								</button>
								<button
									type="button"
									aria-label="Full screen"
									onClick={() => void stageRef.current?.requestFullscreen().catch(() => {})}
								>
									<Maximize2 size={16} />
								</button>
							</div>
						</div>
					</div>

					<Timeline clip={clip} duration={duration} time={time} onSeek={seek} />
				</div>

				{/* Right: properties */}
				<aside className="flex w-72 shrink-0 flex-col overflow-y-auto rounded-2xl bg-[#f4f4f5] p-3">
					<Segmented<RightTab>
						value={rightTab}
						options={[
							["camera", "Camera"],
							["device", "Device"],
							["canvas", "Canvas"],
						]}
						onChange={setRightTab}
					/>
					{rightTab === "camera" && (
						<>
							<Label>Angle</Label>
							<div className="grid grid-cols-3 gap-1.5">
								{ANGLES.map((a) => {
									const on =
										settings.rotX === a.rot[0] &&
										settings.rotY === a.rot[1] &&
										settings.rotZ === a.rot[2];
									return (
										<button
											type="button"
											key={a.label}
											onClick={() =>
												setSettings((s) => ({
													...s,
													rotX: a.rot[0],
													rotY: a.rot[1],
													rotZ: a.rot[2],
												}))
											}
											className={`rounded-lg px-1.5 py-1.5 text-[12px] ${on ? "bg-white font-medium shadow-sm" : "bg-[#e9e9ec] text-[#55555a]"}`}
										>
											{a.label}
										</button>
									);
								})}
							</div>
							<Slider
								label="Zoom"
								value={settings.zoom}
								min={0.5}
								max={2.5}
								step={0.01}
								format={(v) => `${Math.round(v * 100)}%`}
								onChange={(v) => update("zoom", v)}
							/>
							<Slider
								label="Tilt"
								value={settings.rotX}
								min={-60}
								max={60}
								step={0.5}
								format={(v) => `${Math.round(v)}°`}
								onChange={(v) => update("rotX", v)}
							/>
							<Slider
								label="Turn"
								value={settings.rotY}
								min={-180}
								max={180}
								step={0.5}
								format={(v) => `${Math.round(v)}°`}
								onChange={(v) => update("rotY", v)}
							/>
							<Slider
								label="Roll"
								value={settings.rotZ}
								min={-45}
								max={45}
								step={0.5}
								format={(v) => `${Math.round(v)}°`}
								onChange={(v) => update("rotZ", v)}
							/>
							<Slider
								label="Move horizontally"
								value={settings.panX}
								min={-1}
								max={1}
								step={0.01}
								format={(v) => `${Math.round(v * 100)}`}
								onChange={(v) => update("panX", v)}
							/>
							<Slider
								label="Move vertically"
								value={settings.panY}
								min={-1}
								max={1}
								step={0.01}
								format={(v) => `${Math.round(v * 100)}`}
								onChange={(v) => update("panY", v)}
							/>
							<button
								type="button"
								className="mt-4 flex items-center gap-1.5 self-start text-[#55555a]"
								onClick={() =>
									setSettings((s) => ({
										...s,
										zoom: 1,
										rotX: 0,
										rotY: 0,
										rotZ: 0,
										panX: 0,
										panY: 0,
									}))
								}
							>
								<RotateCcw size={14} /> Reset camera
							</button>
						</>
					)}
					{rightTab === "device" && (
						<>
							<Label>Model</Label>
							<Segmented<DeviceStyle>
								value={settings.device}
								options={[
									["iphone", "iPhone Pro"],
									["flat", "No island"],
								]}
								onChange={(v) => update("device", v)}
							/>
							<Label>Finish</Label>
							<div className="flex flex-wrap items-center gap-1.5">
								{FRAMES.map((c) => (
									<button
										type="button"
										key={c}
										aria-label={c}
										onClick={() => update("frameColor", c)}
										className={`h-7 w-7 rounded-full border border-black/10 ${c === settings.frameColor ? "ring-2 ring-[#111] ring-offset-2" : ""}`}
										style={{ background: c }}
									/>
								))}
								<input
									type="color"
									aria-label="Custom finish"
									value={settings.frameColor}
									onChange={(e) => update("frameColor", e.target.value)}
									className="h-7 w-9"
								/>
							</div>
							<Toggle
								label="Status bar"
								value={settings.statusBar}
								onChange={(v) => update("statusBar", v)}
							/>
							<Toggle
								label="Glass reflection"
								value={settings.glare}
								onChange={(v) => update("glare", v)}
							/>
							<Slider
								label="Shadow"
								value={settings.shadow}
								min={0}
								max={1}
								step={0.01}
								format={(v) => `${Math.round(v * 100)}%`}
								onChange={(v) => update("shadow", v)}
							/>
						</>
					)}
					{rightTab === "canvas" && (
						<>
							<Label>Aspect ratio</Label>
							<Segmented<string>
								value={`${settings.width}x${settings.height}`}
								options={ASPECTS.map((a) => [`${a.w}x${a.h}`, a.label] as [string, string])}
								onChange={(v) => {
									const [w, h] = v.split("x").map(Number);
									setSettings((s) => ({ ...s, width: w, height: h }));
								}}
							/>
							<p className="mt-2 text-[#8a8a8f]">
								Export size {settings.width} × {settings.height}, 30 fps, MP4.
							</p>
						</>
					)}
				</aside>
			</div>

			{clip && (
				<video
					key={clip.url}
					ref={videoRef}
					src={clip.url}
					className="hidden"
					playsInline
					loop
					muted={!!demo && clip.file.name === demo.name}
					autoPlay={!!demo && clip.file.name === demo.name}
					onLoadedMetadata={(e) => {
						const v = e.currentTarget;
						setDuration(v.duration);
						setVideoSize({ w: v.videoWidth, h: v.videoHeight });
						dirtyRef.current = true;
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

/** Time ruler, filmstrip of the recording, and a draggable playhead. */
function Timeline({
	clip,
	duration,
	time,
	onSeek,
}: {
	clip: Clip | null;
	duration: number;
	time: number;
	onSeek: (t: number) => void;
}) {
	const trackRef = useRef<HTMLDivElement>(null);
	const at = (clientX: number) => {
		const r = trackRef.current?.getBoundingClientRect();
		if (!r || !duration) return 0;
		return Math.min(Math.max(0, (clientX - r.left) / r.width), 1) * duration;
	};
	const drag = (e: React.PointerEvent) => {
		onSeek(at(e.clientX));
		const move = (ev: PointerEvent) => onSeek(at(ev.clientX));
		const up = () => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	};
	// About six labels, on a round step.
	const step = [1, 2, 5, 10, 15, 30, 60].find((s) => duration / s <= 6) ?? 120;
	const labels = duration
		? Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => i * step)
		: [];
	const pct = duration ? (time / duration) * 100 : 0;

	return (
		<div className="shrink-0 rounded-2xl bg-[#f4f4f5] px-4 pb-4 pt-3">
			<div ref={trackRef} className="relative cursor-pointer" onPointerDown={drag}>
				{/* Ruler */}
				<div className="relative mb-2 h-7 rounded-full bg-[#e4e4e7]">
					{labels.map((s) => (
						<span
							key={s}
							className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 tabular-nums text-[11px] text-[#8a8a8f]"
							style={{ left: `${Math.min(97, Math.max(3, (s / duration) * 100))}%` }}
						>
							{formatTime(s)}
						</span>
					))}
				</div>
				{/* Filmstrip */}
				<div className="flex h-16 overflow-hidden rounded-xl border-[3px] border-[#111] bg-[#d4d4d8]">
					{clip?.thumbs.map((src) => (
						<img
							key={src.slice(-24)}
							src={src}
							alt=""
							className="h-full min-w-0 flex-1 object-cover"
							draggable={false}
						/>
					))}
				</div>
				{/* Playhead */}
				{duration > 0 && (
					<div
						className="pointer-events-none absolute -top-2 bottom-[-6px] w-0"
						style={{ left: `${pct}%` }}
					>
						<div
							className="absolute -left-[9px] top-0 h-[18px] w-[18px] rounded-full rounded-br-none"
							style={{ background: ACCENT, transform: "rotate(45deg)" }}
						/>
						<div
							className="absolute -left-px top-3 bottom-0 w-[2px]"
							style={{ background: ACCENT }}
						/>
					</div>
				)}
			</div>
		</div>
	);
}

function RailButton({
	icon,
	label,
	on,
	onClick,
}: {
	icon: React.ReactNode;
	label: string;
	on: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			className={`flex flex-col items-center gap-1 rounded-xl py-2.5 text-[11px] ${on ? "bg-white font-medium shadow-sm" : "text-[#6e6e73] hover:bg-white/60"}`}
		>
			{icon}
			{label}
		</button>
	);
}

function Label({ children }: { children: React.ReactNode }) {
	return <div className="mb-2 mt-4 text-[#55555a]">{children}</div>;
}

function Slider({
	label,
	value,
	min,
	max,
	step,
	format,
	onChange,
}: {
	label: string;
	value: number;
	min: number;
	max: number;
	step: number;
	format: (v: number) => string;
	onChange: (v: number) => void;
}) {
	const pct = ((value - min) / (max - min)) * 100;
	return (
		<label className="mt-4 block">
			<div className="mb-1.5 flex items-center justify-between text-[#55555a]">
				{label}
				<span className="rounded-md bg-white px-1.5 py-0.5 tabular-nums text-[#1b1b1f] shadow-sm">
					{format(value)}
				</span>
			</div>
			<input
				type="range"
				min={min}
				max={max}
				step={step}
				value={value}
				onChange={(e) => onChange(Number(e.target.value))}
				className="h-1.5 w-full rounded-full [&::-webkit-slider-thumb]:!h-4 [&::-webkit-slider-thumb]:!w-4 [&::-webkit-slider-thumb]:!border-[3px] [&::-webkit-slider-thumb]:!border-[#ff6b57] [&::-webkit-slider-thumb]:!bg-white [&::-webkit-slider-thumb]:!shadow-none"
				style={{ background: `linear-gradient(to right, ${ACCENT} ${pct}%, #e2e2e6 ${pct}%)` }}
			/>
		</label>
	);
}

function Toggle({
	label,
	value,
	onChange,
}: {
	label: string;
	value: boolean;
	onChange: (v: boolean) => void;
}) {
	return (
		<div className="mt-4 flex items-center justify-between">
			<span>{label}</span>
			<button
				type="button"
				role="switch"
				aria-checked={value}
				aria-label={label}
				onClick={() => onChange(!value)}
				className="relative h-6 w-11 rounded-full transition-colors"
				style={{ background: value ? ACCENT : "#d4d4d8" }}
			>
				<span
					className="absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-[left]"
					style={{ left: value ? 22 : 2 }}
				/>
			</button>
		</div>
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
		<div className="flex rounded-xl bg-[#e4e4e7] p-1">
			{options.map(([v, label]) => (
				<button
					type="button"
					key={v}
					onClick={() => onChange(v)}
					className={`flex-1 rounded-lg px-2 py-1.5 ${v === value ? "bg-white font-medium shadow-sm" : "text-[#6e6e73]"}`}
				>
					{label}
				</button>
			))}
		</div>
	);
}
