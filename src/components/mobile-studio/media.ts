/** Exports the composed Mobile Studio video: every frame of the recording, rendered in the phone. */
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
import { StudioScene, type StudioSettings } from "./scene";
import { type Keyframe, motionAt, type Tap, tapVisuals } from "./timeline";

export const EXPORT_FPS = 30;

export interface ExportJob {
	file: File;
	settings: StudioSettings;
	/** Part of the recording to export, in seconds. */
	trim: [number, number];
	keyframes: Keyframe[];
	taps: Tap[];
	backdrop: File | null;
	music: File | null;
	musicVolume: number;
	originalVolume: number;
}

/** The recording's own sound within the trim, plus music from its start, mixed to one buffer. */
async function mixAudio(job: ExportJob, input: Input): Promise<AudioBuffer | null> {
	const [from, to] = job.trim;
	const length = Math.max(0.1, to - from);
	const rate = 48000;
	const ctx = new OfflineAudioContext(2, Math.ceil(length * rate), rate);
	let any = false;
	const track = job.originalVolume > 0 ? await input.getPrimaryAudioTrack() : null;
	if (track) {
		const gain = ctx.createGain();
		gain.gain.value = job.originalVolume;
		gain.connect(ctx.destination);
		for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers(from, to)) {
			const src = ctx.createBufferSource();
			src.buffer = buffer;
			src.connect(gain);
			const at = timestamp - from;
			if (at >= 0) src.start(at);
			else src.start(0, -at);
			any = true;
		}
	}
	if (job.music && job.musicVolume > 0) {
		const music = await ctx.decodeAudioData(await job.music.arrayBuffer());
		const gain = ctx.createGain();
		gain.gain.value = job.musicVolume;
		// Fade the music out over the last half second.
		gain.gain.setValueAtTime(job.musicVolume, Math.max(0, length - 0.5));
		gain.gain.linearRampToValueAtTime(0, length);
		gain.connect(ctx.destination);
		const src = ctx.createBufferSource();
		src.buffer = music;
		src.loop = true;
		src.connect(gain);
		src.start(0);
		any = true;
	}
	return any ? ctx.startRendering() : null;
}

export async function exportVideo(
	job: ExportJob,
	onProgress: (fraction: number) => void,
	signal: AbortSignal,
): Promise<Blob> {
	const { file, settings, keyframes, taps, backdrop } = job;
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	const track = await input.getPrimaryVideoTrack();
	if (!track) throw new Error("This file has no video track.");
	const [from, to] = job.trim;

	const canvas = document.createElement("canvas");
	const scene = new StudioScene(canvas);
	scene.configure(settings, track.displayWidth, track.displayHeight);

	const { width, height } = settings;
	const videoCodec = (await canEncodeVideo("avc", { width, height })) ? "avc" : "vp9";
	const output = new Output({
		format: new Mp4OutputFormat({ fastStart: "in-memory" }),
		target: new BufferTarget(),
	});
	const videoSource = new CanvasSource(canvas, { codec: videoCodec, bitrate: QUALITY_HIGH });
	output.addVideoTrack(videoSource, { frameRate: EXPORT_FPS });

	const mix = await mixAudio(job, input);
	let audioSource: AudioBufferSource | null = null;
	if (mix) {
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
		if (mix && audioSource) await audioSource.add(mix);

		const frames = Math.max(1, Math.round((to - from) * EXPORT_FPS));
		const times = Array.from({ length: frames }, (_, i) => from + i / EXPORT_FPS);
		const sink = new CanvasSink(track, { poolSize: 2 });
		let i = 0;
		for await (const wrapped of sink.canvasesAtTimestamps(times)) {
			if (signal.aborted) throw new DOMException("Export cancelled", "AbortError");
			const t = times[i];
			scene.render(
				wrapped?.canvas ?? null,
				still ?? (backdropFrame ? await backdropFrame(t) : null),
				motionAt(keyframes, t, settings),
				tapVisuals(taps, t),
			);
			await videoSource.add(i / EXPORT_FPS, 1 / EXPORT_FPS);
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

/** Peak level (0..1) of `count` equal slices of an audio file, for drawing its waveform. */
export async function audioPeaks(
	file: File,
	count: number,
): Promise<{ peaks: number[]; duration: number }> {
	const ctx = new OfflineAudioContext(1, 1, 44100);
	const audio = await ctx.decodeAudioData(await file.arrayBuffer());
	const data = audio.getChannelData(0);
	const step = Math.max(1, Math.floor(data.length / count));
	const peaks: number[] = [];
	for (let i = 0; i < count; i++) {
		let max = 0;
		for (let j = i * step; j < Math.min(data.length, (i + 1) * step); j += 16)
			max = Math.max(max, Math.abs(data[j]));
		peaks.push(max);
	}
	const top = Math.max(...peaks, 1e-6);
	return { peaks: peaks.map((p) => p / top), duration: audio.duration };
}

/** Evenly spaced frames of a video as small JPEG data URLs, for the media list and filmstrip. */
export async function thumbnails(file: File, count: number, height = 120): Promise<string[]> {
	const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
	const track = await input.getPrimaryVideoTrack();
	if (!track) return [];
	const duration = await input.computeDuration();
	const width = Math.round((height * track.displayWidth) / track.displayHeight);
	const sink = new CanvasSink(track, { width, height, fit: "cover", poolSize: 1 });
	const times = Array.from({ length: count }, (_, i) => ((i + 0.5) / count) * duration);
	const out: string[] = [];
	for await (const w of sink.canvasesAtTimestamps(times)) {
		const c = w?.canvas as HTMLCanvasElement | undefined;
		if (c) out.push(c.toDataURL("image/jpeg", 0.7));
	}
	return out;
}
