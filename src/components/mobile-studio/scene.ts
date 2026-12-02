/**
 * Three.js scene for the Mobile Studio: a phone whose screen plays the recording, a hand holding
 * it, and (optionally) a second hand that taps. Units are centimetres, the phone is centred on the
 * origin with its screen facing +Z (the camera).
 *
 * The hands are procedural (tapered capsules, no external model): fingers are point chains, and the
 * fingers that touch the screen are posed with FABRIK inverse kinematics every frame. Nothing here
 * keeps per-frame state, so `render(t)` always draws the same picture for the same `t`: preview and
 * export match exactly.
 */
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { buildKeys, type Gesture, type HandMode, sampleKeys, touchStarts } from "./gestures";

export type DeviceStyle = "iphone" | "android" | "minimal";
export type TouchStyle = "circle" | "ripple" | "none";

export interface StudioSettings {
	mode: HandMode;
	showHands: boolean;
	skin: string;
	device: DeviceStyle;
	frameColor: string;
	background: [string, string];
	touchStyle: TouchStyle;
	touchColor: string;
	tilt: number; // -1..1, rotates the phone slightly toward one side
	zoom: number; // 0.6..1.6
	width: number;
	height: number;
}

export const DEFAULT_SETTINGS: StudioSettings = {
	mode: "right",
	showHands: true,
	skin: "#c68863",
	device: "iphone",
	frameColor: "#2b2b2e",
	background: ["#2a2d8f", "#0d0f3a"],
	touchStyle: "circle",
	touchColor: "#ffffff",
	tilt: 0.25,
	zoom: 1,
	width: 1080,
	height: 1920,
};

const SCREEN_W = 6.8;
const BEZEL = 0.24;
const DEPTH = 0.82;
const HOVER = 1.5; // fingertip height above the glass at lift = 1

const Y = new THREE.Vector3(0, 1, 0);
const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------------------------------------
// Geometry helpers

function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
	const s = new THREE.Shape();
	const x = -w / 2;
	const y = -h / 2;
	s.moveTo(x + r, y);
	s.lineTo(x + w - r, y);
	s.quadraticCurveTo(x + w, y, x + w, y + r);
	s.lineTo(x + w, y + h - r);
	s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
	s.lineTo(x + r, y + h);
	s.quadraticCurveTo(x, y + h, x, y + h - r);
	s.lineTo(x, y + r);
	s.quadraticCurveTo(x, y, x + r, y);
	return s;
}

/** Flat rounded rectangle with UVs spanning 0..1 over its bounds. */
function roundedRectGeometry(w: number, h: number, r: number): THREE.ShapeGeometry {
	const g = new THREE.ShapeGeometry(roundedRectShape(w, h, r), 24);
	const pos = g.attributes.position;
	const uv = g.attributes.uv;
	for (let i = 0; i < pos.count; i++) {
		uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
	}
	return g;
}

/** Capsule from y=0 (radius r1) to y=len (radius r2), rounded at both ends. */
function taperedCapsule(r1: number, r2: number, len: number): THREE.LatheGeometry {
	const pts: THREE.Vector2[] = [];
	const n = 10;
	for (let i = 0; i <= n; i++) {
		const a = -Math.PI / 2 + (i / n) * (Math.PI / 2);
		pts.push(new THREE.Vector2(Math.cos(a) * r1 + 1e-4, Math.sin(a) * r1));
	}
	for (let i = 0; i <= n; i++) {
		const a = (i / n) * (Math.PI / 2);
		pts.push(new THREE.Vector2(Math.cos(a) * r2 + 1e-4, len + Math.sin(a) * r2));
	}
	return new THREE.LatheGeometry(pts, 22);
}

// ---------------------------------------------------------------------------------------------
// Finger chains + IK

class Chain {
	readonly points: THREE.Vector3[];
	private readonly rest: THREE.Vector3[];
	private readonly lengths: number[];
	private readonly segments: THREE.Mesh[] = [];

	constructor(
		rest: THREE.Vector3[],
		readonly radii: number[],
		skin: THREE.Material,
		parent: THREE.Object3D,
	) {
		this.rest = rest.map((p) => p.clone());
		this.points = rest.map((p) => p.clone());
		this.lengths = rest.slice(1).map((p, i) => p.distanceTo(rest[i]));
		this.lengths.forEach((len, i) => {
			const mesh = new THREE.Mesh(taperedCapsule(radii[i], radii[i + 1], len), skin);
			parent.add(mesh);
			this.segments.push(mesh);
		});
		this.sync();
	}

