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
	/** Glove cuffs: centre, direction toward the arm, half-width and half-depth of the opening. */
	cuffs: { at: P2; dir: P2; rx: number; ry: number }[];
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
	const base0: P2 = { x: W + 0.75, y: -H * 0.4 };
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
		// Fingertips stop on the metal rim: they never cover the screen.
		const tipEnd: P2 = { x: -W + 0.06 - (i === 3 ? 0.1 : 0), y: y + 0.12 };
		front.push(cap({ x: -W - 0.55, y: y - 0.25 }, tipEnd, r, r * 0.88));
		nails.push({ at: add(tipEnd, { x: -0.25, y: 0.02 }), dir: { x: 1, y: 0.2 }, r: r * 0.55 });
	});

	// Ball of the thumb over the right edge.
	front.push(cap({ x: W + 1.9, y: -H * 0.75 + up }, add(base, { x: 0.65, y: -0.7 }), 1.9, 1.4));

	const tips: HandShapes["tips"] = [];
	const aim = target ? target.p : { x: W + 0.1, y: base.y + 5.2 };
	const { mid, tip } = twoBone(base, aim, THUMB.l1, THUMB.l2, -1);
	const swell = target ? 1 + Math.max(0, target.lift) * 0.06 : 1;
	front.push(cap(base, mid, 1.22, 1.02));
	front.push(cap(mid, tip, 1.02 * swell, 0.9 * swell));
	const dir = norm(sub(tip, mid));
	nails.push({ at: add(tip, dir, -0.3), dir, r: 0.53 * swell });
	if (target) tips.push({ tip, joint: mid, lift: target.lift });
	return { back, front, nails, tips, cuffs: [] };
}

/** Right hand pointing with the index finger, from the lower right. `index` is the fingertip
 *  target; `thumb`, when set, is where the thumb tip goes (pinching). A `glove` hand is the
 *  cartoon kind: chunkier fingers, no forearm, a cuff at the wrist. */
export function pointerHand(
	index: { p: P2; lift: number },
	thumb: P2 | null,
	glove = false,
): HandShapes {
	if (!glove) return pointerShapes(index, thumb, false);
	// The glove is a smaller, icon-like hand: build it at full size, then shrink it about the
	// fingertip (the pinch target is mapped into the unshrunk space first so it still lands).
	const s = GLOVE_SCALE;
	const tip = index.p;
	const grow = (p: P2): P2 => add(tip, sub(p, tip), 1 / s);
	const shrink = (p: P2): P2 => add(tip, sub(p, tip), s);
	const h = pointerShapes(index, thumb && grow(thumb), true);
	const sc = (c: Capsule): Capsule => ({
		a: shrink(c.a),
		b: shrink(c.b),
		ra: c.ra * s,
		rb: c.rb * s,
	});
	return {
		back: [],
		front: h.front.map(sc),
		nails: [],
		tips: h.tips.map((t) => ({ ...t, tip: shrink(t.tip), joint: shrink(t.joint) })),
		cuffs: h.cuffs.map((c) => ({ ...c, at: shrink(c.at), rx: c.rx * s, ry: c.ry * s })),
	};
}

const GLOVE_SCALE = 0.55;

