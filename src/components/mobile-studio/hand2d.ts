/**
 * Illustrated (flat, outlined, softly shaded) hands drawn with Canvas 2D.
 *
 * Hands are described as capsules (round-ended tapered strokes) in phone space, in centimetres,
 * with the phone centred on the origin. Each capsule is projected through the 3D camera, so the
 * drawing follows the phone's tilt. Both hands are designed as RIGHT hands; a left hand mirrors x.
 * Parts behind the phone go in the "back" layer (drawn before the phone), the rest in "front".
 */

export interface P2 {
	x: number;
	y: number;
}

export interface Capsule {
	a: P2;
	b: P2;
	ra: number;
	rb: number;
}

export interface HandShapes {
	back: Capsule[];
	front: Capsule[];
	/** Small light ellipses on fingertips: centre, direction of the finger, size. */
	nails: { at: P2; dir: P2; r: number }[];
	/** Fingertips touching or hovering the glass, for screen shadows: tip, joint before it, lift. */
	tips: { tip: P2; joint: P2; lift: number }[];
}

export interface Dims {
	W: number; // half body width
	H: number; // half body height
}

const add = (a: P2, b: P2, k = 1): P2 => ({ x: a.x + b.x * k, y: a.y + b.y * k });
const sub = (a: P2, b: P2): P2 => ({ x: a.x - b.x, y: a.y - b.y });
const len = (a: P2) => Math.hypot(a.x, a.y);
const norm = (a: P2): P2 => {
	const l = len(a) || 1;
	return { x: a.x / l, y: a.y / l };
};
const perp = (a: P2): P2 => ({ x: -a.y, y: a.x });
const cap = (a: P2, b: P2, ra: number, rb = ra): Capsule => ({ a, b, ra, rb });

/** Two-bone IK in the plane: the middle joint for a chain base→tip, bending to `side` (±1). */
export function twoBone(
	base: P2,
	target: P2,
	l1: number,
	l2: number,
	side: number,
): { mid: P2; tip: P2 } {
	const d = sub(target, base);
	const dist = Math.min(len(d), l1 + l2 - 1e-3);
	const dir = norm(d);
	const tip = add(base, dir, dist);
	const a = Math.acos(
		Math.max(-1, Math.min(1, (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist))),
	);
	const c = Math.cos(a * side);
	const s = Math.sin(a * side);
	const mid = add(base, { x: dir.x * c - dir.y * s, y: dir.x * s + dir.y * c }, l1);
	return { mid, tip };
}

const THUMB = { l1: 3.7, l2: 3.0 };

/** Right hand holding the phone from the lower right. `target` is where the thumb tip should be
 *  (phone space) or null to rest it on the edge. */
export function holderHand(d: Dims, target: { p: P2; lift: number } | null): HandShapes {
	const { W, H } = d;
	// Slide the hand up for high targets, so the thumb can reach them.
	const base0: P2 = { x: W + 0.15, y: -H * 0.4 };
	const need = target ? target.p.y - (base0.y + THUMB.l1 + THUMB.l2 - 2.2) : 0;
	const up = Math.max(0, Math.min(H * 1.05, need));
	const base = add(base0, { x: 0, y: up });

	const wrist: P2 = { x: W + 1.3, y: -H - 1.4 + up };
	const back: Capsule[] = [
		cap(wrist, { x: W + 6.5, y: -H - 18 + up }, 2.9, 3.3),
		// Palm behind the phone: only its right and lower rims show.
		cap({ x: W + 0.4, y: -H * 0.78 + up }, { x: -W * 0.1, y: -H * 0.32 + up }, 3.6, 3.1),
		cap(wrist, { x: W + 1.0, y: -H * 0.55 + up }, 2.8, 2.5),
	];
	const front: Capsule[] = [];
	const nails: HandShapes["nails"] = [];

	// Fingers curl round the left edge: their middle sections show left of the phone, and the
	// fingertips come over the bezel.
	const rows = [0.06, -0.16, -0.37, -0.56];
	rows.forEach((k, i) => {
		const y = H * k + up;
		const r = [0.76, 0.8, 0.76, 0.66][i];
		const knuckle: P2 = { x: -W - 0.15, y: y - 0.55 };
		back.push(cap({ x: -W + 1.5, y: y - 1.1 }, knuckle, r * 1.05, r));
		const tipEnd: P2 = { x: -W + 0.42 - (i === 3 ? 0.15 : 0), y: y + 0.12 };
		front.push(cap({ x: -W - 0.55, y: y - 0.25 }, tipEnd, r, r * 0.88));
		nails.push({ at: add(tipEnd, { x: -0.25, y: 0.02 }), dir: { x: 1, y: 0.2 }, r: r * 0.55 });
	});

	// Ball of the thumb over the right edge.
	front.push(cap({ x: W + 1.4, y: -H * 0.72 + up }, add(base, { x: 0.25, y: -0.6 }), 2.2, 1.55));

	const tips: HandShapes["tips"] = [];
	const aim = target ? target.p : { x: W + 0.05, y: base.y + 5.2 };
	const { mid, tip } = twoBone(base, aim, THUMB.l1, THUMB.l2, -1);
	const swell = target ? 1 + Math.max(0, target.lift) * 0.06 : 1;
	front.push(cap(base, mid, 1.42, 1.2));
	front.push(cap(mid, tip, 1.2 * swell, 1.05 * swell));
	const dir = norm(sub(tip, mid));
	nails.push({ at: add(tip, dir, -0.35), dir, r: 0.62 * swell });
	if (target) tips.push({ tip, joint: mid, lift: target.lift });
	return { back, front, nails, tips };
}

