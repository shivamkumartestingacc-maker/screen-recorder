/**
 * Gesture timeline for the Mobile Studio.
 *
 * A gesture is placed by the user at the moment the screen reacts (time `t`, in seconds) and at
 * a point on the phone screen (`x`, `y` normalised 0..1, origin top-left). From the gesture list
 * this module derives, for every instant, where each fingertip is and how high it hovers above
 * the glass. Everything here is pure so that preview and export render identical frames.
 */

export type GestureType =
	| "tap"
	| "doubleTap"
	| "longPress"
	| "scrollUp"
	| "scrollDown"
	| "swipeLeft"
	| "swipeRight"
	| "pinchIn"
	| "pinchOut";

export interface Gesture {
	id: string;
	type: GestureType;
	/** Contact time in seconds: when the finger touches the glass. */
	t: number;
	/** Start point on the screen, 0..1 from the left edge. */
	x: number;
	/** Start point on the screen, 0..1 from the top edge. */
	y: number;
	/** Seconds the finger stays on the glass. Defaults per type. */
	duration?: number;
}

/** `right`/`left`: one hand holds the phone and its thumb does everything.
 *  `both`: one hand holds, the index finger of the other hand does everything. */
export type HandMode = "right" | "left" | "both";
export type Actor = "holder" | "pointer";

export interface FingerState {
	x: number;
	y: number;
	/** 0 = touching the glass, 1 = resting height. Can exceed 1 mid-travel. */
	lift: number;
	/** Distance between the two pinch fingertips as a fraction of screen width (0 = no pinch). */
	spread: number;
}

export const GESTURE_LABELS: Record<GestureType, string> = {
	tap: "Tap",
	doubleTap: "Double tap",
	longPress: "Long press",
	scrollUp: "Scroll up",
	scrollDown: "Scroll down",
	swipeLeft: "Swipe left",
	swipeRight: "Swipe right",
	pinchIn: "Pinch in",
	pinchOut: "Pinch out",
};

export const GESTURE_COLORS: Record<GestureType, string> = {
	tap: "#10b981",
	doubleTap: "#14b8a6",
	longPress: "#f59e0b",
	scrollUp: "#3b82f6",
	scrollDown: "#6366f1",
	swipeLeft: "#a855f7",
	swipeRight: "#d946ef",
	pinchIn: "#ef4444",
	pinchOut: "#f97316",
};

const DEFAULT_DURATION: Record<GestureType, number> = {
	tap: 0.12,
	doubleTap: 0.34,
	longPress: 0.9,
	scrollUp: 0.45,
	scrollDown: 0.45,
	swipeLeft: 0.32,
	swipeRight: 0.32,
	pinchIn: 0.6,
	pinchOut: 0.6,
};

const PINCH_NEAR = 0.1;
const PINCH_FAR = 0.42;

export function gestureDuration(g: Gesture): number {
	return g.duration ?? DEFAULT_DURATION[g.type];
}

export function isPinch(type: GestureType): boolean {
	return type === "pinchIn" || type === "pinchOut";
}

export function actorFor(type: GestureType, mode: HandMode): Actor {
	return isPinch(type) || mode === "both" ? "pointer" : "holder";
}

interface Key extends FingerState {
	t: number;
}

/** Where the finger ends up after the gesture (for scrolls/swipes it travels). */
function travel(g: Gesture): { dx: number; dy: number } {
	switch (g.type) {
		case "scrollUp":
			return { dx: 0, dy: -0.32 };
		case "scrollDown":
			return { dx: 0, dy: 0.32 };
		case "swipeLeft":
			return { dx: -0.5, dy: 0 };
		case "swipeRight":
			return { dx: 0.5, dy: 0 };
		default:
			return { dx: 0, dy: 0 };
	}
}

/** Keys while the finger is on the glass, starting with first contact. */
function contactKeys(g: Gesture): Key[] {
	const d = gestureDuration(g);
	const { t, x, y } = g;
	const { dx, dy } = travel(g);
	switch (g.type) {
		case "doubleTap": {
			const press = d * 0.3;
			return [
				{ t, x, y, lift: 0, spread: 0 },
				{ t: t + press, x, y, lift: 0, spread: 0 },
				{ t: t + d / 2, x, y, lift: 0.3, spread: 0 },
				{ t: t + d - press, x, y, lift: 0, spread: 0 },
				{ t: t + d, x, y, lift: 0, spread: 0 },
			];
		}
		case "pinchIn":
		case "pinchOut": {
			const [from, to] = g.type === "pinchIn" ? [PINCH_FAR, PINCH_NEAR] : [PINCH_NEAR, PINCH_FAR];
			return [
				{ t, x, y, lift: 0, spread: from },
				{ t: t + d, x, y, lift: 0, spread: to },
			];
		}
		default:
			return [
				{ t, x, y, lift: 0, spread: 0 },
				{ t: t + d, x: clamp01(x + dx), y: clamp01(y + dy), lift: 0, spread: 0 },
			];
	}
}