function pointerShapes(
	index: { p: P2; lift: number },
	thumb: P2 | null,
	glove: boolean,
): HandShapes {
	const d = norm({ x: -0.42, y: 1 }); // finger direction
	const right = { x: -perp(d).x, y: -perp(d).y }; // toward the pinky side
	const k = glove ? 1.3 : 1; // finger thickness
	const swell = 1 + Math.max(0, index.lift) * 0.05;
	const tip = index.p;
	const dip = add(add(tip, d, -2.3), right, 0.12);
	const mcp = add(add(tip, d, -6.6), right, 0.45);
	const fist = add(add(mcp, d, -2.9), right, 2.3);
	const front: Capsule[] = [
		...(glove ? [] : [cap(add(fist, d, -3), add(add(fist, d, -24), right, 6), 3.1, 3.5)]),
		cap(
			add(fist, right, -0.8),
			add(fist, right, 1.0),
			3.5 * (glove ? 1.08 : 1),
			3.3 * (glove ? 1.08 : 1),
		),
		// Curled fingers: knuckle row along the top of the fist.
		cap(add(mcp, right, 1.75), add(add(mcp, right, 1.6), d, -2.2), 1.05 * k, 1.0 * k),
		cap(add(add(mcp, right, 3.3), d, -0.5), add(add(mcp, right, 3.1), d, -2.6), 1.0 * k, 0.95 * k),
		cap(add(add(mcp, right, 4.6), d, -1.4), add(add(mcp, right, 4.3), d, -3.2), 0.88 * k, 0.85 * k),
		cap(mcp, dip, 1.05 * k, 0.95 * k),
		cap(dip, tip, 0.95 * k * swell, 0.86 * k * swell),
	];
	const nails: HandShapes["nails"] = glove
		? []
		: [{ at: add(tip, d, -0.4), dir: d, r: 0.55 * swell }];
	const tips: HandShapes["tips"] = [{ tip, joint: dip, lift: index.lift }];

	const thumbBase = add(add(fist, right, -3.2), d, -1.2);
	const aim = thumb ?? add(add(mcp, right, -1.2), d, -1.0);
	const t = twoBone(thumbBase, aim, 3.4, 2.9, 1);
	front.push(cap(thumbBase, t.mid, 1.45 * k, 1.2 * k), cap(t.mid, t.tip, 1.15 * k, 1.0 * k));
	if (thumb) {
		const td = norm(sub(t.tip, t.mid));
		if (!glove) nails.push({ at: add(t.tip, td, -0.35), dir: td, r: 0.58 });
		tips.push({ tip: t.tip, joint: t.mid, lift: index.lift });
	}
	const arm = norm(add(d, right, -0.45));
	const cuffs = glove
		? [{ at: add(add(fist, d, -3.4), right, 0.9), dir: { x: -arm.x, y: -arm.y }, rx: 3.1, ry: 1.7 }]
		: [];
	return { back: [], front, nails, tips, cuffs };
}

