import { describe, expect, it } from "vitest";
import {
	actorFor,
	buildKeys,
	type Gesture,
	restPosition,
	sampleKeys,
	touchStarts,
} from "./gestures";
import { bestShift } from "./media";

const g = (p: Partial<Gesture> & Pick<Gesture, "type" | "t">): Gesture => ({
	id: "x",
	x: 0.5,
	y: 0.5,
	...p,
});

describe("gesture timeline", () => {
	it("puts the finger on the glass at the gesture point at contact time", () => {
		const keys = buildKeys([g({ type: "tap", t: 2, x: 0.3, y: 0.4 })], "holder", "right");
		const s = sampleKeys(keys, 2.05);
		expect(s.lift).toBe(0);
		expect(s.x).toBeCloseTo(0.3);
		expect(s.y).toBeCloseTo(0.4);
	});

	it("hovers before contact and rests long after", () => {
		const keys = buildKeys([g({ type: "tap", t: 3 })], "holder", "right");
		expect(sampleKeys(keys, 2.9).lift).toBeGreaterThan(0);
		expect(sampleKeys(keys, 10)).toEqual(restPosition("holder", "right"));
		expect(sampleKeys(keys, 0)).toEqual(restPosition("holder", "right"));
	});

	it("drags the finger along a scroll while touching", () => {
		const keys = buildKeys([g({ type: "scrollUp", t: 1, y: 0.7 })], "holder", "right");
		const mid = sampleKeys(keys, 1.2);
		expect(mid.lift).toBe(0);
		expect(mid.y).toBeLessThan(0.7);
		expect(mid.y).toBeGreaterThan(0.7 - 0.32);
	});

	it("spreads the fingers on a pinch out", () => {
		const keys = buildKeys([g({ type: "pinchOut", t: 1 })], "pointer", "right");
		expect(sampleKeys(keys, 1.6).spread).toBeGreaterThan(sampleKeys(keys, 1.01).spread);
	});

	it("routes gestures to the right hand part", () => {
		expect(actorFor("tap", "right")).toBe("holder");
		expect(actorFor("tap", "both")).toBe("pointer");
		expect(actorFor("pinchIn", "left")).toBe("pointer");
	});

	it("keeps key times strictly increasing for overlapping gestures", () => {
		const keys = buildKeys(
			[g({ type: "longPress", t: 1 }), g({ type: "tap", t: 1.2 }), g({ type: "tap", t: 1.21 })],
			"holder",
			"left",
		);
		for (let i = 1; i < keys.length; i++) expect(keys[i].t).toBeGreaterThan(keys[i - 1].t);
	});

	it("marks both taps of a double tap", () => {
		expect(touchStarts([g({ type: "doubleTap", t: 1 })])).toHaveLength(2);
	});
});

describe("bestShift", () => {
	it("finds content that moved up", () => {
		const a = Array.from({ length: 40 }, (_, i) => Math.sin(i / 3));
		const b = a.map((_, i) => a[Math.min(39, i + 5)]);
		const { shift, gain } = bestShift(a, b, 10);
		expect(shift).toBe(5);
		expect(gain).toBeGreaterThan(0.5);
	});
});