const APPROACH = 0.4; // seconds to travel from rest to the hover point
const DESCEND = 0.14; // seconds from hover to contact
const RELEASE = 0.16; // seconds from release to hover
const HOME_GAP = 0.45; // idle gap after which the finger returns to rest (off the screen)

export function restPosition(actor: Actor, mode: HandMode): FingerState {
	if (actor === "holder") {
		// Thumb rests along the phone's side, off the screen, so nothing hides the content.
		return { x: mode === "left" ? -0.09 : 1.09, y: 0.36, lift: 0, spread: 0 };
	}
	if (mode === "both") return { x: 0.74, y: 0.9, lift: 1.6, spread: 0 };
	// Single-hand modes only bring the other hand in for pinches: park it off screen.
	return { x: mode === "left" ? 1.6 : -0.6, y: 1.5, lift: 2.5, spread: 0 };
}

export function buildKeys(gestures: Gesture[], actor: Actor, mode: HandMode): Key[] {
	const rest = restPosition(actor, mode);
	const mine = gestures.filter((g) => actorFor(g.type, mode) === actor).sort((a, b) => a.t - b.t);
	const keys: Key[] = [{ t: 0, ...rest }];
	const push = (k: Key) => {
		const last = keys[keys.length - 1];
		keys.push(k.t > last.t ? k : { ...k, t: last.t + 1e-3 });
	};

	let freeAt = 0; // time the finger is back at hover height after the previous gesture
	for (const g of mine) {
		const contact = contactKeys(g);
		const first = contact[0];
		const hoverT = first.t - DESCEND;
		const leaveT = hoverT - APPROACH;
		if (leaveT - freeAt > HOME_GAP) {
			push({ t: freeAt + APPROACH, ...rest });
			push({ t: leaveT, ...rest });
		}
		push({ ...first, t: hoverT, lift: 0.3 });
		for (const k of contact) push(k);
		const last = contact[contact.length - 1];
		push({ ...last, t: last.t + RELEASE, lift: 0.35 });
		freeAt = last.t + RELEASE;
	}
	if (mine.length > 0) push({ t: freeAt + APPROACH, ...rest });
	return keys;
}

const easeInOut = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);

export function sampleKeys(keys: Key[], t: number): FingerState {
	if (t <= keys[0].t) return strip(keys[0]);
	const last = keys[keys.length - 1];
	if (t >= last.t) return strip(last);
	let i = 0;
	while (keys[i + 1].t < t) i++;
	const a = keys[i];
	const b = keys[i + 1];
	const touching = a.lift === 0 && b.lift === 0;
	const raw = (t - a.t) / (b.t - a.t);
	// On the glass the finger moves with a flick (fast start); in the air it eases both ends.
	const u = touching ? 1 - (1 - raw) ** 2 : easeInOut(raw);
	const dist = Math.hypot(b.x - a.x, b.y - a.y);
	// Travelling between two lifted points arcs up, like a real thumb.
	const arc = touching ? 0 : Math.sin(Math.PI * u) * Math.min(0.6, dist * 1.2);
	return {
		x: lerp(a.x, b.x, u),
		y: lerp(a.y, b.y, u),
		lift: lerp(a.lift, b.lift, u) + arc,
		spread: lerp(a.spread, b.spread, u),
	};
}

/** Contact points over time, for the touch indicators drawn on the screen. */
export interface TouchMark {
	t: number;
	x: number;
	y: number;
}

export function touchStarts(gestures: Gesture[]): TouchMark[] {
	const marks: TouchMark[] = [];
	for (const g of gestures) {
		marks.push({ t: g.t, x: g.x, y: g.y });
		if (g.type === "doubleTap") marks.push({ t: g.t + gestureDuration(g) * 0.7, x: g.x, y: g.y });
	}
	return marks.sort((a, b) => a.t - b.t);
}

function strip(k: Key): FingerState {
	return { x: k.x, y: k.y, lift: k.lift, spread: k.spread };
}

function lerp(a: number, b: number, u: number) {
	return a + (b - a) * u;
}

function clamp01(v: number) {
	return Math.min(1, Math.max(0, v));
}

export function newGestureId(): string {
	return Math.random().toString(36).slice(2, 10);
}