	get tip(): THREE.Vector3 {
		return this.points[this.points.length - 1];
	}

	/** FABRIK from the rest pose (so the result depends only on the target). `floorZ` keeps the
	 *  joints in front of the glass while they are over the screen. */
	solve(target: THREE.Vector3, floor?: (p: THREE.Vector3, r: number) => void) {
		const p = this.points;
		this.rest.forEach((q, i) => p[i].copy(q));
		const base = this.rest[0];
		const n = p.length;
		for (let iter = 0; iter < 14; iter++) {
			p[n - 1].copy(target);
			for (let i = n - 2; i >= 0; i--) {
				const dir = p[i]
					.clone()
					.sub(p[i + 1])
					.normalize();
				p[i].copy(p[i + 1]).addScaledVector(dir, this.lengths[i]);
			}
			p[0].copy(base);
			for (let i = 1; i < n; i++) {
				if (floor) floor(p[i], this.radii[i]);
				const dir = p[i]
					.clone()
					.sub(p[i - 1])
					.normalize();
				p[i].copy(p[i - 1]).addScaledVector(dir, this.lengths[i - 1]);
			}
		}
		this.sync();
	}

	sync() {
		const p = this.points;
		this.segments.forEach((mesh, i) => {
			const dir = p[i + 1].clone().sub(p[i]).normalize();
			mesh.position.copy(p[i]);
			mesh.quaternion.setFromUnitVectors(Y, dir);
		});
	}
}

function ball(parent: THREE.Object3D, mat: THREE.Material, p: THREE.Vector3, s: THREE.Vector3) {
	const m = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 18), mat);
	m.position.copy(p);
	m.scale.copy(s);
	parent.add(m);
	return m;
}

function limb(
	parent: THREE.Object3D,
	mat: THREE.Material,
	a: THREE.Vector3,
	b: THREE.Vector3,
	r1: number,
	r2: number,
) {
	const m = new THREE.Mesh(taperedCapsule(r1, r2, a.distanceTo(b)), mat);
	m.position.copy(a);
	m.quaternion.setFromUnitVectors(Y, b.clone().sub(a).normalize());
	parent.add(m);
	return m;
}

// ---------------------------------------------------------------------------------------------
// Hands. Both are modelled as RIGHT hands; a left hand is the same group mirrored (scale.x = -1).

interface PhoneDims {
	W: number; // half body width
	H: number; // half body height
	zf: number; // front glass z
	zb: number; // back z
	sw: number; // screen width
	sh: number; // screen height
}

/** Right hand holding the phone from the lower right; thumb over the screen, fingertips
 *  wrapped around the left edge. */
class HolderHand {
	readonly group = new THREE.Group();
	readonly thumb: Chain;

	constructor(d: PhoneDims, skin: THREE.Material) {
		const { W, H, zf, zb } = d;
		const g = this.group;
		const wrist = v3(W * 0.95, -H * 0.86, zb - 2.0);
		limb(g, skin, wrist, v3(W + 6, -H - 15, zb - 4.5), 2.45, 2.9);
		// Palm behind the lower half, knuckles toward the left edge.
		const palm = new THREE.Mesh(new RoundedBoxGeometry(8.6, 8.2, 2.6, 6, 1.25), skin);
		palm.position.set(W * 0.18, -H * 0.52, zb - 1.55);
		palm.rotation.z = 0.42;
		g.add(palm);
		ball(g, skin, wrist, v3(2.5, 2.5, 2.2));
		// Thenar pad wrapping the right edge, where the thumb grows from.
		ball(g, skin, v3(W + 0.45, -H * 0.46, zb - 0.5), v3(1.3, 2.3, 1.45));

		// [y of the fingertip, radius, how far the tip reaches over the glass]
		const fingers: [number, number, number][] = [
			[-H * 0.02, 0.86, 0.3],
			[-H * 0.24, 0.9, 0.42],
			[-H * 0.45, 0.86, 0.34],
			[-H * 0.64, 0.74, 0.16],
		];
		fingers.forEach(([y, r, over], i) => {
			const knuckleX = -W * 0.05 + i * 0.55;
			new Chain(
				[
					v3(knuckleX, y - 1.4, zb - 1.5),
					v3(-W + 0.5, y - 0.45, zb - 1.15),
					v3(-W - 0.78, y - 0.1, zb + 0.05),
					v3(-W + over, y + 0.22, zf + 0.22),
				],
				[r * 1.05, r * 0.96, r * 0.88, r * 0.78],
				skin,
				g,
			);
		});

		this.thumb = new Chain(
			[
				v3(W + 0.45, -H * 0.36, zb + 0.2),
				v3(W - 0.15, -H * 0.18, zf + 1.85),
				v3(W - 2.0, -H * 0.03, zf + 1.9),
				v3(W - 3.6, H * 0.06, zf + 1.1),
			],
			[1.3, 1.02, 0.93, 0.83],
			skin,
			g,
		);
	}

