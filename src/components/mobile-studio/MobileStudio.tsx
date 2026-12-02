import {
	ChevronLeft,
	ChevronRight,
	Diamond,
	Download,
	Film,
	Image as ImageIcon,
	Maximize2,
	MousePointerClick,
	Music,
	Pause,
	Play,
	Plus,
	RotateCcw,
	Trash2,
	ZoomIn,
	ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { audioPeaks, exportVideo, thumbnails } from "./media";
import { DEFAULT_SETTINGS, type DeviceStyle, StudioScene, type StudioSettings } from "./scene";
import {
	type Ease,
	type Keyframe,
	keyframeAt,
	type Motion,
	motionAt,
	newId,
	pickMotion,
	type Tap,
	tapVisuals,
} from "./timeline";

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
const AMBER = "#f5a524";

/** A recording to open on start (used by the web demo). */
export interface StudioDemo {
	url: string;
	name: string;
	/** Optional image or video shown behind the phone. */
	backdrop?: string;
	/** Optional starting animation and taps. */
	keyframes?: Keyframe[];
	taps?: Tap[];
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

interface Track {
	file: File;
	url: string;
	peaks: number[];
	duration: number;
}

type LeftTab = "media" | "music" | "background";
type RightTab = "camera" | "device" | "canvas";
type Selection = { kind: "key" | "tap"; id: string } | null;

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

function formatTime(t: number, tenths = false) {
	const m = Math.floor(t / 60);
	const s = t % 60;
	const ss = tenths ? s.toFixed(1).padStart(4, "0") : String(Math.floor(s)).padStart(2, "0");
	return `${String(m).padStart(2, "0")}:${ss}`;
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
	// Project: animation, taps, trim and music.
	const [keyframes, setKeyframes] = useState<Keyframe[]>([]);
	const [taps, setTaps] = useState<Tap[]>([]);
	const [trim, setTrim] = useState<[number, number]>([0, 0]);
	const [music, setMusic] = useState<Track | null>(null);
	const [musicVolume, setMusicVolume] = useState(0.8);
	const [originalVolume, setOriginalVolume] = useState(1);
	const [selected, setSelected] = useState<Selection>(null);
	const [tapMode, setTapMode] = useState(false);

	const clip = clips[active] ?? null;
	const videoRef = useRef<HTMLVideoElement>(null);
	const audioRef = useRef<HTMLAudioElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const stageRef = useRef<HTMLDivElement>(null);
	const sceneRef = useRef<StudioScene | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const backdropImg = useRef<HTMLImageElement>(null);
	const backdropVideo = useRef<HTMLVideoElement>(null);
	const dirtyRef = useRef(true);
	// The render loop reads the latest project through this ref.
	const live = useRef({ settings, keyframes, taps, trim, musicVolume });
	live.current = { settings, keyframes, taps, trim, musicVolume };

	// biome-ignore lint/correctness/useExhaustiveDependencies: redraw whenever the project changes
	useEffect(() => {
		dirtyRef.current = true;
	}, [keyframes, taps, trim]);

	// --- scene and render loop: draws only when something changed
	useEffect(() => {
		if (!canvasRef.current) return;
		const scene = new StudioScene(canvasRef.current);
		sceneRef.current = scene;
		let raf = 0;
		let drawn = { t: -1, ready: false };
		const loop = () => {
			const v = videoRef.current;
			const p = live.current;
			const ready = !!v && v.readyState >= 2;
			// Playback stays inside the trim.
			if (v && !v.paused && p.trim[1] > p.trim[0] && v.currentTime >= p.trim[1] - 0.02) {
				v.currentTime = p.trim[0];
			}
			const t = v?.currentTime ?? 0;
			syncAudio(audioRef.current, v, t - p.trim[0], p.musicVolume);
			const bgv = backdropVideo.current;
			const bgImg = backdropImg.current;
			const bgPlaying = !!bgv && !bgv.paused;
			if (dirtyRef.current || t !== drawn.t || ready !== drawn.ready || bgPlaying) {
				dirtyRef.current = false;
				drawn = { t, ready };
				const bg =
					bgv && bgv.readyState >= 2 ? bgv : bgImg?.complete && bgImg.naturalWidth ? bgImg : null;
				scene.render(
					ready ? (v as HTMLVideoElement) : null,
					bg,
					motionAt(p.keyframes, t, p.settings),
					tapVisuals(p.taps, t),
				);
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

	useEffect(() => {
		if (videoRef.current) videoRef.current.volume = originalVolume;
	}, [originalVolume]);

	// --- motion: with keyframes, editing at the playhead creates or updates a keyframe there
	const motion = useMemo(() => motionAt(keyframes, time, settings), [keyframes, time, settings]);
	const setMotion = (patch: Partial<Motion>) => {
		if (keyframes.length === 0) {
			setSettings((s) => ({ ...s, ...patch }));
			return;
		}
		const here = keyframeAt(keyframes, time);
		if (here) {
			setKeyframes((ks) => ks.map((k) => (k.id === here.id ? { ...k, ...patch } : k)));
			setSelected({ kind: "key", id: here.id });
		} else {
			const k: Keyframe = { id: newId(), t: time, ease: "smooth", ...motion, ...patch };
			setKeyframes((ks) => [...ks, k]);
			setSelected({ kind: "key", id: k.id });
		}
	};
	const addKeyframe = () => {
		if (keyframeAt(keyframes, time)) return;
		const k: Keyframe = { id: newId(), t: time, ease: "smooth", ...pickMotion(motion) };
		setKeyframes((ks) => [...ks, k]);
		setSelected({ kind: "key", id: k.id });
	};
	const selectedKey =
		selected?.kind === "key" ? keyframes.find((k) => k.id === selected.id) : undefined;

	const deleteSelected = useCallback(() => {
		if (!selected) return;
		if (selected.kind === "key") setKeyframes((ks) => ks.filter((k) => k.id !== selected.id));
		else setTaps((ts) => ts.filter((t) => t.id !== selected.id));
		setSelected(null);
	}, [selected]);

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
		thumbnails(f, 16)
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

	const setMusicFile = useCallback((f: File | null) => {
		setMusic((old) => {
			if (old) URL.revokeObjectURL(old.url);
			return null;
		});
		if (!f) return;
		audioPeaks(f, 400)
			.then(({ peaks, duration }) =>
				setMusic({ file: f, url: URL.createObjectURL(f), peaks, duration }),
			)
			.catch(() => setError("Couldn't read that audio file."));
	}, []);

	useEffect(() => {
		if (!demo) return;
		let cancelled = false;
		const get = (u: string, name: string) =>
			fetch(u)
				.then((r) => r.blob())
				.then((b) => new File([b], name, { type: b.type }));
		get(demo.url, demo.name)
			.then((f) => {
				if (cancelled) return;
				addClip(f);
				if (demo.keyframes) setKeyframes(demo.keyframes);
				if (demo.taps) setTaps(demo.taps);
			})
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
			else if (f.type.startsWith("audio/")) setMusicFile(f);
		}
	};

	// --- playback
	const togglePlay = useCallback(() => {
		const v = videoRef.current;
		if (!v) return;
		if (v.paused) {
			v.muted = false;
			const [a, b] = live.current.trim;
			if (v.currentTime < a || v.currentTime >= b - 0.05) v.currentTime = a;
			void v.play();
		} else v.pause();
	}, []);

	useEffect(() => {
		const bgv = backdropVideo.current;
		if (!bgv) return;
		if (playing) void bgv.play().catch(() => {});
		else bgv.pause();
	}, [playing, backdrop]);

	const seek = useCallback(
		(t: number) => {
			const v = videoRef.current;
			if (!v) return;
			v.currentTime = Math.min(Math.max(0, t), duration || 0);
			const bgv = backdropVideo.current;
			if (bgv?.duration) bgv.currentTime = v.currentTime % bgv.duration;
		},
		[duration],
	);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.target as HTMLElement).closest("input, select, textarea")) return;
			if (e.code === "Space") {
				e.preventDefault();
				togglePlay();
			} else if (e.key === "Delete" || e.key === "Backspace") deleteSelected();
			else if (e.key === "Escape") {
				setSelected(null);
				setTapMode(false);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [togglePlay, deleteSelected]);

	const onStageClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
		if (!tapMode || !clip) return;
		const r = e.currentTarget.getBoundingClientRect();
		const hit = sceneRef.current?.pick(
			(e.clientX - r.left) / r.width,
			(e.clientY - r.top) / r.height,
		);
		if (!hit) return;
		const tap: Tap = { id: newId(), t: time, ...hit };
		setTaps((ts) => [...ts, tap]);
		setSelected({ kind: "tap", id: tap.id });
	};

	// --- export
	const runExport = async () => {
		if (!clip) return;
		videoRef.current?.pause();
		const ctl = new AbortController();
		abortRef.current = ctl;
		setBusy(0);
		try {
			const blob = await exportVideo(
				{
					file: clip.file,
					settings,
					trim: trim[1] > trim[0] ? trim : [0, duration],
					keyframes,
					taps,
					backdrop: backdrop?.file ?? null,
					music: music?.file ?? null,
					musicVolume,
					originalVolume,
				},
				setBusy,
				ctl.signal,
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

	const animating = keyframes.length > 0;
	const atKey = animating ? keyframeAt(keyframes, time) : undefined;
	const fmtDeg = (v: number) => `${Math.round(v)}°`;
	const fmtPct = (v: number) => `${Math.round(v * 100)}%`;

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
						icon={<Music size={18} />}
						label="Music"
						on={leftTab === "music"}
						onClick={() => setLeftTab("music")}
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
					{leftTab === "media" && (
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
					)}
					{leftTab === "music" && (
						<>
							<label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#c7c7cc] bg-white px-3 py-3 text-[#55555a] hover:bg-[#fafafa]">
								<Plus size={15} /> {music ? "Replace music" : "Add music"}
								<input
									type="file"
									accept="audio/*"
									className="hidden"
									onChange={(e) => setMusicFile(e.target.files?.[0] ?? null)}
								/>
							</label>
							{music && (
								<>
									<div className="mt-3 flex items-center gap-2 rounded-xl bg-white p-2.5 shadow-sm">
										<span className="grid h-8 w-8 place-items-center rounded-lg bg-[#ff7a3d] text-white">
											<Music size={15} />
										</span>
										<span className="min-w-0 flex-1 truncate">{music.file.name}</span>
										<button
											type="button"
											aria-label="Remove music"
											onClick={() => setMusicFile(null)}
										>
											<Trash2 size={14} className="text-[#8a8a8f]" />
										</button>
									</div>
									<Slider
										label="Music volume"
										value={musicVolume}
										min={0}
										max={1}
										step={0.01}
										format={fmtPct}
										onChange={setMusicVolume}
									/>
								</>
							)}
							<Slider
								label="Recording's own sound"
								value={originalVolume}
								min={0}
								max={1}
								step={0.01}
								format={fmtPct}
								onChange={setOriginalVolume}
							/>
							<p className="mt-3 text-[#8a8a8f]">
								Music starts with the trimmed clip, loops if short, and fades out at the end.
							</p>
						</>
					)}
					{leftTab === "background" && (
						<>
							<Label>Gradient</Label>
							<div className="flex flex-wrap items-center gap-1.5">
								{BACKGROUNDS.map((bg) => (
									<button
										type="button"
										key={bg.join()}
										aria-label={bg.join(" to ")}
										onClick={() => setSettings((s) => ({ ...s, background: bg }))}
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
									onChange={(e) =>
										setSettings((s) => ({ ...s, background: [e.target.value, s.background[1]] }))
									}
								/>
								<input
									type="color"
									aria-label="Outer colour"
									value={settings.background[1]}
									onChange={(e) =>
										setSettings((s) => ({ ...s, background: [s.background[0], e.target.value] }))
									}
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
										format={fmtPct}
										onChange={(v) => setSettings((s) => ({ ...s, backdropScale: v }))}
									/>
									<Slider
										label="Blur"
										value={settings.backdropBlur}
										min={0}
										max={40}
										step={1}
										format={(v) => `${v}px`}
										onChange={(v) => setSettings((s) => ({ ...s, backdropBlur: v }))}
									/>
								</>
							)}
						</>
					)}
				</section>

				{/* Centre: player */}
				<div className="flex min-w-0 flex-1 flex-col rounded-2xl bg-[#f4f4f5]">
					<div className="flex items-center px-4 pt-3 font-medium text-[#8a8a8f]">
						Preview
						{tapMode && (
							<span
								className="ml-2 rounded-full px-2 py-0.5 text-[11px] text-white"
								style={{ background: AMBER }}
							>
								Tap mode: click the screen to add a tap
							</span>
						)}
					</div>
					<div
						ref={stageRef}
						className="relative flex min-h-0 flex-1 items-center justify-center p-4"
					>
						<canvas
							ref={canvasRef}
							onClick={onStageClick}
							style={{ aspectRatio: `${settings.width} / ${settings.height}` }}
							className={`max-h-full max-w-full rounded-lg shadow-[0_12px_40px_rgba(0,0,0,0.12)] ${tapMode ? "cursor-crosshair" : ""}`}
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
							<b>{formatTime(time, true)}</b>{" "}
							<span className="text-[#8a8a8f]">/ {formatTime(duration, true)}</span>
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

				{/* Right: properties */}
				<aside className="flex w-72 shrink-0 flex-col overflow-y-auto rounded-2xl bg-[#f4f4f5] p-3">
					<Segmented<RightTab>
						value={rightTab}
						options={[
							["camera", "Motion"],
							["device", "Device"],
							["canvas", "Canvas"],
						]}
						onChange={setRightTab}
					/>
					{rightTab === "camera" && (
						<>
							<div className="mt-3 rounded-xl bg-white p-2.5 text-[12px] text-[#55555a] shadow-sm">
								{animating ? (
									atKey ? (
										<>
											<b style={{ color: AMBER }}>◆ Keyframe at {formatTime(atKey.t, true)}.</b>{" "}
											Changes update it.
										</>
									) : (
										<>
											Animating. Changing anything here adds a keyframe at {formatTime(time, true)}.
										</>
									)
								) : (
									<>Static. Press ◆ on the timeline to start animating the phone and camera.</>
								)}
							</div>
							<Label>Angle</Label>
							<div className="grid grid-cols-3 gap-1.5">
								{ANGLES.map((a) => {
									const on =
										motion.rotX === a.rot[0] &&
										motion.rotY === a.rot[1] &&
										motion.rotZ === a.rot[2];
									return (
										<button
											type="button"
											key={a.label}
											onClick={() => setMotion({ rotX: a.rot[0], rotY: a.rot[1], rotZ: a.rot[2] })}
											className={`rounded-lg px-1.5 py-1.5 text-[12px] ${on ? "bg-white font-medium shadow-sm" : "bg-[#e9e9ec] text-[#55555a]"}`}
										>
											{a.label}
										</button>
									);
								})}
							</div>
							<Slider
								label="Zoom"
								value={motion.zoom}
								min={0.5}
								max={2.5}
								step={0.01}
								format={fmtPct}
								onChange={(v) => setMotion({ zoom: v })}
							/>
							<Slider
								label="Tilt"
								value={motion.rotX}
								min={-60}
								max={60}
								step={0.5}
								format={fmtDeg}
								onChange={(v) => setMotion({ rotX: v })}
							/>
							<Slider
								label="Turn"
								value={motion.rotY}
								min={-180}
								max={180}
								step={0.5}
								format={fmtDeg}
								onChange={(v) => setMotion({ rotY: v })}
							/>
							<Slider
								label="Roll"
								value={motion.rotZ}
								min={-45}
								max={45}
								step={0.5}
								format={fmtDeg}
								onChange={(v) => setMotion({ rotZ: v })}
							/>
							<Slider
								label="Move horizontally"
								value={motion.panX}
								min={-1}
								max={1}
								step={0.01}
								format={(v) => `${Math.round(v * 100)}`}
								onChange={(v) => setMotion({ panX: v })}
							/>
							<Slider
								label="Move vertically"
								value={motion.panY}
								min={-1}
								max={1}
								step={0.01}
								format={(v) => `${Math.round(v * 100)}`}
								onChange={(v) => setMotion({ panY: v })}
							/>
							{selectedKey && (
								<>
									<Label>Easing into this keyframe</Label>
									<Segmented<Ease>
										value={selectedKey.ease}
										options={[
											["smooth", "Smooth"],
											["linear", "Linear"],
										]}
										onChange={(ease) =>
											setKeyframes((ks) =>
												ks.map((k) => (k.id === selectedKey.id ? { ...k, ease } : k)),
											)
										}
									/>
								</>
							)}
							<div className="mt-4 flex gap-4 text-[#55555a]">
								<button
									type="button"
									className="flex items-center gap-1.5"
									onClick={() =>
										setMotion({ zoom: 1, rotX: 0, rotY: 0, rotZ: 0, panX: 0, panY: 0 })
									}
								>
									<RotateCcw size={14} /> Reset
								</button>
								{animating && (
									<button
										type="button"
										className="flex items-center gap-1.5"
										onClick={() => {
											setSettings((s) => ({ ...s, ...pickMotion(motion) }));
											setKeyframes([]);
											setSelected(null);
										}}
									>
										<Trash2 size={14} /> Clear animation
									</button>
								)}
							</div>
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
								onChange={(v) => setSettings((s) => ({ ...s, device: v }))}
							/>
							<Label>Finish</Label>
							<div className="flex flex-wrap items-center gap-1.5">
								{FRAMES.map((c) => (
									<button
										type="button"
										key={c}
										aria-label={c}
										onClick={() => setSettings((s) => ({ ...s, frameColor: c }))}
										className={`h-7 w-7 rounded-full border border-black/10 ${c === settings.frameColor ? "ring-2 ring-[#111] ring-offset-2" : ""}`}
										style={{ background: c }}
									/>
								))}
								<input
									type="color"
									aria-label="Custom finish"
									value={settings.frameColor}
									onChange={(e) => setSettings((s) => ({ ...s, frameColor: e.target.value }))}
									className="h-7 w-9"
								/>
							</div>
							<Toggle
								label="Status bar"
								value={settings.statusBar}
								onChange={(v) => setSettings((s) => ({ ...s, statusBar: v }))}
							/>
							<Toggle
								label="Glass reflection"
								value={settings.glare}
								onChange={(v) => setSettings((s) => ({ ...s, glare: v }))}
							/>
							<Slider
								label="Shadow"
								value={settings.shadow}
								min={0}
								max={1}
								step={0.01}
								format={fmtPct}
								onChange={(v) => setSettings((s) => ({ ...s, shadow: v }))}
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
								Export {settings.width} × {settings.height}, 30 fps, MP4,{" "}
								{formatTime(Math.max(0, trim[1] - trim[0]), true)} long.
							</p>
						</>
					)}
				</aside>
			</div>

			<Timeline
				clip={clip}
				duration={duration}
				time={time}
				trim={trim}
				keyframes={keyframes}
				taps={taps}
				music={music}
				selected={selected}
				tapMode={tapMode}
				onSeek={seek}
				onTrim={setTrim}
				onSelect={setSelected}
				onMoveKeyframe={(id, t) =>
					setKeyframes((ks) => ks.map((k) => (k.id === id ? { ...k, t } : k)))
				}
				onMoveTap={(id, t) => setTaps((ts) => ts.map((k) => (k.id === id ? { ...k, t } : k)))}
				onAddKeyframe={addKeyframe}
				onToggleTapMode={() => setTapMode((m) => !m)}
				onDelete={deleteSelected}
			/>

			{clip && (
				<video
					key={clip.url}
					ref={videoRef}
					src={clip.url}
					className="hidden"
					playsInline
					muted={!!demo && clip.file.name === demo.name}
					autoPlay={!!demo && clip.file.name === demo.name}
					onLoadedMetadata={(e) => {
						const v = e.currentTarget;
						setDuration(v.duration);
						setTrim([0, v.duration]);
						setVideoSize({ w: v.videoWidth, h: v.videoHeight });
						v.volume = originalVolume;
						dirtyRef.current = true;
					}}
					onPlay={() => setPlaying(true)}
					onPause={() => setPlaying(false)}
					onEnded={(e) => {
						e.currentTarget.currentTime = live.current.trim[0];
						void e.currentTarget.play();
					}}
				/>
			)}
			{music && <audio ref={audioRef} src={music.url} loop preload="auto" />}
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

/** Keeps the music element playing in step with the recording (music time = time since trim start). */
function syncAudio(
	a: HTMLAudioElement | null,
	v: HTMLVideoElement | null,
	at: number,
	volume: number,
) {
	if (!a || !v) return;
	a.volume = volume;
	if (v.paused) {
		if (!a.paused) a.pause();
		return;
	}
	const want = a.duration > 0 ? Math.max(0, at) % a.duration : Math.max(0, at);
	if (Math.abs(a.currentTime - want) > 0.25) a.currentTime = want;
	if (a.paused) void a.play().catch(() => {});
}

// ---------------------------------------------------------------------------------------------
// Timeline

function Timeline(props: {
	clip: Clip | null;
	duration: number;
	time: number;
	trim: [number, number];
	keyframes: Keyframe[];
	taps: Tap[];
	music: Track | null;
	selected: Selection;
	tapMode: boolean;
	onSeek: (t: number) => void;
	onTrim: (t: [number, number]) => void;
	onSelect: (s: Selection) => void;
	onMoveKeyframe: (id: string, t: number) => void;
	onMoveTap: (id: string, t: number) => void;
	onAddKeyframe: () => void;
	onToggleTapMode: () => void;
	onDelete: () => void;
}) {
	const { clip, duration, time, trim, keyframes, taps, music, selected } = props;
	const [zoom, setZoom] = useState(1);
	const innerRef = useRef<HTMLDivElement>(null);
	const pct = (t: number) => (duration ? (t / duration) * 100 : 0);
	const timeAt = (clientX: number) => {
		const r = innerRef.current?.getBoundingClientRect();
		if (!r || !duration) return 0;
		return Math.min(Math.max(0, (clientX - r.left) / r.width), 1) * duration;
	};
	/** Drag helper: calls `onTime` with the time under the pointer until release. */
	const dragFrom = (e: React.PointerEvent, onTime: (t: number) => void) => {
		e.stopPropagation();
		onTime(timeAt(e.clientX));
		const move = (ev: PointerEvent) => onTime(timeAt(ev.clientX));
		const up = () => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	};
	const visible = duration / zoom;
	const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => visible / s <= 8) ?? 120;
	const labels = duration
		? Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => i * step)
		: [];
	const [a, b] = trim;
	const hasSel = !!selected;

	return (
		<div className="shrink-0 rounded-2xl bg-[#f4f4f5] px-3 pb-3 pt-2">
			{/* Toolbar */}
			<div className="mb-2 flex items-center gap-1 text-[#55555a]">
				<ToolButton label="Add keyframe at playhead" disabled={!clip} onClick={props.onAddKeyframe}>
					<Diamond size={15} /> Keyframe
				</ToolButton>
				<ToolButton
					label="Tap mode: click the preview to add taps"
					on={props.tapMode}
					disabled={!clip}
					onClick={props.onToggleTapMode}
				>
					<MousePointerClick size={15} /> Tap
				</ToolButton>
				<ToolButton
					label="Delete selected keyframe or tap"
					disabled={!hasSel}
					onClick={props.onDelete}
				>
					<Trash2 size={15} />
				</ToolButton>
				<span className="ml-2 text-[12px] text-[#8a8a8f]">
					Trim {formatTime(a, true)} – {formatTime(b, true)}
				</span>
				<div className="ml-auto flex items-center gap-2">
					<button
						type="button"
						aria-label="Zoom timeline out"
						onClick={() => setZoom((z) => Math.max(1, z / 1.5))}
					>
						<ZoomOut size={16} />
					</button>
					<input
						type="range"
						aria-label="Timeline zoom"
						min={1}
						max={10}
						step={0.1}
						value={zoom}
						onChange={(e) => setZoom(Number(e.target.value))}
						className="h-1 w-24 rounded-full [&::-webkit-slider-thumb]:!h-3 [&::-webkit-slider-thumb]:!w-3 [&::-webkit-slider-thumb]:!border-[#111] [&::-webkit-slider-thumb]:!bg-white"
						style={{
							background: `linear-gradient(to right, #111 ${((zoom - 1) / 9) * 100}%, #d4d4d8 ${((zoom - 1) / 9) * 100}%)`,
						}}
					/>
					<button
						type="button"
						aria-label="Zoom timeline in"
						onClick={() => setZoom((z) => Math.min(10, z * 1.5))}
					>
						<ZoomIn size={16} />
					</button>
				</div>
			</div>

			<div className="overflow-x-auto pb-1">
				<div
					ref={innerRef}
					className="relative"
					style={{ width: `${zoom * 100}%` }}
					onPointerDown={(e) => dragFrom(e, props.onSeek)}
				>
					{/* Ruler */}
					<div className="relative mb-2 h-7 rounded-full bg-[#e4e4e7]">
						{labels.map((s) => (
							<span
								key={s}
								className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 tabular-nums text-[11px] text-[#8a8a8f]"
								style={{ left: `${Math.min(98.5, Math.max(1.5, pct(s)))}%` }}
							>
								{formatTime(s)}
							</span>
						))}
					</div>

					{/* Video, with trim handles */}
					<div className="relative h-14">
						<div className="absolute inset-0 flex overflow-hidden rounded-xl bg-[#d4d4d8]">
							{clip?.thumbs.map((src, i) => (
								<img
									key={`${i}-${src.length}`}
									src={src}
									alt=""
									className="h-full min-w-0 flex-1 object-cover"
									draggable={false}
								/>
							))}
						</div>
						{duration > 0 && (
							<>
								<div
									className="absolute inset-y-0 left-0 rounded-l-xl bg-white/70"
									style={{ width: `${pct(a)}%` }}
								/>
								<div
									className="absolute inset-y-0 right-0 rounded-r-xl bg-white/70"
									style={{ width: `${100 - pct(b)}%` }}
								/>
								<div
									className="pointer-events-none absolute inset-y-0 rounded-xl border-[3px]"
									style={{ left: `${pct(a)}%`, width: `${pct(b) - pct(a)}%`, borderColor: AMBER }}
								/>
								<TrimHandle
									side="left"
									at={pct(a)}
									onPointerDown={(e) => dragFrom(e, (t) => props.onTrim([Math.min(t, b - 0.3), b]))}
								/>
								<TrimHandle
									side="right"
									at={pct(b)}
									onPointerDown={(e) => dragFrom(e, (t) => props.onTrim([a, Math.max(t, a + 0.3)]))}
								/>
							</>
						)}
					</div>

					{/* Motion keyframes */}
					<Row label="Motion">
						{keyframes.map((k) => (
							<button
								type="button"
								key={k.id}
								aria-label={`Keyframe at ${formatTime(k.t, true)}`}
								onPointerDown={(e) => {
									props.onSelect({ kind: "key", id: k.id });
									props.onSeek(k.t);
									dragFrom(e, (t) => {
										props.onMoveKeyframe(k.id, t);
										props.onSeek(t);
									});
								}}
								className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[3px] border-2 border-white"
								style={{
									left: `${pct(k.t)}%`,
									background: selected?.id === k.id ? "#111" : AMBER,
								}}
							/>
						))}
					</Row>

					{/* Taps */}
					<Row label="Taps">
						{taps.map((tap) => (
							<button
								type="button"
								key={tap.id}
								aria-label={`Tap at ${formatTime(tap.t, true)}`}
								onPointerDown={(e) => {
									props.onSelect({ kind: "tap", id: tap.id });
									props.onSeek(tap.t);
									dragFrom(e, (t) => {
										props.onMoveTap(tap.id, t);
										props.onSeek(t);
									});
								}}
								className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white"
								style={{
									left: `${pct(tap.t)}%`,
									background: selected?.id === tap.id ? "#111" : "#3b82f6",
								}}
							/>
						))}
					</Row>

					{/* Music */}
					{music && duration > 0 && (
						<div className="relative mt-1.5 h-11">
							<div
								className="absolute inset-y-0 flex items-center gap-2 overflow-hidden rounded-xl px-2 text-white"
								style={{
									left: `${pct(a)}%`,
									width: `${pct(Math.min(duration, a + music.duration)) - pct(a)}%`,
									background: "linear-gradient(#ff8a4c, #ff6a2c)",
								}}
							>
								<span className="z-10 grid h-6 w-6 shrink-0 place-items-center rounded-md bg-black/20">
									<Music size={13} />
								</span>
								<span className="z-10 truncate text-[12px] font-medium">{music.file.name}</span>
								<div className="absolute inset-x-0 bottom-0 flex h-4 items-end gap-px px-1 opacity-50">
									{music.peaks
										.slice(
											0,
											Math.ceil(
												(music.peaks.length * Math.min(music.duration, duration - a)) /
													music.duration,
											),
										)
										.map((p, i) => (
											// biome-ignore lint/suspicious/noArrayIndexKey: static waveform bars
											<span
												key={i}
												className="min-w-0 flex-1 rounded-t-sm bg-white"
												style={{ height: `${15 + p * 85}%` }}
											/>
										))}
								</div>
							</div>
						</div>
					)}

					{/* Playhead */}
					{duration > 0 && (
						<div
							className="pointer-events-none absolute -top-1 bottom-0 w-0"
							style={{ left: `${pct(time)}%` }}
						>
							<div
								className="absolute -left-[8px] top-0 h-4 w-4 rotate-45 rounded-full rounded-br-none"
								style={{ background: AMBER }}
							/>
							<div
								className="absolute -left-px top-3 bottom-0 w-[2px]"
								style={{ background: AMBER }}
							/>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="relative mt-1.5 h-6 rounded-lg bg-[#e9e9ec]">
			<span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-[#a1a1a6]">
				{label}
			</span>
			{children}
		</div>
	);
}

function TrimHandle({
	side,
	at,
	onPointerDown,
}: {
	side: "left" | "right";
	at: number;
	onPointerDown: (e: React.PointerEvent) => void;
}) {
	return (
		<div
			role="slider"
			aria-label={side === "left" ? "Trim start" : "Trim end"}
			aria-valuenow={at}
			tabIndex={0}
			onPointerDown={onPointerDown}
			className={`absolute inset-y-0 z-10 flex w-4 cursor-ew-resize items-center justify-center text-white ${side === "left" ? "rounded-l-xl" : "-translate-x-full rounded-r-xl"}`}
			style={{ left: `${at}%`, background: AMBER }}
		>
			{side === "left" ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
		</div>
	);
}

function ToolButton({
	label,
	on,
	disabled,
	onClick,
	children,
}: {
	label: string;
	on?: boolean;
	disabled?: boolean;
	onClick: () => void;
	children: React.ReactNode;
}) {
	return (
		<button
			type="button"
			title={label}
			aria-label={label}
			aria-pressed={on}
			disabled={disabled}
			onClick={onClick}
			className={`flex items-center gap-1 rounded-lg px-2 py-1 disabled:opacity-40 ${on ? "text-white" : "hover:bg-white"}`}
			style={on ? { background: AMBER } : undefined}
		>
			{children}
		</button>
	);
}

// ---------------------------------------------------------------------------------------------
// Controls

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
