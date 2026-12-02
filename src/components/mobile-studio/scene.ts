/**
 * Scene for the Mobile Studio: a 3D phone (three.js) whose screen plays the recording, with
 * illustrated hands (hand2d.ts) composited behind and in front of it. Units are centimetres, the
 * phone is centred on the origin with its screen facing +Z (the camera).
 *
 * Nothing here keeps per-frame state, so `render(t)` always draws the same picture for the same
 * `t`: preview and export match exactly.
 */
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { buildKeys, type Gesture, type HandMode, sampleKeys, touchStarts } from "./gestures";
import { drawLayer, type HandShapes, holderHand, mirror, type P2, pointerHand } from "./hand2d";
import { Hand3D, makeMatcap } from "./hand3d";
import { drawHolder, drawPointer, loadSprites, type Sprites, screenAffine } from "./sprites";

export type DeviceStyle = "iphone" | "android" | "minimal";
export type HandStyle = "clay3d" | "paper3d" | "sculpted" | "soft" | "glove" | "illustrated";
export type TouchStyle = "circle" | "ripple" | "none";

export interface StudioSettings {
	mode: HandMode;
	/** "sculpted" (cut-out puppet from the illustration sheet), "soft" (painterly) and
	 *  "illustrated" (outlined): a holding hand + optional tapping hand.
	 *  "glove": one floating cartoon glove. */
	handStyle: HandStyle;
	showHands: boolean;
	skin: string;
	device: DeviceStyle;
	frameColor: string;
	background: [string, string];
	touchStyle: TouchStyle;
	touchColor: string;
	/** Draw an iOS status bar (time, signal, Wi-Fi, battery) over the top of the recording. */
	statusBar: boolean;
	/** Blur (px at 1080 wide) applied to a background image or video. */
	backdropBlur: number;
	tilt: number; // -1..1, rotates the phone slightly toward one side
	zoom: number; // 0.6..1.6
	width: number;
	height: number;
}

export const DEFAULT_SETTINGS: StudioSettings = {
	mode: "right",
	handStyle: "clay3d",
	showHands: true,
	skin: "#f0a878",
	device: "iphone",
	frameColor: "#4b4255",
	background: ["#2a2d8f", "#0d0f3a"],
	touchStyle: "circle",
	touchColor: "#ffffff",
	statusBar: false,
	backdropBlur: 0,
	tilt: 0,
	zoom: 1,
	width: 1080,
	height: 1920,
};

const SCREEN_W = 6.8;
const BEZEL = 0.33;
const DEPTH = 0.82;
const HOVER = 1.5; // fingertip height above the glass at lift = 1
const deg = THREE.MathUtils.degToRad;
/** The 3D hands are drawn a little smaller than life: a life-size hand dwarfs the phone on screen. */
const HAND_SCALE = 0.84;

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

interface PhoneDims {
	W: number; // half body width
	H: number; // half body height
	zf: number; // front glass z
	zb: number; // back z
	sw: number; // screen width
	sh: number; // screen height
}

/** Pinch axis (thumb → index) of the right pointing hand, in phone space. */
const PINCH_AXIS = new THREE.Vector2(0.42, 0.9).normalize();

function mediaSize(m: CanvasImageSource | null): [number, number] {
	if (!m) return [0, 0];
	if (m instanceof HTMLVideoElement) return [m.videoWidth, m.videoHeight];
	if (m instanceof HTMLImageElement) return [m.naturalWidth, m.naturalHeight];
	const c = m as { width: number; height: number };
	return [c.width, c.height];
}

/** iOS-style status bar: 9:41, cellular, Wi-Fi, battery. Ink is black or white, whichever reads
 *  better on the top of the recording. */