/** Right hand pointing with the index finger, from the lower right. `index` is the fingertip
 *  target; `thumb`, when set, is where the thumb tip goes (pinching). */
export function pointerHand(index: { p: P2; lift: number }, thumb: P2 | null): HandShapes {
	const d = norm({ x: -0.42, y: 1 }); // finger direction
	const right = { x: -perp(d).x, y: -perp(d).y }; // toward the pinky side
	const swell = 1 + Math.max(0, index.lift) * 0.05;
	const tip = index.p;
	const dip = add(add(tip, d, -2.3), right, 0.12);
	const mcp = add(add(tip, d, -6.6), right, 0.45);
	const fist = add(add(mcp, d, -2.9), right, 2.3);
	const front: Capsule[] = [
		cap(add(fist, d, -3), add(add(fist, d, -24), right, 6), 3.1, 3.5),
		cap(add(fist, right, -0.8), add(fist, right, 1.0), 3.5, 3.3),
		// Curled fingers: knuckle row along the top of the fist.
		cap(add(mcp, right, 1.75), add(add(mcp, right, 1.6), d, -2.2), 1.05, 1.0),
		cap(add(add(mcp, right, 3.3), d, -0.5), add(add(mcp, right, 3.1), d, -2.6), 1.0, 0.95),
		cap(add(add(mcp, right, 4.6), d, -1.4), add(add(mcp, right, 4.3), d, -3.2), 0.88, 0.85),
		cap(mcp, dip, 1.05, 0.95),
		cap(dip, tip, 0.95 * swell, 0.86 * swell),
	];
	const nails: HandShapes["nails"] = [{ at: add(tip, d, -0.4), dir: d, r: 0.55 * swell }];
	const tips: HandShapes["tips"] = [{ tip, joint: dip, lift: index.lift }];

	const thumbBase = add(add(fist, right, -3.2), d, -1.2);
	const aim = thumb ?? add(add(mcp, right, -1.2), d, -1.0);
	const t = twoBone(thumbBase, aim, 3.4, 2.9, 1);
	front.push(cap(thumbBase, t.mid, 1.45, 1.2), cap(t.mid, t.tip, 1.15, 1.0));
	if (thumb) {
		const td = norm(sub(t.tip, t.mid));
		nails.push({ at: add(t.tip, td, -0.35), dir: td, r: 0.58 });
		tips.push({ tip: t.tip, joint: t.mid, lift: index.lift });
	}
	return { back: [], front, nails, tips };
}

export function mirror(h: HandShapes): HandShapes {
	const m = (p: P2): P2 => ({ x: -p.x, y: p.y });
	const mc = (c: Capsule): Capsule => ({ ...c, a: m(c.a), b: m(c.b) });
	return {
		back: h.back.map(mc),
		front: h.front.map(mc),
		nails: h.nails.map((n) => ({ ...n, at: m(n.at), dir: m(n.dir) })),
		tips: h.tips.map((t) => ({ ...t, tip: m(t.tip), joint: m(t.joint) })),
	};
}

// ---------------------------------------------------------------------------------------------
// Drawing

export type Project = (p: P2) => P2;