	/** Longest reach of the thumb from its base, used to slide the hand up for far taps. */
	get reach(): number {
		return 4.6 + 3.25 + 2.85;
	}
}

/** Right hand pointing with the index finger, palm toward the screen. Its origin is the resting
 *  index fingertip, so moving the group moves the fingertip. */
class PointerHand {
	readonly group = new THREE.Group();
	readonly index: Chain;
	readonly thumb: Chain;
	readonly thumbTucked = v3(-1.7, -3.4, 2.1);

	constructor(skin: THREE.Material) {
		const g = this.group;
		this.index = new Chain(
			[v3(1.6, -7.4, 3.6), v3(0.95, -3.6, 2.6), v3(0.45, -1.35, 1.25), v3(0, 0, 0)],
			[1.02, 0.96, 0.88, 0.8],
			skin,
			g,
		);
		// Fist: palm and curled fingers behind the index knuckle.
		const palm = new THREE.Mesh(new RoundedBoxGeometry(7.8, 8.4, 3.0, 6, 1.3), skin);
		palm.position.set(4.6, -11.4, 4.4);
		palm.rotation.set(0.42, 0.18, -0.3);
		g.add(palm);
		[0, 1, 2].forEach((i) => {
			const x = 3.4 + i * 1.95;
			const y = -8.2 - i * 0.7;
			const r = 0.98 - i * 0.07;
			new Chain(
				[
					v3(x, y, 3.9),
					v3(x - 0.5, y + 2.6, 2.4),
					v3(x - 0.6, y + 1.9, 0.6),
					v3(x - 0.4, y - 0.3, 0.3),
				],
				[r * 1.05, r, r * 0.93, r * 0.86],
				skin,
				g,
			);
		});
		limb(g, skin, v3(5.5, -15.2, 5.2), v3(9.5, -32, 9), 2.6, 3.1);
		ball(g, skin, v3(5.5, -15.2, 5.2), v3(2.7, 2.7, 2.5));
		this.thumb = new Chain(
			[v3(1.8, -11.0, 4.2), v3(-0.3, -7.4, 3.9), v3(-1.5, -5.0, 3.0), this.thumbTucked.clone()],
			[1.45, 1.15, 1.02, 0.9],
			skin,
			g,
		);
	}
}

// ---------------------------------------------------------------------------------------------

export class StudioScene {
	readonly renderer: THREE.WebGLRenderer;
	private readonly scene = new THREE.Scene();
	private readonly camera = new THREE.PerspectiveCamera(22, 9 / 16, 1, 400);
	private readonly rig = new THREE.Group();
	private readonly screenCanvas = document.createElement("canvas");
	private readonly screenCtx: CanvasRenderingContext2D;
	private readonly screenTex: THREE.CanvasTexture;
	private readonly bgCanvas = document.createElement("canvas");
	private readonly bgTex: THREE.CanvasTexture;
	private readonly skin = new THREE.MeshPhysicalMaterial({
		roughness: 0.7,
		sheen: 0.6,
		sheenRoughness: 0.6,
	});
	private readonly frameMat = new THREE.MeshPhysicalMaterial({
		metalness: 0.85,
		roughness: 0.32,
		clearcoat: 0.4,
	});
	private phone = new THREE.Group();
	private holder: HolderHand | null = null;
	private pointer: PointerHand | null = null;
	private holderSlot = new THREE.Group();
	private pointerSlot = new THREE.Group();
	private dims!: PhoneDims;
	private aspect = 0;
	private settings: StudioSettings = DEFAULT_SETTINGS;
	private gestures: Gesture[] = [];
	private keys = {
		holder: buildKeys([], "holder", "right"),
		pointer: buildKeys([], "pointer", "right"),
	};