function drawStatusBar(ctx: CanvasRenderingContext2D, W: number) {
	const u = W / 393; // iOS points
	const { data } = ctx.getImageData(0, 0, W, Math.round(50 * u));
	let lum = 0;
	for (let i = 0; i < data.length; i += 64)
		lum += data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
	const ink = lum / (data.length / 64) > 140 ? "#000" : "#fff";
	const y = 33 * u;
	ctx.save();
	ctx.fillStyle = ink;
	ctx.strokeStyle = ink;
	ctx.font = `600 ${17 * u}px -apple-system, "SF Pro Text", "Inter", system-ui, sans-serif`;
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.fillText("9:41", 67 * u, y);
	// Cellular bars.
	for (let i = 0; i < 4; i++) {
		const h = (4 + i * 2.4) * u;
		ctx.beginPath();
		ctx.roundRect(282 * u + i * 4.6 * u, y + 5.5 * u - h, 3 * u, h, 0.8 * u);
		ctx.fill();
	}
	// Wi-Fi: three arcs and a dot.
	ctx.lineCap = "round";
	ctx.lineWidth = 2.1 * u;
	for (let i = 0; i < 3; i++) {
		ctx.beginPath();
		ctx.arc(312 * u, y + 5 * u, (3.5 + i * 3.6) * u, Math.PI * 1.25, Math.PI * 1.75);
		ctx.stroke();
	}
	// Battery.
	ctx.lineWidth = 1 * u;
	ctx.globalAlpha = 0.4;
	ctx.beginPath();
	ctx.roundRect(328 * u, y - 6 * u, 25 * u, 12 * u, 3.5 * u);
	ctx.stroke();
	ctx.beginPath();
	ctx.roundRect(354.5 * u, y - 2 * u, 1.6 * u, 4 * u, 0.8 * u);
	ctx.fill();
	ctx.globalAlpha = 1;
	ctx.beginPath();
	ctx.roundRect(330 * u, y - 4 * u, 21 * u, 8 * u, 2 * u);
	ctx.fill();
	ctx.restore();
}

interface Tip {
	p: THREE.Vector3;
	prev: THREE.Vector3;
	r: number;
}

// ---------------------------------------------------------------------------------------------

export class StudioScene {
	readonly renderer: THREE.WebGLRenderer;
	private readonly out: CanvasRenderingContext2D;
	private readonly glCanvas = document.createElement("canvas");
	private readonly scratch = document.createElement("canvas");
	private readonly scene = new THREE.Scene();
	private readonly camera = new THREE.PerspectiveCamera(22, 9 / 16, 1, 400);
	private readonly rig = new THREE.Group();
	private readonly screenCanvas = document.createElement("canvas");
	private readonly screenCtx: CanvasRenderingContext2D;
	private readonly spriteBack = document.createElement("canvas");
	private readonly spriteFront = document.createElement("canvas");
	private sprites: Sprites | null = null;
	// Rigged 3D hands (clay / paper styles), in mirrored-or-not slots under the phone rig.
	private readonly holderSlot = new THREE.Group();
	private readonly pointerSlot = new THREE.Group();
	private holder3d: Hand3D | null = null;
	private pointer3d: Hand3D | null = null;
	private handLook = "";
	/** Resolves once the cut-out hand images have loaded (frames drawn before show no hands). */
	readonly ready: Promise<void>;
	private readonly screenTex: THREE.CanvasTexture;
	private readonly frameMat = new THREE.MeshPhysicalMaterial({
		metalness: 0.85,
		roughness: 0.32,
		clearcoat: 0.4,
	});
	private phone = new THREE.Group();
	private dims!: PhoneDims;
	private aspect = 0;
	private settings: StudioSettings = DEFAULT_SETTINGS;
	private gestures: Gesture[] = [];
	/** Hand mode actually used for timing (the glove always taps with the "pointer"). */
	private mode: HandMode = "right";
	/** -1 when the tapping hand is a left hand. */
	private pointerFlip = 1;
	private keys = {
		holder: buildKeys([], "holder", "right"),
		pointer: buildKeys([], "pointer", "right"),
	};

	/** `canvas` receives the composed frame (2D); the phone is rendered off screen with WebGL. */
	constructor(canvas: HTMLCanvasElement) {
		this.out = canvas.getContext("2d") as CanvasRenderingContext2D;
		this.renderer = new THREE.WebGLRenderer({
			canvas: this.glCanvas,
			antialias: true,
			alpha: true,
			preserveDrawingBuffer: true,
		});
		this.renderer.setClearColor(0x000000, 0);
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
		this.ready = loadSprites().then(
			(sp) => {
				this.sprites = sp;
			},
			(err) => console.error("[mobile-studio] hand sprites failed to load", err),
		);
	}

