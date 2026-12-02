/**
 * File-level work for the Mobile Studio: exporting the composed video, and finding the moments in
 * an uploaded recording where the screen changes (so gestures can be assigned to them).
 */
import {
	ALL_FORMATS,
	AudioBufferSink,
	AudioBufferSource,
	BlobSource,
	BufferTarget,
	CanvasSink,
	CanvasSource,
	canEncodeAudio,
	canEncodeVideo,
	Input,
	Mp4OutputFormat,
	Output,
	QUALITY_HIGH,
} from "mediabunny";
import type { Gesture, GestureType } from "./gestures";
import { newGestureId } from "./gestures";
import { StudioScene, type StudioSettings } from "./scene";

export const EXPORT_FPS = 30;

export async function exportVideo(
	file: File,
	settings: StudioSettings,
	gestures: Gesture[],
	onProgress: (fraction: number) => void,
	signal: AbortSignal,
	backdrop: File | null = null,
): Promise<Blob> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	const track = await input.getPrimaryVideoTrack();
	if (!track) throw new Error("This file has no video track.");
	const duration = await input.computeDuration();

	const canvas = document.createElement("canvas");
	const scene = new StudioScene(canvas);
	await scene.ready;
	scene.configure(settings, gestures, track.displayWidth, track.displayHeight);

	const { width, height } = settings;
	const videoCodec = (await canEncodeVideo("avc", { width, height })) ? "avc" : "vp9";
	const output = new Output({
		format: new Mp4OutputFormat({ fastStart: "in-memory" }),
		target: new BufferTarget(),
	});
	const videoSource = new CanvasSource(canvas, { codec: videoCodec, bitrate: QUALITY_HIGH });
	output.addVideoTrack(videoSource, { frameRate: EXPORT_FPS });

	const audioTrack = await input.getPrimaryAudioTrack();
	let audioSource: AudioBufferSource | null = null;
	if (audioTrack) {
		const audioCodec = (await canEncodeAudio("aac"))
			? "aac"
			: (await canEncodeAudio("opus"))
				? "opus"
				: null;
		if (audioCodec) {
			audioSource = new AudioBufferSource({ codec: audioCodec, bitrate: QUALITY_HIGH });
			output.addAudioTrack(audioSource);
		}
	}

	// Background behind the phone: a still image, or a video that loops under the recording.
	let still: ImageBitmap | null = null;
	let backdropFrame: ((t: number) => Promise<CanvasImageSource | null>) | null = null;
	if (backdrop?.type.startsWith("image/")) {
		still = await createImageBitmap(backdrop);
	} else if (backdrop) {
		const bgInput = new Input({ source: new BlobSource(backdrop), formats: ALL_FORMATS });
		const bgTrack = await bgInput.getPrimaryVideoTrack();
		if (bgTrack) {
			const bgDuration = await bgInput.computeDuration();
			const bgSink = new CanvasSink(bgTrack, { poolSize: 2 });
			backdropFrame = async (t) =>
				(await bgSink.getCanvas(bgDuration > 0 ? t % bgDuration : 0))?.canvas ?? null;
		}
	}

	await output.start();
	try {
		if (audioTrack && audioSource) {
			for await (const { buffer } of new AudioBufferSink(audioTrack).buffers()) {
				if (signal.aborted) throw new DOMException("Export cancelled", "AbortError");
				await audioSource.add(buffer);
			}
		}

		const frames = Math.max(1, Math.round(duration * EXPORT_FPS));
		const timestamps = Array.from({ length: frames }, (_, i) => i / EXPORT_FPS);
		const sink = new CanvasSink(track, { poolSize: 2 });
		let i = 0;
		for await (const wrapped of sink.canvasesAtTimestamps(timestamps)) {
			if (signal.aborted) throw new DOMException("Export cancelled", "AbortError");
			const t = timestamps[i];
			scene.render(
				t,
				wrapped?.canvas ?? null,
				still ?? (backdropFrame ? await backdropFrame(t) : null),
			);
			await videoSource.add(t, 1 / EXPORT_FPS);
			i++;
			onProgress(i / frames);
		}
		await output.finalize();
	} catch (error) {
		await output.cancel();
		throw error;
	} finally {
		scene.dispose();
	}
	const buffer = (output.target as BufferTarget).buffer;
	if (!buffer) throw new Error("Export produced no data.");
	return new Blob([buffer], { type: "video/mp4" });
}

// ---------------------------------------------------------------------------------------------
// Transition detection

const SAMPLE_FPS = 10;
const SW = 48;
const SH = 96;

type Gray = Float32Array;