	constructor(canvas: HTMLCanvasElement) {
		this.renderer = new THREE.WebGLRenderer({
			canvas,
			antialias: true,
			preserveDrawingBuffer: true,
		});
		this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
		this.renderer.toneMappingExposure = 1.05;
		this.renderer.outputColorSpace = THREE.SRGBColorSpace;
		const pmrem = new THREE.PMREMGenerator(this.renderer);
		this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
		this.scene.environmentIntensity = 0.9;

		const key = new THREE.DirectionalLight(0xffffff, 2.2);
		key.position.set(-12, 18, 30);
		const rim = new THREE.DirectionalLight(0xffffff, 0.9);
		rim.position.set(20, -6, 12);
		this.scene.add(key, rim, new THREE.AmbientLight(0xffffff, 0.25), this.rig);
		this.rig.add(this.phone, this.holderSlot, this.pointerSlot);

		this.screenCtx = this.screenCanvas.getContext("2d") as CanvasRenderingContext2D;
		this.screenTex = new THREE.CanvasTexture(this.screenCanvas);
		this.screenTex.colorSpace = THREE.SRGBColorSpace;
		this.screenTex.anisotropy = 8;
		this.bgCanvas.width = 64;
		this.bgCanvas.height = 128;
		this.bgTex = new THREE.CanvasTexture(this.bgCanvas);
		this.bgTex.colorSpace = THREE.SRGBColorSpace;
		this.scene.background = this.bgTex;
	}

	/** Rebuilds what changed. Cheap enough to call on every settings edit. */
	configure(settings: StudioSettings, gestures: Gesture[], videoW: number, videoH: number) {
		const prev = this.settings;
		this.settings = settings;
		this.gestures = gestures;
		this.keys = {
			holder: buildKeys(gestures, "holder", settings.mode),
			pointer: buildKeys(gestures, "pointer", settings.mode),
		};
		const aspect = Math.min(0.75, Math.max(0.4, videoW / videoH || 0.4613));
		if (aspect !== this.aspect || prev.device !== settings.device || !this.holder) {
			this.aspect = aspect;
			this.buildPhone();
		}
		const longest = Math.max(videoW, videoH) || 1920;
		const scale = Math.min(1, 2200 / longest);
		const cw = Math.round((videoW || 886) * scale);
		const ch = Math.round((videoH || 1920) * scale);
		if (this.screenCanvas.width !== cw || this.screenCanvas.height !== ch) {
			this.screenCanvas.width = cw;
			this.screenCanvas.height = ch;
		}
		this.skin.color.set(settings.skin);
		this.skin.sheenColor.set(settings.skin).lerp(new THREE.Color("#ffffff"), 0.35);
		this.frameMat.color.set(settings.frameColor);

		const mirrorHolder = settings.mode === "left" || settings.mode === "both";
		this.holderSlot.scale.x = mirrorHolder ? -1 : 1;
		this.pointerSlot.scale.x = settings.mode === "right" ? -1 : 1;
		this.holderSlot.visible = settings.showHands;
		this.pointerSlot.visible = settings.showHands;
		this.rig.rotation.set(-0.05, settings.tilt * 0.35 * (mirrorHolder ? 1 : -1), 0);

		const g = this.bgCtx();
		const grad = g.createRadialGradient(32, 40, 4, 32, 64, 110);
		grad.addColorStop(0, settings.background[0]);
		grad.addColorStop(1, settings.background[1]);
		g.fillStyle = grad;
		g.fillRect(0, 0, 64, 128);
		this.bgTex.needsUpdate = true;

		this.renderer.setPixelRatio(1);
		this.renderer.setSize(settings.width, settings.height, false);
		this.camera.aspect = settings.width / settings.height;
		const { W, H } = this.dims;
		const halfV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
		const needH = (H * 1.32) / halfV;
		const needW = (W * 1.5) / (halfV * this.camera.aspect);
		this.camera.position.set(0, -H * 0.06, Math.max(needH, needW) / settings.zoom);
		this.camera.lookAt(0, -H * 0.06, 0);
		this.camera.updateProjectionMatrix();
	}

	private bgCtx() {
		return this.bgCanvas.getContext("2d") as CanvasRenderingContext2D;
	}

