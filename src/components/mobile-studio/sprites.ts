/**
 * Cut-out ("puppet") hands made from the illustration sheet (scripts/mobile-studio/
 * cut-hand-sheet.py). The holding hand is static except its thumb, which is two pieces rotating
 * about their joints (two-bone IK); the pointing hand moves as one piece, and opens or closes its
 * thumb for pinches. All rig coordinates are in sheet pixels; a 2D affine maps the sheet's
 * magenta phone screen onto the 3D phone's screen as the camera sees it.
 */

import { type P2, twoBone } from "./hand2d";
import backUrl from "./sprites/holder-back.png";
import fingersUrl from "./sprites/holder-fingers.png";
import pointerUrl from "./sprites/pointer-body.png";
import pointerThumbUrl from "./sprites/pointer-thumb.png";
import rig from "./sprites/rig.json";
import distalUrl from "./sprites/thumb-distal.png";
import proximalUrl from "./sprites/thumb-proximal.png";

interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface Sprites {
	back: HTMLCanvasElement; // palm with the forearm extended out of frame
	backBox: Box;
	fingers: HTMLImageElement;
	proximal: HTMLImageElement;
	distal: HTMLImageElement;
	pointer: HTMLImageElement;
	pointerThumb: HTMLImageElement;
}

let loading: Promise<Sprites> | null = null;

function image(url: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error(`Could not load ${url}`));
		img.src = url;
	});
}

/** The sheet's wrist ends in a straight cut; continue the forearm out of any frame by repeating
 *  its last rows along the arm's direction. */
function extendForearm(back: HTMLImageElement): { canvas: HTMLCanvasElement; box: Box } {
	const extra = 1400;
	const dx = 0.42; // forearm slope: px right per px down
	const c = document.createElement("canvas");
	c.width = back.width + Math.ceil(extra * dx);
	c.height = back.height + extra;
	const ctx = c.getContext("2d") as CanvasRenderingContext2D;
	// Sample a few rows above the very edge, which is soft.
	const strip = 4;
	const from = back.height - 14;
	for (let k = extra; k > 0; k -= 2) {
		ctx.drawImage(back, 0, from, back.width, strip, k * dx, from + k, back.width, strip);
	}
	ctx.drawImage(back, 0, 0);
	const b = rig.holder.back;
	return { canvas: c, box: { x: b.x, y: b.y, w: c.width, h: c.height } };
}

export function loadSprites(): Promise<Sprites> {
	loading ??= Promise.all(
		[backUrl, fingersUrl, proximalUrl, distalUrl, pointerUrl, pointerThumbUrl].map(image),
	).then(([back, fingers, proximal, distal, pointer, pointerThumb]) => {
		const ext = extendForearm(back);
		return { back: ext.canvas, backBox: ext.box, fingers, proximal, distal, pointer, pointerThumb };
	});
	return loading;
}

// ---------------------------------------------------------------------------------------------

/** Maps sheet pixels to canvas pixels: canvas = A·p + t. */
export interface Affine {
	a: number;
	b: number;
	c: number;
	d: number;
	e: number;
	f: number;
}

const [SX0, SY0, SX1, SY1] = rig.screen;
export const SHEET_SCREEN = { x: SX0, y: SY0, w: SX1 - SX0, h: SY1 - SY0 };

/** Affine taking the sheet's screen rectangle to the given canvas points of the phone screen's
 *  top-left, top-right and bottom-left corners. */
export function screenAffine(tl: P2, tr: P2, bl: P2): Affine {
	const a = (tr.x - tl.x) / SHEET_SCREEN.w;
	const b = (tr.y - tl.y) / SHEET_SCREEN.w;
	const c = (bl.x - tl.x) / SHEET_SCREEN.h;
	const d = (bl.y - tl.y) / SHEET_SCREEN.h;
	return { a, b, c, d, e: tl.x - a * SX0 - c * SY0, f: tl.y - b * SX0 - d * SY0 };
}

/** Screen point (0..1) to sheet pixels. */
const onSheet = (x: number, y: number): P2 => ({
	x: SHEET_SCREEN.x + x * SHEET_SCREEN.w,
	y: SHEET_SCREEN.y + y * SHEET_SCREEN.h,
});

/** Sheet pixels back to a screen point (0..1). */
export const toScreen = (p: P2): P2 => ({
	x: (p.x - SHEET_SCREEN.x) / SHEET_SCREEN.w,
	y: (p.y - SHEET_SCREEN.y) / SHEET_SCREEN.h,
});

function setTransform(ctx: CanvasRenderingContext2D, m: Affine) {
	ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
}

function joint(ctx: CanvasRenderingContext2D, at: P2, r: number, colour: string) {
	ctx.beginPath();
	ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
	ctx.fillStyle = colour;
	ctx.fill();
}

/** Draws `img` (whose sheet box is `box`) rotated by `angle` about `pivot`, with the pivot moved
 *  to `to`, scaled by `k` about the pivot. */
function piece(
	ctx: CanvasRenderingContext2D,
	img: CanvasImageSource,
	box: Box,
	pivot: P2,
	to: P2,
	angle: number,
	k = 1,
) {
	ctx.save();
	ctx.translate(to.x, to.y);
	ctx.rotate(angle);
	ctx.scale(k, k);
	ctx.drawImage(img, box.x - pivot.x, box.y - pivot.y, box.w, box.h);
	ctx.restore();
}