function capsulePath(ctx: CanvasRenderingContext2D, a: P2, b: P2, ra: number, rb: number) {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const dist = Math.hypot(dx, dy);
	if (dist < 1e-3) {
		ctx.moveTo(a.x + Math.max(ra, rb), a.y);
		ctx.arc(a.x, a.y, Math.max(ra, rb), 0, Math.PI * 2);
		return;
	}
	const th = Math.atan2(dy, dx);
	const phi = Math.asin(Math.max(-1, Math.min(1, (ra - rb) / dist)));
	ctx.moveTo(
		a.x + ra * Math.cos(th + Math.PI / 2 + phi),
		a.y + ra * Math.sin(th + Math.PI / 2 + phi),
	);
	ctx.arc(a.x, a.y, ra, th + Math.PI / 2 + phi, th + (3 * Math.PI) / 2 - phi);
	ctx.arc(b.x, b.y, rb, th - Math.PI / 2 - phi, th + Math.PI / 2 + phi);
	ctx.closePath();
}

function shade(hex: string, k: number): string {
	const n = Number.parseInt(hex.slice(1), 16);
	const ch = (v: number) => Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k);
	return `rgb(${ch((n >> 16) & 255)},${ch((n >> 8) & 255)},${ch(n & 255)})`;
}

/** Draws one layer of capsules as a single outlined, softly lit shape. */
export function drawLayer(
	out: CanvasRenderingContext2D,
	scratch: HTMLCanvasElement,
	capsules: Capsule[],
	nails: HandShapes["nails"],
	project: Project,
	pxPerCm: number,
	skin: string,
	dropShadow: boolean,
) {
	if (capsules.length === 0) return;
	if (scratch.width !== out.canvas.width || scratch.height !== out.canvas.height) {
		scratch.width = out.canvas.width;
		scratch.height = out.canvas.height;
	}
	const ctx = scratch.getContext("2d") as CanvasRenderingContext2D;
	ctx.clearRect(0, 0, scratch.width, scratch.height);
	const px = capsules.map((c) => ({
		a: project(c.a),
		b: project(c.b),
		ra: c.ra * pxPerCm,
		rb: c.rb * pxPerCm,
	}));
	const line = Math.max(1.5, pxPerCm * 0.09);
	const path = (grow: number, shift: P2 = { x: 0, y: 0 }, scale = 1) => {
		ctx.beginPath();
		for (const c of px)
			capsulePath(ctx, add(c.a, shift), add(c.b, shift), c.ra * scale + grow, c.rb * scale + grow);
	};

	// Outline, then body.
	path(line);
	ctx.fillStyle = shade(skin, -0.42);
	ctx.fill("nonzero");
	path(0);
	ctx.fillStyle = skin;
	ctx.fill("nonzero");

	// Soft form shading, clipped to the body: shadow on the lower right, light on the upper left.
	ctx.save();
	path(0);
	ctx.clip("nonzero");
	ctx.filter = `blur(${Math.round(pxPerCm * 0.55)}px)`;
	ctx.globalAlpha = 0.55;
	path(-pxPerCm * 0.1, { x: pxPerCm * 0.45, y: pxPerCm * 0.55 }, 0.95);
	ctx.lineWidth = pxPerCm * 0.7;
	ctx.strokeStyle = shade(skin, -0.28);
	ctx.stroke();
	ctx.globalAlpha = 0.6;
	path(-pxPerCm * 0.35, { x: -pxPerCm * 0.22, y: -pxPerCm * 0.28 }, 0.7);
	ctx.fillStyle = shade(skin, 0.3);
	ctx.fill("nonzero");
	ctx.restore();

	for (const n of nails) {
		const c = project(n.at);
		const tip = project(add(n.at, n.dir, 1));
		const ang = Math.atan2(tip.y - c.y, tip.x - c.x);
		ctx.beginPath();
		ctx.ellipse(c.x, c.y, n.r * pxPerCm * 0.95, n.r * pxPerCm * 0.72, ang, 0, Math.PI * 2);
		ctx.fillStyle = shade(skin, 0.38);
		ctx.globalAlpha = 0.6;
		ctx.fill();
		ctx.globalAlpha = 1;
		ctx.lineWidth = line * 0.6;
		ctx.strokeStyle = shade(skin, -0.25);
		ctx.stroke();
	}

	out.save();
	if (dropShadow) {
		out.shadowColor = "rgba(0,0,0,0.28)";
		out.shadowBlur = pxPerCm * 1.2;
		out.shadowOffsetX = pxPerCm * 0.35;
		out.shadowOffsetY = pxPerCm * 0.5;
	}
	out.drawImage(scratch, 0, 0);
	out.restore();
}