	private buildPhone() {
		this.rig.remove(this.phone);
		this.phone = new THREE.Group();
		this.rig.add(this.phone);
		const sw = SCREEN_W;
		const sh = sw / this.aspect;
		const bw = sw + BEZEL * 2;
		const bh = sh + BEZEL * 2;
		const zf = DEPTH / 2;
		this.dims = { W: bw / 2, H: bh / 2, zf, zb: -zf, sw, sh };
		const device = this.settings.device;
		const bodyR = device === "minimal" ? 0.9 : 1.2;
		const bev = 0.16;

		const body = new THREE.ExtrudeGeometry(
			roundedRectShape(bw - bev * 2, bh - bev * 2, bodyR - bev),
			{
				depth: DEPTH - bev * 2,
				bevelEnabled: true,
				bevelThickness: bev,
				bevelSize: bev,
				bevelSegments: 6,
				curveSegments: 32,
			},
		);
		body.translate(0, 0, -(DEPTH - bev * 2) / 2);
		this.phone.add(new THREE.Mesh(body, this.frameMat));

		const glass = new THREE.Mesh(
			roundedRectGeometry(bw - 0.08, bh - 0.08, bodyR - 0.04),
			new THREE.MeshPhysicalMaterial({ color: 0x050506, roughness: 0.15, clearcoat: 1 }),
		);
		glass.position.z = zf + 0.002;
		this.phone.add(glass);

		const screen = new THREE.Mesh(
			roundedRectGeometry(sw, sh, Math.max(0.2, bodyR - BEZEL)),
			new THREE.MeshBasicMaterial({ map: this.screenTex, toneMapped: false }),
		);
		screen.position.z = zf + 0.004;
		this.phone.add(screen);

		const black = new THREE.MeshBasicMaterial({ color: 0x000000 });
		if (device === "iphone") {
			const iw = sw * 0.32;
			const ih = sw * 0.094;
			const island = new THREE.Mesh(roundedRectGeometry(iw, ih, ih / 2 - 0.001), black);
			island.position.set(0, sh / 2 - sw * 0.03 - ih / 2, zf + 0.006);
			this.phone.add(island);
		} else if (device === "android") {
			const hole = new THREE.Mesh(new THREE.CircleGeometry(sw * 0.032, 32), black);
			hole.position.set(0, sh / 2 - sw * 0.06, zf + 0.006);
			this.phone.add(hole);
		}
		if (device !== "minimal") {
			const btn = (x: number, y: number, h: number) => {
				const m = new THREE.Mesh(new RoundedBoxGeometry(0.22, h, 0.36, 3, 0.09), this.frameMat);
				m.position.set(x, y, 0);
				this.phone.add(m);
			};
			btn(-bw / 2 - 0.05, bh * 0.28, 0.75);
			btn(-bw / 2 - 0.05, bh * 0.17, 1.3);
			btn(-bw / 2 - 0.05, bh * 0.07, 1.3);
			btn(bw / 2 + 0.05, bh * 0.2, 2.0);
		}

		// Hands depend on the phone size: rebuild them too.
		for (const slot of [this.holderSlot, this.pointerSlot]) slot.clear();
		this.holder = new HolderHand(this.dims, this.skin);
		this.pointer = new PointerHand(this.skin);
		this.holderSlot.add(this.holder.group);
		this.pointerSlot.add(this.pointer.group);
	}

	/** Screen point (0..1) to phone-space position on the glass, `lift` above it. */
	private onGlass(x: number, y: number, lift: number, r: number): THREE.Vector3 {
		const { sw, sh, zf } = this.dims;
		return v3((x - 0.5) * sw, (0.5 - y) * sh, zf + r * 0.92 + lift * HOVER);
	}

	private toSlot(slot: THREE.Group, p: THREE.Vector3): THREE.Vector3 {
		return p.clone().sub(slot.position).multiply(slot.scale);
	}

	/** Keeps chain joints (in a space offset from the phone by `offset`) in front of the glass. */
	private glassFloor(offset: THREE.Vector3) {
		const { sw, sh, zf } = this.dims;
		return (p: THREE.Vector3, r: number) => {
			const x = p.x + offset.x;
			const y = p.y + offset.y;
			if (Math.abs(x) < sw / 2 + r && Math.abs(y) < sh / 2 + r) {
				p.z = Math.max(p.z, zf + r * 0.95 - offset.z);
			}
		};
	}

