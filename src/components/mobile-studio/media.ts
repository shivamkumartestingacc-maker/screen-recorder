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

export const EXPORT_FPS = 30;

export async function exportVideo(
	file: File,
	settings: StudioSettings,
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
	scene.configure(settings, track.displayWidth, track.displayHeight);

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