export function mirror(h: HandShapes): HandShapes {
	const m = (p: P2): P2 => ({ x: -p.x, y: p.y });
	const mc = (c: Capsule): Capsule => ({ ...c, a: m(c.a), b: m(c.b) });
	return {
		back: h.back.map(mc),
		front: h.front.map(mc),
		nails: h.nails.map((n) => ({ ...n, at: m(n.at), dir: m(n.dir) })),
		tips: h.tips.map((t) => ({ ...t, tip: m(t.tip), joint: m(t.joint) })),
		cuffs: h.cuffs.map((c) => ({ ...c, at: m(c.at), dir: m(c.dir) })),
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

export type DrawStyle = "outlined" | "soft" | "glove";

let grainCanvas: HTMLCanvasElement | null = null;

/** Deterministic noise tile (same grain in preview and export). */
function grain(): HTMLCanvasElement {
	if (grainCanvas) return grainCanvas;
	const c = document.createElement("canvas");
	c.width = c.height = 128;
	const g = c.getContext("2d") as CanvasRenderingContext2D;
	const img = g.createImageData(128, 128);
	let seed = 1234567;
	for (let i = 0; i < img.data.length; i += 4) {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		const v = seed & 255;
		img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
		img.data[i + 3] = 255;
	}
	g.putImageData(img, 0, 0);
	grainCanvas = c;
	return c;
}

/** Darker and warmer (toward red/orange), like skin in shadow. */
function warm(hex: string, k: number): string {
	const n = Number.parseInt(hex.slice(1), 16);
	const r = (n >> 16) & 255;
	const gr = (n >> 8) & 255;
	const b = n & 255;
	const f = 1 + k;
	return `rgb(${Math.round(Math.min(255, r * (f + 0.12)))},${Math.round(gr * f * 0.92)},${Math.round(b * f * 0.8)})`;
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
	cuffs: HandShapes["cuffs"] = [],
	style: DrawStyle = "outlined",
) {
	const glove = style === "glove";
	const soft = style === "soft";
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

	// Outline (not for the soft painterly style), then body.
	const outline = glove ? "rgb(150,168,192)" : shade(skin, -0.42);
	const shadowTone = glove ? "rgb(196,210,230)" : soft ? warm(skin, -0.32) : shade(skin, -0.28);
	if (!soft) {
		path(line);
		ctx.fillStyle = outline;
		ctx.fill("nonzero");
	}
	path(0);
	if (soft) {
		// Painterly: light from above, warm and saturated where the hand turns away.
		const ys = px.flatMap((c) => [c.a.y - c.ra, c.b.y - c.rb, c.a.y + c.ra, c.b.y + c.rb]);
		const g = ctx.createLinearGradient(0, Math.min(...ys), 0, Math.max(...ys));
		g.addColorStop(0, shade(skin, 0.28));
		g.addColorStop(0.45, skin);
		g.addColorStop(1, warm(skin, -0.28));
		ctx.fillStyle = g;
	} else if (glove) {
		// Satin glove: light from the upper left across the whole silhouette.
		const xs = px.flatMap((c) => [c.a.x, c.b.x]);
		const ys = px.flatMap((c) => [c.a.y, c.b.y]);
		const g = ctx.createLinearGradient(
			Math.min(...xs),
			Math.min(...ys),
			Math.max(...xs),
			Math.max(...ys),
		);
		g.addColorStop(0, shade(skin, 0.5));
		g.addColorStop(0.55, skin);
		g.addColorStop(1, shade(skin, -0.1));
		ctx.fillStyle = g;
	} else {
		ctx.fillStyle = skin;
	}
	ctx.fill("nonzero");

	// Soft form shading, clipped to the body: shadow on the lower right, light on the upper left.
	ctx.save();
	path(0);
	ctx.clip("nonzero");
	ctx.filter = `blur(${Math.round(pxPerCm * 0.55)}px)`;
	ctx.globalAlpha = glove ? 0.32 : soft ? 0.7 : 0.55;
	path(-pxPerCm * 0.1, { x: pxPerCm * 0.45, y: pxPerCm * 0.55 }, 0.95);
	ctx.lineWidth = pxPerCm * 0.7;
	ctx.strokeStyle = shadowTone;
	ctx.stroke();
	if (!glove) {
		ctx.globalAlpha = soft ? 0.45 : 0.6;
		path(-pxPerCm * 0.35, { x: -pxPerCm * 0.22, y: -pxPerCm * 0.28 }, 0.7);
		ctx.fillStyle = shade(skin, soft ? 0.4 : 0.3);
		ctx.fill("nonzero");
	}
	if (soft) {
		// Fine film grain, like a printed illustration.
		ctx.filter = "none";
		ctx.globalAlpha = 0.16;
		ctx.globalCompositeOperation = "overlay";
		ctx.fillStyle = ctx.createPattern(grain(), "repeat") as CanvasPattern;
		ctx.fillRect(0, 0, scratch.width, scratch.height);
	}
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
		if (!soft) {
			ctx.lineWidth = line * 0.6;
			ctx.strokeStyle = shade(skin, -0.25);
			ctx.stroke();
		}
	}

	for (const c of cuffs) {
		const at = project(c.at);
		const toward = project(add(c.at, c.dir, 1));
		const ang = Math.atan2(toward.y - at.y, toward.x - at.x) + Math.PI / 2;
		const rx = c.rx * pxPerCm;
		const ry = c.ry * pxPerCm;
		const ux = Math.cos(ang - Math.PI / 2);
		const uy = Math.sin(ang - Math.PI / 2);
		// Cuff band, then the opening seen at an angle.
		ctx.beginPath();
		ctx.ellipse(at.x, at.y, rx + line, ry + line, ang, 0, Math.PI * 2);
		ctx.fillStyle = outline;
		ctx.fill();
		ctx.beginPath();
		ctx.ellipse(at.x, at.y, rx, ry, ang, 0, Math.PI * 2);
		const g = ctx.createLinearGradient(
			at.x - ux * ry,
			at.y - uy * ry,
			at.x + ux * ry,
			at.y + uy * ry,
		);
		g.addColorStop(0, shade(skin, 0.4));
		g.addColorStop(1, shadowTone);
		ctx.fillStyle = g;
		ctx.fill();
		ctx.beginPath();
		ctx.ellipse(
			at.x + ux * ry * 0.18,
			at.y + uy * ry * 0.18,
			rx * 0.68,
			ry * 0.58,
			ang,
			0,
			Math.PI * 2,
		);
		ctx.fillStyle = shadowTone;
		ctx.fill();
		ctx.lineWidth = line * 0.7;
		ctx.strokeStyle = outline;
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