	private poseHands(t: number): { tips: { p: THREE.Vector3; prev: THREE.Vector3; r: number }[] } {
		const tips: { p: THREE.Vector3; prev: THREE.Vector3; r: number }[] = [];
		if (!this.holder || !this.pointer || !this.settings.showHands) return { tips };
		const mode = this.settings.mode;
		const { W, H } = this.dims;
		const shift = new THREE.Vector3();
		let thumbTarget: THREE.Vector3;
		if (mode === "both") {
			// The other hand taps; this thumb lies along the side edge, pointing up.
			thumbTarget = v3(W + 0.55, -H * 0.36 + 5.5, -0.1);
		} else {
			const s = sampleKeys(this.keys.holder, t);
			const local = this.toSlot(
				this.holderSlot,
				this.onGlass(s.x, s.y, s.lift, this.holder.thumb.radii[3]),
			);
			// Slide the whole hand toward far targets so the thumb can reach them. The thumb loses
			// reach arching over the glass, so sliding starts well before full extension. Mostly
			// vertical: sideways the wrapped fingers would leave the edge.
			const base = this.holder.thumb.points[0];
			const flat = v3(local.x - base.x, local.y - base.y, 0);
			const over = flat.length() - this.holder.reach * 0.55;
			if (over > 0) shift.copy(flat.normalize().multiplyScalar(over));
			shift.set(Math.max(shift.x, -0.2), THREE.MathUtils.clamp(shift.y, -1.2, H * 1.1), 0);
			thumbTarget = local.sub(shift);
		}
		this.holder.group.position.copy(shift);
		this.holder.thumb.solve(thumbTarget, this.glassFloor(shift));
		if (mode !== "both")
			tips.push(this.tipInfo(this.holderSlot, this.holder.group, this.holder.thumb));

		// Pointer hand: group origin follows the index fingertip.
		const ps = sampleKeys(this.keys.pointer, t);
		const pr = this.pointer.index.radii[3];
		const axis = v3(0.42 * this.pointerSlot.scale.x, 0.9, 0).normalize();
		const half = (ps.spread * this.dims.sw) / 2;
		const indexAt = this.onGlass(ps.x, ps.y, ps.lift, pr);
		const indexWorld = indexAt.clone().addScaledVector(axis, half);
		const slotPoint = this.toSlot(this.pointerSlot, indexWorld);
		this.pointer.group.position.copy(slotPoint);
		this.pointer.index.solve(v3(0, 0, 0));
		if (ps.spread > 0.001) {
			const thumbWorld = indexAt.clone().addScaledVector(axis, -half);
			const tl = this.toSlot(this.pointerSlot, thumbWorld).sub(slotPoint);
			this.pointer.thumb.solve(tl, this.glassFloor(slotPoint));
			tips.push(this.tipInfo(this.pointerSlot, this.pointer.group, this.pointer.thumb));
		} else {
			this.pointer.thumb.solve(this.pointer.thumbTucked);
		}
		tips.push(this.tipInfo(this.pointerSlot, this.pointer.group, this.pointer.index));
		return { tips };
	}

	private tipInfo(slot: THREE.Group, group: THREE.Group, chain: Chain) {
		const toPhone = (p: THREE.Vector3) => p.clone().add(group.position).multiply(slot.scale);
		const n = chain.points.length;
		return {
			p: toPhone(chain.points[n - 1]),
			prev: toPhone(chain.points[n - 2]),
			r: chain.radii[n - 1],
		};
	}

	/** Draws frame `t` with `frame` as the phone screen content. */
	render(t: number, frame: CanvasImageSource | null) {
		if (!this.dims) return;
		const { tips } = this.poseHands(t);
		this.paintScreen(t, frame, tips);
		const press = tips.length
			? Math.max(0, 1 - Math.min(...tips.map((x) => x.p.z - this.dims.zf)) / 1.2)
			: 0;
		this.phone.rotation.x = -press * 0.012;
		this.renderer.render(this.scene, this.camera);
	}