	/** Rebuilds what changed. Cheap enough to call on every settings edit. */
	configure(settings: StudioSettings, gestures: Gesture[], videoW: number, videoH: number) {
		const prev = this.settings;
		this.settings = settings;
		this.gestures = gestures;
		// The glove does everything itself, like the tapping hand in two-hand mode.
		this.mode = settings.handStyle === "glove" ? "both" : settings.mode;
		this.pointerFlip = (
			settings.handStyle === "glove"
				? settings.mode === "left"
				: settings.mode === "right"
		)
			? -1
			: 1;
		this.keys = {
			holder: buildKeys(gestures, "holder", this.mode),
			pointer: buildKeys(gestures, "pointer", this.mode),
		};
		const aspect = Math.min(0.75, Math.max(0.4, videoW / videoH || 0.4613));
		if (aspect !== this.aspect || prev.device !== settings.device || !this.dims) {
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
			// The GPU copy keeps its old size unless the texture is re-created.
			this.screenTex.dispose();
		}
		this.frameMat.color.set(settings.frameColor);
		this.configureHands3d(settings);
		const mirrorHolder = this.mode === "left" || this.mode === "both";
		this.rig.rotation.set(-0.05, settings.tilt * 0.35 * (mirrorHolder ? 1 : -1), 0);

		this.renderer.setPixelRatio(1);
		this.renderer.setSize(settings.width, settings.height, false);
		this.out.canvas.width = settings.width;
		this.out.canvas.height = settings.height;
		this.camera.aspect = settings.width / settings.height;
		const { W, H } = this.dims;
		const halfV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
		const needH = (H * 1.32) / halfV;
		const needW = (W * 1.5) / (halfV * this.camera.aspect);
		this.camera.position.set(0, -H * 0.06, Math.max(needH, needW) / settings.zoom);
		this.camera.lookAt(0, -H * 0.06, 0);
		this.camera.updateProjectionMatrix();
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
			// Front camera lens at the right end of the island.
			const lens = new THREE.Mesh(
				new THREE.CircleGeometry(ih * 0.22, 24),
				new THREE.MeshBasicMaterial({ color: 0x141a3a }),
			);
			lens.position.set(iw / 2 - ih / 2, island.position.y, zf + 0.007);
			const glint = new THREE.Mesh(
				new THREE.CircleGeometry(ih * 0.07, 16),
				new THREE.MeshBasicMaterial({ color: 0x3a4a9a }),
			);
			glint.position.set(lens.position.x - ih * 0.05, lens.position.y + ih * 0.05, zf + 0.008);
			this.phone.add(lens, glint);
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
	}

	/** Screen point (0..1) to phone-space position on the glass. */
	private onGlass(x: number, y: number): P2 {
		const { sw, sh } = this.dims;
		return { x: (x - 0.5) * sw, y: (0.5 - y) * sh };
	}

	/** Shapes of both hands at time `t`, already mirrored to their side. */
	private is3d() {
		const hs = this.settings.handStyle;
		return hs === "clay3d" || hs === "paper3d";
	}

	private configureHands3d(settings: StudioSettings) {
		const on = this.is3d() && settings.showHands;
		this.holderSlot.visible = on;
		this.pointerSlot.visible = on;
		if (!this.is3d()) return;
		const paper = settings.handStyle === "paper3d";
		const look = `${paper}|${settings.skin}`;
		if (look !== this.handLook) {
			const mat = new THREE.MeshMatcapMaterial({
				matcap: makeMatcap(settings.skin, paper),
				flatShading: paper,
			});
			if (!this.holder3d || this.holder3d.lowPoly !== paper) {
				this.holderSlot.clear();
				this.pointerSlot.clear();
				this.holder3d = new Hand3D(mat, paper);
				this.pointer3d = new Hand3D(mat, paper);
				this.holderSlot.add(this.holder3d.root);
				this.pointerSlot.add(this.pointer3d.root);
			} else {
				this.holder3d.setMaterial(mat);
				this.pointer3d?.setMaterial(mat);
			}
			this.handLook = look;
		}
		this.holderSlot.scale.x = this.mode === "left" || this.mode === "both" ? -1 : 1;
		this.pointerSlot.scale.x = this.pointerFlip;
	}

