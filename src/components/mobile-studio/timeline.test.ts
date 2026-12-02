import { describe, expect, it } from "vitest";
import { type Keyframe, keyframeAt, type Motion, motionAt, tapVisuals } from "./timeline";

const base: Motion = { zoom: 1, rotX: 0, rotY: 0, rotZ: 0, panX: 0, panY: 0 };
const kf = (t: number, p: Partial<Motion> = {}, ease: Keyframe["ease"] = "smooth"): Keyframe => ({
	id: String(t),
	t,
	ease,
	...base,
	...p,
});

describe("motionAt", () => {
	it("uses the static values without keyframes", () => {
		expect(motionAt([], 3, { ...base, rotY: 12 }).rotY).toBe(12);
	});

	it("holds the first and last keyframe outside their range", () => {
		const ks = [kf(1, { rotY: 10 }), kf(2, { rotY: 30 })];
		expect(motionAt(ks, 0, base).rotY).toBe(10);
		expect(motionAt(ks, 5, base).rotY).toBe(30);
	});

	it("interpolates between keyframes in any order", () => {
		const ks = [kf(2, { panX: 1 }, "linear"), kf(0, { panX: -1 })];
		expect(motionAt(ks, 1, base).panX).toBeCloseTo(0);
		expect(motionAt(ks, 0.5, base).panX).toBeCloseTo(-0.5);
	});

	it("eases smooth keyframes: slower than linear near the start", () => {
		const ks = [kf(0, { zoom: 1 }), kf(1, { zoom: 2 })];
		expect(motionAt(ks, 0.1, base).zoom).toBeLessThan(1.1);
		expect(motionAt(ks, 0.5, base).zoom).toBeCloseTo(1.5);
	});

	it("finds a keyframe at the playhead", () => {
		expect(keyframeAt([kf(1)], 1.004)?.t).toBe(1);
		expect(keyframeAt([kf(1)], 1.1)).toBeUndefined();
	});
});

describe("tapVisuals", () => {
	const taps = [{ id: "a", t: 2, x: 0.5, y: 0.5 }];
	it("shows nothing before or long after a tap", () => {
		expect(tapVisuals(taps, 1.9)).toHaveLength(0);
		expect(tapVisuals(taps, 4)).toHaveLength(0);
	});
	it("presses, then ripples", () => {
		expect(tapVisuals(taps, 2.1)[0].press).toBeGreaterThan(0.9);
		const late = tapVisuals(taps, 2.5)[0];
		expect(late.press).toBe(0);
		expect(late.ripple).toBeGreaterThan(0);
	});
});
