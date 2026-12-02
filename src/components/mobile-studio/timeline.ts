/**
 * Time-based parts of a Mobile Studio project: motion keyframes (camera zoom, phone rotation and
 * position) and tap marks. Pure, so preview and export compute identical frames.
 */

export interface Motion {
	zoom: number;
	rotX: number;
	rotY: number;
	rotZ: number;
	panX: number;
	panY: number;
}

export const MOTION_KEYS: (keyof Motion)[] = ["zoom", "rotX", "rotY", "rotZ", "panX", "panY"];

/** How the motion arrives at this keyframe from the previous one. */
export type Ease = "smooth" | "linear";

export interface Keyframe extends Motion {
	id: string;
	t: number;
	ease: Ease;
}

export interface Tap {
	id: string;
	t: number;
	/** Point on the screen, 0..1 from the left / top. */
	x: number;
	y: number;
}

export function newId(): string {
	return Math.random().toString(36).slice(2, 10);
}

export function pickMotion(m: Motion): Motion {
	return { zoom: m.zoom, rotX: m.rotX, rotY: m.rotY, rotZ: m.rotZ, panX: m.panX, panY: m.panY };
}

const easeInOut = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);

/** Motion at time `t`: `base` when there are no keyframes, held before the first and after the
 *  last, interpolated in between. */
export function motionAt(keyframes: Keyframe[], t: number, base: Motion): Motion {
	if (keyframes.length === 0) return pickMotion(base);
	const ks = [...keyframes].sort((a, b) => a.t - b.t);
	if (t <= ks[0].t) return pickMotion(ks[0]);
	const last = ks[ks.length - 1];
	if (t >= last.t) return pickMotion(last);
	let i = 0;
	while (ks[i + 1].t < t) i++;
	const a = ks[i];
	const b = ks[i + 1];
	const raw = (t - a.t) / (b.t - a.t);
	const u = b.ease === "linear" ? raw : easeInOut(raw);
	const out = {} as Motion;
	for (const k of MOTION_KEYS) out[k] = a[k] + (b[k] - a[k]) * u;
	return out;
}

/** Keyframe at (within half a frame of) time `t`, if any. */
export function keyframeAt(keyframes: Keyframe[], t: number): Keyframe | undefined {
	return keyframes.find((k) => Math.abs(k.t - t) < 1 / 60);
}

export const TAP_PRESS = 0.28; // seconds the finger stays down
export const TAP_RIPPLE = 0.5; // seconds the ring takes to fade

export interface TapVisual {
	x: number;
	y: number;
	/** 0..1 while the touch circle shows (fades in and out), else 0. */
	press: number;
	/** 0..1 progress of the expanding ring after release, or null. */
	ripple: number | null;
}

/** What each tap looks like at time `t`. */
export function tapVisuals(taps: Tap[], t: number): TapVisual[] {
	const out: TapVisual[] = [];
	for (const tap of taps) {
		const age = t - tap.t;
		if (age < 0 || age > TAP_PRESS + TAP_RIPPLE) continue;
		const press = age < TAP_PRESS ? Math.min(1, age / 0.06, (TAP_PRESS - age) / 0.08) : 0;
		const ripple =
			age >= TAP_PRESS * 0.6 ? Math.min(1, (age - TAP_PRESS * 0.6) / TAP_RIPPLE) : null;
		out.push({ x: tap.x, y: tap.y, press, ripple });
	}
	return out;
}