	/** Poses the 3D hands for time `t`; returns fingertips for screen shadows (phone space). */
	private pose3d(t: number): Tip[] {
		const holder = this.holder3d;
		const pointer = this.pointer3d;
		if (!holder || !pointer || !this.settings.showHands) return [];
		const { W, H, zb, zf } = this.dims;
		const mode = this.mode;
		const tips: Tip[] = [];
		const toRig = (slot: THREE.Group, p: THREE.Vector3) => p.clone().multiply(slot.scale);
		const glass = (x: number, y: number, lift: number, flip: number) => {
			const g = this.onGlass(flip < 0 ? 1 - x : x, y);
			return new THREE.Vector3(g.x, g.y, zf + 0.85 + Math.max(0, lift) * HOVER);
		};
		const tipOf = (slot: THREE.Group, hand: Hand3D, f: "thumb" | "index") => {
			const p = toRig(slot, hand.tip(f));
			const q = toRig(slot, hand.jointPos(f, 2));
			const z = Math.max(p.z, zf + 0.8);
			return { p: new THREE.Vector3(p.x, p.y, z), prev: new THREE.Vector3(q.x, q.y, z), r: 0.8 };
		};

		// Holding hand (canonical right): palm against the back, wrist below the lower right corner,
		// fingers curled round the left edge, thumb on the right edge or over the screen.
		const holderFlip = this.holderSlot.scale.x;
		const hs = mode === "both" ? null : sampleKeys(this.keys.holder, t);
		// At rest the thumb lies a little further out than the 2D styles' rest point, clear of the glass.
		const restOut = hs ? THREE.MathUtils.clamp((hs.x - 1) / 0.09, 0, 1) * 0.14 : 0.14;
		const target = hs ? glass(hs.x + restOut, hs.y, hs.lift, holderFlip) : glass(1.23, 0.4, 0, 1);
		const wrist = new THREE.Vector3(W * 0.95, -H * 0.82, zb - 1.5);
		const place = () => {
			holder.reset();
			holder.root.position.copy(wrist);
			holder.root.scale.setScalar(HAND_SCALE);
			holder.root.quaternion.setFromEuler(new THREE.Euler(0, Math.PI, deg(66), "ZYX"));
			holder.root.updateMatrixWorld(true);
		};
		place();
		// Slide the hand up the phone for high targets, so the thumb bends rather than stretches.
		const thumbBase = holder.jointPos("thumb", 0);
		const reach = 7.2;
		const rise = THREE.MathUtils.clamp(target.y - (thumbBase.y + reach * 0.75), 0, H * 1.05);
		if (rise > 0) {
			wrist.y += rise;
			place();
		}
		for (const [f, k] of [
			["index", 0.1],
			["middle", -1.6],
			["ring", -3.2],
			["pinky", -4.6],
		] as const) {
			const base = holder.jointPos(f, 0);
			// Fingertips grip the side of the phone: never on the glass.
			const out = f === "index" ? 1.0 : 0.55 + k * 0;
			holder.reach(f, new THREE.Vector3(-W - out, base.y + 0.9, zf - 0.25), 12);
		}
		// Start from a relaxed bend so the solver keeps a natural knuckle instead of a straight rod.
		holder.curl("thumb", [0, 22, 30]);
		holder.reach("thumb", target, 20);
		if (hs) tips.push(tipOf(this.holderSlot, holder, "thumb"));

		// Pointing hand (canonical right): palm toward the screen, index extended, from lower right.
		const ps = sampleKeys(this.keys.pointer, t);
		this.pointerSlot.visible = ps.y < 1.3;
		if (ps.y < 1.3) {
			const flip = this.pointerSlot.scale.x;
			pointer.reset();
			pointer.root.position.set(0, 0, 0);
			pointer.root.scale.setScalar(HAND_SCALE);
			pointer.root.quaternion.setFromEuler(new THREE.Euler(deg(-38), 0, deg(28), "XYZ"));
			pointer.curl("middle", 92);
			pointer.curl("ring", 96);
			pointer.curl("pinky", 98);
			pointer.curl("index", [8, 10, 6]);
			pointer.curl("thumb", [15, 35, 35]);
			const half = (ps.spread * this.dims.sw) / 2;
			const axis = new THREE.Vector3(PINCH_AXIS.x, PINCH_AXIS.y, 0);
			const center = glass(ps.x, ps.y, ps.lift, flip);
			const indexAt = center.clone().addScaledVector(axis, half);
			pointer.root.position.add(indexAt.clone().sub(pointer.tip("index")));
			pointer.root.updateMatrixWorld(true);
			if (ps.spread > 0.001) {
				pointer.reach("thumb", center.clone().addScaledVector(axis, -half), 20);
				tips.push(tipOf(this.pointerSlot, pointer, "thumb"));
			}
			tips.push(tipOf(this.pointerSlot, pointer, "index"));
		}
		return tips;
	}