function toGray(canvas: HTMLCanvasElement | OffscreenCanvas): Gray {
	const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
	const { data } = ctx.getImageData(0, 0, SW, SH);
	const g = new Float32Array(SW * SH);
	for (let i = 0; i < g.length; i++) {
		g[i] = (data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114) / 255;
	}
	return g;
}

function meanDiff(a: Gray, b: Gray): number {
	let s = 0;
	for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
	return s / a.length;
}

/** Best shift of profile `b` against `a` (positive: content moved toward index 0, i.e. up/left), and how
 *  much better it fits than no shift. */
export function bestShift(a: number[], b: number[], max: number): { shift: number; gain: number } {
	const err = (s: number) => {
		let e = 0;
		let n = 0;
		for (let i = 0; i < a.length; i++) {
			const j = i + s;
			if (j < 0 || j >= b.length) continue;
			e += Math.abs(a[j] - b[i]);
			n++;
		}
		return n ? e / n : Number.POSITIVE_INFINITY;
	};
	const still = err(0);
	let shift = 0;
	let best = still;
	for (let s = -max; s <= max; s++) {
		const e = err(s);
		if (e < best) {
			best = e;
			shift = s;
		}
	}
	return { shift, gain: still > 0 ? 1 - best / still : 0 };
}

function rowProfile(g: Gray): number[] {
	return Array.from({ length: SH }, (_, y) => {
		let s = 0;
		for (let x = 0; x < SW; x++) s += g[y * SW + x];
		return s / SW;
	});
}

function colProfile(g: Gray): number[] {
	return Array.from({ length: SW }, (_, x) => {
		let s = 0;
		for (let y = 0; y < SH; y++) s += g[y * SW + x];
		return s / SH;
	});
}

/** Finds screen changes and guesses a gesture for each: content sliding vertically is a scroll,
 *  horizontally a swipe, anything else a tap just before the change. */
export async function detectTransitions(
	file: File,
	onProgress: (f: number) => void,
): Promise<Gesture[]> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	const track = await input.getPrimaryVideoTrack();
	if (!track) return [];
	const duration = await input.computeDuration();
	const sink = new CanvasSink(track, { width: SW, height: SH, fit: "fill", poolSize: 1 });
	const n = Math.floor(duration * SAMPLE_FPS);
	const ts = Array.from({ length: n }, (_, i) => i / SAMPLE_FPS);

	const frames: Gray[] = [];
	let i = 0;
	for await (const w of sink.canvasesAtTimestamps(ts)) {
		frames.push(w ? toGray(w.canvas) : (frames[frames.length - 1] ?? new Float32Array(SW * SH)));
		onProgress(++i / n);
	}

	interface Step {
		t: number;
		diff: number;
		kind: GestureType;
	}
	const steps: Step[] = [];
	for (let k = 1; k < frames.length; k++) {
		const diff = meanDiff(frames[k - 1], frames[k]);
		const v = bestShift(rowProfile(frames[k - 1]), rowProfile(frames[k]), 24);
		const h = bestShift(colProfile(frames[k - 1]), colProfile(frames[k]), 14);
		let kind: GestureType = "tap";
		if (v.gain > 0.45 && v.shift !== 0 && v.gain >= h.gain)
			kind = v.shift > 0 ? "scrollUp" : "scrollDown";
		else if (h.gain > 0.45 && h.shift !== 0) kind = h.shift > 0 ? "swipeLeft" : "swipeRight";
		steps.push({ t: ts[k], diff, kind });
	}

	// A transition starts where the screen moves after being still.
	const THRESHOLD = 0.012;
	const out: Gesture[] = [];
	let quietSince = 0;
	for (let k = 0; k < steps.length; k++) {
		const s = steps[k];
		if (s.diff < THRESHOLD) continue;
		const gap = s.t - quietSince;
		const prevMoving = k > 0 && steps[k - 1].diff >= THRESHOLD;
		if (!prevMoving && gap >= 0.3) {
			// Vote the kind over the moving run.
			let j = k;
			const votes = new Map<GestureType, number>();
			while (j < steps.length && steps[j].diff >= THRESHOLD) {
				votes.set(steps[j].kind, (votes.get(steps[j].kind) ?? 0) + 1);
				j++;
			}
			const kind = [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];
			const lead = kind === "tap" ? 0.18 : 0.08;
			out.push({
				id: newGestureId(),
				type: kind,
				t: Math.max(0.3, s.t - lead),
				x: 0.5,
				y: kind === "scrollUp" ? 0.68 : kind === "scrollDown" ? 0.32 : 0.6,
			});
		}
		quietSince = s.t;
	}
	return out;
}