	private paintScreen(
		t: number,
		frame: CanvasImageSource | null,
		tips: { p: THREE.Vector3; prev: THREE.Vector3; r: number }[],
	) {
		const ctx = this.screenCtx;
		const W = this.screenCanvas.width;
		const H = this.screenCanvas.height;
		ctx.save();
		ctx.fillStyle = "#000";
		ctx.fillRect(0, 0, W, H);
		if (frame) {
			const fw = (frame as HTMLVideoElement).videoWidth || (frame as HTMLCanvasElement).width;
			const fh = (frame as HTMLVideoElement).videoHeight || (frame as HTMLCanvasElement).height;
			const s = Math.max(W / fw, H / fh);
			ctx.drawImage(frame, (W - fw * s) / 2, (H - fh * s) / 2, fw * s, fh * s);
		}
		const { sw, sh, zf } = this.dims;
		const px = W / sw;
		const toCanvas = (p: THREE.Vector3) => [(p.x / sw + 0.5) * W, (0.5 - p.y / sh) * H] as const;

		// Soft finger shadows: light comes from the upper left, so shadows fall down-right and
		// spread as the finger rises.
		for (const tip of tips) {
			const h = Math.max(0, tip.p.z - zf - tip.r);
			if (h > 6) continue;
			const off = h * 0.45 * px;
			const [x0, y0] = toCanvas(tip.prev);
			const [x1, y1] = toCanvas(tip.p);
			ctx.save();
			ctx.filter = `blur(${Math.round((0.25 + h * 0.35) * px)}px)`;
			ctx.globalAlpha = 0.42 * (1 - Math.min(1, h / 6));
			ctx.strokeStyle = "#000";
			ctx.lineCap = "round";
			ctx.lineWidth = tip.r * 1.7 * px;
			ctx.beginPath();
			ctx.moveTo(x0 + off, y0 + off * 0.8);
			ctx.lineTo(x1 + off, y1 + off * 0.8);
			ctx.stroke();
			ctx.restore();
		}

		const st = this.settings;
		if (st.touchStyle !== "none") {
			const unit = W / 393; // iOS points
			ctx.strokeStyle = st.touchColor;
			ctx.fillStyle = st.touchColor;
			for (const m of touchStarts(this.gestures)) {
				const age = t - m.t;
				if (age < 0 || age > 0.5) continue;
				const k = age / 0.5;
				ctx.globalAlpha = 0.7 * (1 - k);
				ctx.lineWidth = 2.5 * unit;
				ctx.beginPath();
				ctx.arc(m.x * W, m.y * H, (22 + 34 * k) * unit, 0, Math.PI * 2);
				ctx.stroke();
			}
			if (st.touchStyle === "circle") {
				const states = [
					...(st.mode === "both" ? [] : [sampleKeys(this.keys.holder, t)]),
					sampleKeys(this.keys.pointer, t),
				];
				for (const s of states) {
					if (s.lift > 0.04) continue;
					// Same pinch axis as poseHands (0.42, 0.9 normalised), in screen units.
					const half = s.spread / 2 / Math.hypot(0.42, 0.9);
					const ax = 0.42 * this.pointerSlot.scale.x * half;
					const ay = (0.9 * half * sw) / sh;
					const points =
						s.spread > 0.001
							? [
									[s.x + ax, s.y - ay],
									[s.x - ax, s.y + ay],
								]
							: [[s.x, s.y]];
					for (const [x, y] of points) {
						ctx.globalAlpha = 0.42;
						ctx.beginPath();
						ctx.arc(x * W, y * H, 21 * unit, 0, Math.PI * 2);
						ctx.fill();
						ctx.globalAlpha = 0.8;
						ctx.lineWidth = 1.5 * unit;
						ctx.stroke();
					}
				}
			}
		}
		ctx.restore();
		this.screenTex.needsUpdate = true;
	}

	/** Screen coordinates (0..1) under a click on the output canvas, or null off the screen. */
	pick(nx: number, ny: number): { x: number; y: number } | null {
		const ray = new THREE.Raycaster();
		ray.setFromCamera(new THREE.Vector2(nx * 2 - 1, 1 - ny * 2), this.camera);
		const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -this.dims.zf);
		plane.applyMatrix4(this.rig.matrixWorld);
		const hit = ray.ray.intersectPlane(plane, new THREE.Vector3());
		if (!hit) return null;
		const local = this.rig.worldToLocal(hit);
		const x = local.x / this.dims.sw + 0.5;
		const y = 0.5 - local.y / this.dims.sh;
		return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
	}

	dispose() {
		this.renderer.dispose();
	}
}