	private hands(t: number): HandShapes[] {
		if (!this.settings.showHands || this.is3d()) return [];
		const mode = this.mode;
		const glove = this.settings.handStyle === "glove";
		// Hands are designed as right hands; flip x into and out of that canonical space.
		const holderFlip = mode === "left" || mode === "both" ? -1 : 1;
		const pointerFlip = this.pointerFlip;
		const canon = (p: P2, flip: number): P2 => ({ x: p.x * flip, y: p.y });

		const out: HandShapes[] = [];
		if (!glove) {
			const hs = mode === "both" ? null : sampleKeys(this.keys.holder, t);
			const holder = holderHand(
				this.dims,
				hs ? { p: canon(this.onGlass(hs.x, hs.y), holderFlip), lift: hs.lift } : null,
			);
			out.push(holderFlip < 0 ? mirror(holder) : holder);
		}

		const ps = sampleKeys(this.keys.pointer, t);
		const half = (ps.spread * this.dims.sw) / 2;
		const center = canon(this.onGlass(ps.x, ps.y), pointerFlip);
		const ax = { x: PINCH_AXIS.x * half, y: PINCH_AXIS.y * half };
		const pointer = pointerHand(
			{ p: { x: center.x + ax.x, y: center.y + ax.y }, lift: ps.lift },
			ps.spread > 0.001 ? { x: center.x - ax.x, y: center.y - ax.y } : null,
			glove,
		);
		// Parked off screen in single-hand modes until a pinch needs it.
		if (ps.y < 1.3) out.push(pointerFlip < 0 ? mirror(pointer) : pointer);
		return out;
	}

	/** Draws the cut-out hands into the back/front sprite layers; returns fingertips for shadows. */
	private drawSprites(t: number): Tip[] {
		const sp = this.sprites;
		if (!sp) return [];
		const W = this.out.canvas.width;
		const H = this.out.canvas.height;
		const back = this.spriteBack.getContext("2d") as CanvasRenderingContext2D;
		const front = this.spriteFront.getContext("2d") as CanvasRenderingContext2D;
		for (const c of [this.spriteBack, this.spriteFront]) {
			if (c.width !== W || c.height !== H) {
				c.width = W;
				c.height = H;
			}
		}
		back.clearRect(0, 0, W, H);
		front.clearRect(0, 0, W, H);
		const { sw, sh, zf } = this.dims;
		const pr = this.project(zf);
		const corner = (x: number, y: number) => pr({ x: (x * sw) / 2, y: (y * sh) / 2 });
		// Right hands map the sheet as drawn; left hands mirror it across the phone.
		const affine = (flip: number) =>
			flip < 0
				? screenAffine(corner(1, 1), corner(-1, 1), corner(1, -1))
				: screenAffine(corner(-1, 1), corner(1, 1), corner(-1, -1));
		const mode = this.mode;
		const holderFlip = mode === "left" || mode === "both" ? -1 : 1;
		const pointerFlip = this.pointerFlip;
		const canonX = (x: number, flip: number) => (flip < 0 ? 1 - x : x);
		const toTip =
			(flip: number) =>
			(r: { tip: P2; joint: P2; lift: number }): Tip => {
				const z = zf + 0.8 + r.lift * HOVER;
				const a = this.onGlass(canonX(r.tip.x, flip), r.tip.y);
				const b = this.onGlass(canonX(r.joint.x, flip), r.joint.y);
				return { p: new THREE.Vector3(a.x, a.y, z), prev: new THREE.Vector3(b.x, b.y, z), r: 0.8 };
			};

		const hs = mode === "both" ? null : sampleKeys(this.keys.holder, t);
		const tips = drawHolder(
			back,
			front,
			sp,
			affine(holderFlip),
			hs ? { x: canonX(hs.x, holderFlip), y: hs.y, lift: hs.lift } : null,
		).map(toTip(holderFlip));

		const ps = sampleKeys(this.keys.pointer, t);
		if (ps.y < 1.3) {
			const half = (ps.spread * sw) / 2;
			const cx = canonX(ps.x, pointerFlip);
			const dx = (PINCH_AXIS.x * half) / sw;
			const dy = (PINCH_AXIS.y * half) / sh;
			const pinch = ps.spread > 0.001 ? { x: cx - dx, y: ps.y + dy } : null;
			tips.push(
				...drawPointer(
					front,
					sp,
					affine(pointerFlip),
					{ x: cx + dx, y: ps.y - dy, lift: ps.lift },
					pinch,
				).map(toTip(pointerFlip)),
			);
		}
		return tips;
	}