const H = rig.holder;
const BASE: P2 = { x: H.base[0], y: H.base[1] };
const JOINT: P2 = { x: H.joint[0], y: H.joint[1] };
const TIP: P2 = { x: H.tip[0], y: H.tip[1] };
const L1 = Math.hypot(JOINT.x - BASE.x, JOINT.y - BASE.y);
const L2 = Math.hypot(TIP.x - JOINT.x, TIP.y - JOINT.y);
const ang = (a: P2, b: P2) => Math.atan2(b.y - a.y, b.x - a.x);
const REST1 = ang(BASE, JOINT);
const REST2 = ang(JOINT, TIP);

/** Holding hand. `target` is the thumb tip as a screen point (0..1) in the hand's own (right-hand)
 *  frame, or null to rest. Returns fingertips for screen shadows, as screen points. */
export function drawHolder(
	back: CanvasRenderingContext2D,
	front: CanvasRenderingContext2D,
	s: Sprites,
	m: Affine,
	target: { x: number; y: number; lift: number } | null,
): { tip: P2; joint: P2; lift: number }[] {
	const goal = target ? onSheet(target.x, target.y) : TIP;
	// Slide the palm (not the pinned fingertips) when the thumb alone can't reach.
	const d = { x: goal.x - BASE.x, y: goal.y - BASE.y };
	const dist = Math.hypot(d.x, d.y);
	// At rest the drawn thumb is nearly straight, so slide only beyond its full length.
	const reach = L1 + L2 - 0.5;
	let sx = 0;
	let sy = 0;
	if (dist > reach) {
		sx = d.x - (d.x / dist) * reach;
		sy = d.y - (d.y / dist) * reach;
	}
	sx = Math.max(-SHEET_SCREEN.w * 0.45, Math.min(0, sx));
	// Up only: moving down would show the end of the drawn wrist.
	sy = Math.max(-SHEET_SCREEN.h * 0.85, Math.min(0, sy));
	const base = { x: BASE.x + sx, y: BASE.y + sy };
	// Bend the knuckle outward (to the right of the base→tip line), like a relaxed thumb.
	const { mid, tip } = twoBone(base, goal, L1, L2, 1);
	const lift = target ? Math.max(0, target.lift) : 0;
	const k = 1 + lift * 0.05; // a lifted thumb is nearer the camera

	back.save();
	setTransform(back, m);
	back.drawImage(s.back, s.backBox.x + sx, s.backBox.y + sy);
	back.restore();

	front.save();
	setTransform(front, m);
	front.drawImage(s.fingers, H.fingers.x, H.fingers.y, H.fingers.w, H.fingers.h);
	piece(front, s.proximal, H.proximal, BASE, base, ang(base, mid) - REST1, k);
	piece(front, s.distal, H.distal, JOINT, mid, ang(mid, tip) - REST2, k);
	front.restore();

	return target ? [{ tip: toScreen(tip), joint: toScreen(mid), lift }] : [];
}

const P = rig.pointer;
const P_TIP: P2 = { x: P.tip[0], y: P.tip[1] };
const P_THUMB_BASE: P2 = { x: P.thumbBase[0], y: P.thumbBase[1] };
const P_THUMB_TIP: P2 = { x: P.thumbTip[0], y: P.thumbTip[1] };

/** Pointing hand: the index fingertip goes to `index` (screen point, right-hand frame); `thumb`,
 *  when set, is where the thumb tip should go for a pinch. */
export function drawPointer(
	ctx: CanvasRenderingContext2D,
	s: Sprites,
	m: Affine,
	index: { x: number; y: number; lift: number },
	thumb: { x: number; y: number } | null,
): { tip: P2; joint: P2; lift: number }[] {
	const at = onSheet(index.x, index.y);
	const lift = Math.max(0, index.lift);
	const k = 1 + lift * 0.06;
	ctx.save();
	setTransform(ctx, m);
	ctx.translate(at.x, at.y);
	ctx.scale(k, k);
	ctx.translate(-P_TIP.x, -P_TIP.y);
	// Thumb: rotated about its base so its tip lands on the pinch point.
	let thumbAngle = 0;
	if (thumb) {
		const want = onSheet(thumb.x, thumb.y);
		const local = { x: P_TIP.x + (want.x - at.x) / k, y: P_TIP.y + (want.y - at.y) / k };
		thumbAngle = ang(P_THUMB_BASE, local) - ang(P_THUMB_BASE, P_THUMB_TIP);
	}
	joint(ctx, P_THUMB_BASE, P.jointRadius, P.jointColour);
	ctx.drawImage(s.pointer, P.body.x, P.body.y, P.body.w, P.body.h);
	piece(ctx, s.pointerThumb, P.thumb, P_THUMB_BASE, P_THUMB_BASE, thumbAngle);
	ctx.restore();

	const tips = [{ tip: toScreen(at), joint: toScreen({ x: at.x + 20, y: at.y + 60 }), lift }];
	if (thumb)
		tips.push({
			tip: { x: thumb.x, y: thumb.y },
			joint: { x: thumb.x - 0.04, y: thumb.y + 0.08 },
			lift,
		});
	return tips;
}