	private project(z: number): (p: P2) => P2 {
		const W = this.out.canvas.width;
		const H = this.out.canvas.height;
		const v = new THREE.Vector3();
		return (p) => {
			v.set(p.x, p.y, z).applyMatrix4(this.rig.matrixWorld).project(this.camera);
			return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
		};
	}

	/** Draws frame `t` with `frame` as the phone screen content. */
	/** `backdrop`, when set, is an image or video frame drawn behind the phone instead of the
	 *  gradient background. */
	render(t: number, frame: CanvasImageSource | null, backdrop: CanvasImageSource | null = null) {
		if (!this.dims) return;
		const { zf, zb } = this.dims;
		const sculpted = this.settings.handStyle === "sculpted" && this.settings.showHands;
		this.rig.updateMatrixWorld(true);
		const spriteTips = sculpted ? this.drawSprites(t) : this.is3d() ? this.pose3d(t) : [];
		const hands = sculpted ? [] : this.hands(t);
		const tips: Tip[] = spriteTips.concat(
			hands.flatMap((h) =>
				h.tips.map(({ tip, joint, lift }) => {
					const z = zf + 0.8 + Math.max(0, lift) * HOVER;
					return {
						p: new THREE.Vector3(tip.x, tip.y, z),
						prev: new THREE.Vector3(joint.x, joint.y, z),
						r: 0.8,
					};
				}),
			),
		);
		this.paintScreen(t, frame, tips);
		const nearest = Math.min(...tips.map((x) => x.p.z - zf - x.r));
		const press = tips.length ? THREE.MathUtils.clamp(1 - nearest / 1.2, 0, 1) : 0;
		this.phone.rotation.x = -press * 0.012;
		this.rig.updateMatrixWorld(true);
		this.renderer.render(this.scene, this.camera);

		const ctx = this.out;
		const W = ctx.canvas.width;
		const H = ctx.canvas.height;
		const [c0, c1] = this.settings.background;
		const bg = ctx.createRadialGradient(
			W / 2,
			H * 0.3,
			W * 0.05,
			W / 2,
			H / 2,
			Math.max(W, H) * 0.85,
		);
		bg.addColorStop(0, c0);
		bg.addColorStop(1, c1);
		ctx.fillStyle = bg;
		ctx.fillRect(0, 0, W, H);
		const [bw, bh] = mediaSize(backdrop);
		if (backdrop && bw && bh) {
			// Cover the frame; overscan a little when blurred so the edges stay solid.
			const blur = (this.settings.backdropBlur * W) / 1080;
			const s = Math.max(W / bw, H / bh) * (blur > 0 ? 1.08 : 1);
			ctx.save();
			if (blur > 0) ctx.filter = `blur(${blur}px)`;
			ctx.drawImage(backdrop, (W - bw * s) / 2, (H - bh * s) / 2, bw * s, bh * s);
			ctx.restore();
		}

		const front = this.project(zf + 1);
		const behind = this.project(zb - 1.5);
		const o = front({ x: 0, y: 0 });
		const e = front({ x: 1, y: 0 });
		const ppc = Math.hypot(e.x - o.x, e.y - o.y);
		const skin = this.settings.skin;
		const hs = this.settings.handStyle;
		const style = hs === "illustrated" ? "outlined" : hs === "glove" ? "glove" : "soft";
		for (const h of hands) {
			drawLayer(ctx, this.scratch, h.back, [], behind, ppc * 0.94, skin, false, [], style);
		}
		if (sculpted) ctx.drawImage(this.spriteBack, 0, 0);
		ctx.drawImage(this.glCanvas, 0, 0, W, H);
		if (sculpted) {
			ctx.save();
			ctx.shadowColor = "rgba(0,0,0,0.25)";
			ctx.shadowBlur = ppc * 1.1;
			ctx.shadowOffsetX = ppc * 0.3;
			ctx.shadowOffsetY = ppc * 0.45;
			ctx.drawImage(this.spriteFront, 0, 0);
			ctx.restore();
		}
		for (const h of hands) {
			drawLayer(ctx, this.scratch, h.front, h.nails, front, ppc, skin, true, h.cuffs, style);
		}
	}

	private paintScreen(t: number, frame: CanvasImageSource | null, tips: Tip[]) {
		const ctx = this.screenCtx;
		const W = this.screenCanvas.width;
		const H = this.screenCanvas.height;
		ctx.save();
		ctx.fillStyle = "#000";
		ctx.fillRect(0, 0, W, H);
		const [fw, fh] = mediaSize(frame);
		if (frame && fw && fh) {
			const s = Math.max(W / fw, H / fh);
			ctx.drawImage(frame, (W - fw * s) / 2, (H - fh * s) / 2, fw * s, fh * s);
		}
		if (this.settings.statusBar) drawStatusBar(ctx, W);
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
			// Soft trails behind moving fingers (scrolls, swipes, pinches).
			ctx.save();
			ctx.filter = `blur(${Math.round(6 * unit)}px)`;
			ctx.lineCap = "round";
			ctx.strokeStyle = st.touchColor;
			for (const trail of this.trails(t)) {
				for (let k = 1; k < trail.length; k++) {
					const f = 1 - k / trail.length;
					ctx.globalAlpha = 0.45 * f;
					ctx.lineWidth = 40 * unit * (0.35 + 0.65 * f);
					ctx.beginPath();
					ctx.moveTo(trail[k - 1][0] * W, trail[k - 1][1] * H);
					ctx.lineTo(trail[k][0] * W, trail[k][1] * H);
					ctx.stroke();
				}
			}
			ctx.restore();
			if (st.touchStyle === "circle") {
				for (const [x, y] of this.touching(t)) {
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
		ctx.restore();
		this.screenTex.needsUpdate = true;
	}

	/** Screen points (0..1) of the fingertips on the glass at `t`, per finger. */
	private touching(t: number): [number, number][] {
		const { sw, sh } = this.dims;
		const states = [
			...(this.mode === "both" ? [] : [sampleKeys(this.keys.holder, t)]),
			sampleKeys(this.keys.pointer, t),
		];
		const out: [number, number][] = [];
		for (const s of states) {
			if (s.lift > 0.04) continue;
			if (s.spread <= 0.001) {
				out.push([s.x, s.y]);
				continue;
			}
			// Same pinch axis as hands(), in screen units; mirrored for a left pointing hand.
			const half = s.spread / 2;
			const ax = PINCH_AXIS.x * half * this.pointerFlip;
			const ay = (PINCH_AXIS.y * half * sw) / sh;
			out.push([s.x + ax, s.y - ay], [s.x - ax, s.y + ay]);
		}
		return out;
	}

	/** Recent positions of each finger still on the glass, newest first. */
	private trails(t: number): [number, number][][] {
		const now = this.touching(t);
		const trails = now.map((p) => [p]);
		for (let k = 1; k <= 16; k++) {
			const then = this.touching(t - k * 0.02);
			if (then.length !== now.length) break;
			then.forEach((p, i) => trails[i].push(p));
		}
		return trails.filter((tr) => tr.length > 2);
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
