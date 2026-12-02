/**
 * Mobile Studio scene: a phone screen recording playing inside a 3D iPhone shell (three.js),
 * composed over a background in 2D. Units are centimetres; the phone is centred on the origin with
 * its screen facing +Z (the camera). `render()` keeps no per-frame state, so preview and export
 * draw identical frames.
 */
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { Motion, TapVisual } from "./timeline";

export type DeviceStyle = "iphone" | "flat";

export interface StudioSettings {
	device: DeviceStyle;
	frameColor: string;
	/** Draw an iOS status bar (time, signal, Wi-Fi, battery) over the top of the recording. */
	statusBar: boolean;
	/** Soft reflection across the glass. */
	glare: boolean;
	/** Drop shadow under the phone, 0..1. */
	shadow: number;
	/** Gradient background (inner, outer); shown when there is no background image or video. */
	background: [string, string];
	/** Blur (px at 1080 wide) applied to a background image or video. */
	backdropBlur: number;
	/** Size of a background image or video: 1 = exactly covers the frame. */
	backdropScale: number;
	/** Phone rotation in degrees. */
	rotX: number;
	rotY: number;
	rotZ: number;
	zoom: number;
	/** Phone offset in the frame, -1..1 of half the frame. */
	panX: number;
	panY: number;
	width: number;
	height: number;
}

export const DEFAULT_SETTINGS: StudioSettings = {
	device: "iphone",
	frameColor: "#4b4255",
	statusBar: false,
	glare: true,
	shadow: 0.5,
	background: ["#2a2d8f", "#0d0f3a"],
	backdropBlur: 0,
	backdropScale: 1,
	rotX: 0,
	rotY: 0,
	rotZ: 0,
	zoom: 1,
	panX: 0,
	panY: 0,
	width: 1080,
	height: 1920,
};

const SCREEN_W = 6.6; // iPhone 15/16 Pro display width, cm
const BEZEL = 0.3;
const DEPTH = 0.83;

// ---------------------------------------------------------------------------------------------
// Helpers

function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
	const s = new THREE.Shape();
	const x = -w / 2;
	const y = -h / 2;
	// Softer-than-circular corners, closer to Apple's continuous curvature.
	const k = r * 0.62;
	s.moveTo(x + r, y);
	s.lineTo(x + w - r, y);
	s.bezierCurveTo(x + w - r + k, y, x + w, y + r - k, x + w, y + r);
	s.lineTo(x + w, y + h - r);
	s.bezierCurveTo(x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h);
	s.lineTo(x + r, y + h);
	s.bezierCurveTo(x + r - k, y + h, x, y + h - r + k, x, y + h - r);
	s.lineTo(x, y + r);
	s.bezierCurveTo(x, y + r - k, x + r - k, y, x + r, y);
	return s;
}

/** Flat rounded rectangle with UVs spanning 0..1 over its bounds. */
function roundedRectGeometry(w: number, h: number, r: number): THREE.ShapeGeometry {
	const g = new THREE.ShapeGeometry(roundedRectShape(w, h, r), 32);
	const pos = g.attributes.position;
	const uv = g.attributes.uv;
	for (let i = 0; i < pos.count; i++) {
		uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
	}
	return g;
}

function mediaSize(m: CanvasImageSource | null): [number, number] {
	if (!m) return [0, 0];
	if (m instanceof HTMLVideoElement) return [m.videoWidth, m.videoHeight];
	if (m instanceof HTMLImageElement) return [m.naturalWidth, m.naturalHeight];
	const c = m as { width: number; height: number };
	return [c.width, c.height];
}

/** Draws `src` covering a W×H frame, scaled by `scale` about the centre. */
function drawCover(
	ctx: CanvasRenderingContext2D,
	src: CanvasImageSource,
	W: number,
	H: number,
	scale = 1,
) {
	const [sw, sh] = mediaSize(src);
	if (!sw || !sh) return;
	const s = Math.max(W / sw, H / sh) * scale;
	ctx.drawImage(src, (W - sw * s) / 2, (H - sh * s) / 2, sw * s, sh * s);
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
	for (let i = 0; i < 4; i++) {
		const h = (4 + i * 2.4) * u;
		ctx.beginPath();
		ctx.roundRect(282 * u + i * 4.6 * u, y + 5.5 * u - h, 3 * u, h, 0.8 * u);
		ctx.fill();
	}
	ctx.lineCap = "round";
	ctx.lineWidth = 2.1 * u;
	for (let i = 0; i < 3; i++) {
		ctx.beginPath();
		ctx.arc(312 * u, y + 5 * u, (3.5 + i * 3.6) * u, Math.PI * 1.25, Math.PI * 1.75);
		ctx.stroke();
	}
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

/** iOS "show touches": a soft grey circle while the finger is down, then an expanding ring. */
function drawTaps(ctx: CanvasRenderingContext2D, W: number, H: number, taps: TapVisual[]) {
	const u = W / 393;
	ctx.save();
	for (const t of taps) {
		const x = t.x * W;
		const y = t.y * H;
		if (t.press > 0) {
			ctx.globalAlpha = 0.55 * t.press;
			ctx.fillStyle = "#b8b8bd";
			ctx.beginPath();
			ctx.arc(x, y, 22 * u, 0, Math.PI * 2);
			ctx.fill();
			ctx.globalAlpha = 0.9 * t.press;
			ctx.strokeStyle = "#ffffff";
			ctx.lineWidth = 2 * u;
			ctx.stroke();
		}
		if (t.ripple !== null) {
			ctx.globalAlpha = 0.6 * (1 - t.ripple);
			ctx.strokeStyle = "#ffffff";
			ctx.lineWidth = 2.5 * u;
			ctx.beginPath();
			ctx.arc(x, y, (22 + 30 * t.ripple) * u, 0, Math.PI * 2);
			ctx.stroke();
		}
	}
	ctx.restore();
}

/** A faint diagonal sheen across the glass. */
function glareTexture(): THREE.CanvasTexture {
	const c = document.createElement("canvas");
	c.width = 256;
	c.height = 512;
	const g = c.getContext("2d") as CanvasRenderingContext2D;
	const grad = g.createLinearGradient(0, 0, 256, 512);
	grad.addColorStop(0, "rgba(255,255,255,0.16)");
	grad.addColorStop(0.32, "rgba(255,255,255,0.05)");
	grad.addColorStop(0.33, "rgba(255,255,255,0)");
	grad.addColorStop(1, "rgba(255,255,255,0)");
	g.fillStyle = grad;
	g.fillRect(0, 0, 256, 512);
	const tex = new THREE.CanvasTexture(c);
	tex.colorSpace = THREE.SRGBColorSpace;
	return tex;
}

// ---------------------------------------------------------------------------------------------

interface PhoneDims {
	W: number; // half body width
	H: number; // half body height
	sw: number; // screen width
	sh: number; // screen height
}

export class StudioScene {
	readonly renderer: THREE.WebGLRenderer;
	private readonly out: CanvasRenderingContext2D;
	private readonly glCanvas = document.createElement("canvas");
	private readonly scene = new THREE.Scene();
	private readonly camera = new THREE.PerspectiveCamera(22, 9 / 16, 1, 400);
	private readonly rig = new THREE.Group();
	private readonly screenCanvas = document.createElement("canvas");
	private readonly screenCtx: CanvasRenderingContext2D;
	private readonly screenTex: THREE.CanvasTexture;
	private readonly frameMat = new THREE.MeshPhysicalMaterial({
		metalness: 1,
		roughness: 0.3,
		clearcoat: 0.3,
		clearcoatRoughness: 0.4,
	});
	private readonly backMat = new THREE.MeshPhysicalMaterial({ roughness: 0.55, metalness: 0.2 });
	private readonly glareMat = new THREE.MeshBasicMaterial({
		map: glareTexture(),
		transparent: true,
		depthWrite: false,
	});
	private phone = new THREE.Group();
	private dims: PhoneDims | null = null;
	private aspect = 0;
	private settings: StudioSettings = DEFAULT_SETTINGS;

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

		const key = new THREE.DirectionalLight(0xffffff, 2.2);
		key.position.set(-12, 18, 30);
		const rim = new THREE.DirectionalLight(0xffffff, 1.1);
		rim.position.set(20, -6, -10);
		this.scene.add(key, rim, new THREE.AmbientLight(0xffffff, 0.25), this.rig);
		this.rig.add(this.phone);

		this.screenCtx = this.screenCanvas.getContext("2d", {
			willReadFrequently: true,
		}) as CanvasRenderingContext2D;
		this.screenTex = new THREE.CanvasTexture(this.screenCanvas);
		this.screenTex.colorSpace = THREE.SRGBColorSpace;
		this.screenTex.anisotropy = 8;
	}

	/** Rebuilds what changed. Cheap enough to call on every settings edit. */
	configure(settings: StudioSettings, videoW: number, videoH: number) {
		const prev = this.settings;
		this.settings = settings;
		const aspect = Math.min(0.75, Math.max(0.4, videoW / videoH || 0.4613));
		if (aspect !== this.aspect || prev.device !== settings.device || !this.dims) {
			this.aspect = aspect;
			this.dims = this.buildPhone();
		}
		const longest = Math.max(videoW, videoH) || 1920;
		const scale = Math.min(1, 2400 / longest);
		const cw = Math.round((videoW || 886) * scale);
		const ch = Math.round((videoH || 1920) * scale);
		if (this.screenCanvas.width !== cw || this.screenCanvas.height !== ch) {
			this.screenCanvas.width = cw;
			this.screenCanvas.height = ch;
			// The GPU copy keeps its old size unless the texture is re-created.
			this.screenTex.dispose();
		}
		this.frameMat.color.set(settings.frameColor);
		this.backMat.color.set(settings.frameColor);
		this.glareMat.visible = settings.glare;
		this.renderer.setPixelRatio(1);
		this.renderer.setSize(settings.width, settings.height, false);
		this.out.canvas.width = settings.width;
		this.out.canvas.height = settings.height;
		this.camera.aspect = settings.width / settings.height;
		this.applyMotion(settings);
	}

	/** Phone rotation and camera zoom/position: static settings, or a keyframed value per frame. */
	private applyMotion(m: Motion) {
		if (!this.dims) return;
		const d = THREE.MathUtils.degToRad;
		this.rig.rotation.set(d(m.rotX), d(m.rotY), d(m.rotZ), "YXZ");
		const { W, H } = this.dims;
		const halfV = Math.tan(d(this.camera.fov / 2));
		const dist = Math.max((H * 1.12) / halfV, (W * 1.25) / (halfV * this.camera.aspect)) / m.zoom;
		// Panning moves the camera, so the phone keeps its perspective while it slides in frame.
		const px = -m.panX * dist * halfV * this.camera.aspect;
		const py = -m.panY * dist * halfV;
		this.camera.position.set(px, py, dist);
		this.camera.lookAt(px, py, 0);
		this.camera.updateProjectionMatrix();
		this.rig.updateMatrixWorld(true);
	}

	/** The point on the phone screen (0..1 from the top left) under a click at (nx, ny) of the
	 *  output, or null when the click misses the screen. */
	pick(nx: number, ny: number): { x: number; y: number } | null {
		if (!this.dims) return null;
		const ray = new THREE.Raycaster();
		ray.setFromCamera(new THREE.Vector2(nx * 2 - 1, 1 - ny * 2), this.camera);
		const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -DEPTH / 2).applyMatrix4(
			this.rig.matrixWorld,
		);
		const hit = ray.ray.intersectPlane(plane, new THREE.Vector3());
		if (!hit) return null;
		const p = this.rig.worldToLocal(hit);
		const x = p.x / this.dims.sw + 0.5;
		const y = 0.5 - p.y / this.dims.sh;
		return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
	}

	private buildPhone(): PhoneDims {
		this.rig.remove(this.phone);
		this.phone = new THREE.Group();
		this.rig.add(this.phone);
		const sw = SCREEN_W;
		const sh = sw / this.aspect;
		const bw = sw + BEZEL * 2;
		const bh = sh + BEZEL * 2;
		const zf = DEPTH / 2;
		const iphone = this.settings.device === "iphone";
		const bodyR = 1.25;
		const bev = 0.1;

		// Titanium band: flat sides with a small rounded edge, like the Pro models.
		const body = new THREE.ExtrudeGeometry(
			roundedRectShape(bw - bev * 2, bh - bev * 2, bodyR - bev),
			{
				depth: DEPTH - bev * 2,
				bevelEnabled: true,
				bevelThickness: bev,
				bevelSize: bev,
				bevelSegments: 4,
				curveSegments: 48,
			},
		);
		body.translate(0, 0, -(DEPTH - bev * 2) / 2);
		this.phone.add(new THREE.Mesh(body, this.frameMat));

		// Front: black glass with the display set into it, and a sheen on top.
		const face = roundedRectGeometry(bw - 0.1, bh - 0.1, bodyR - 0.05);
		const glass = new THREE.Mesh(
			face,
			new THREE.MeshPhysicalMaterial({ color: 0x030304, roughness: 0.08, clearcoat: 1 }),
		);
		glass.position.z = zf + 0.002;
		const screen = new THREE.Mesh(
			roundedRectGeometry(sw, sh, Math.max(0.2, bodyR - BEZEL)),
			new THREE.MeshBasicMaterial({ map: this.screenTex, toneMapped: false }),
		);
		screen.position.z = zf + 0.004;
		const glare = new THREE.Mesh(face, this.glareMat);
		glare.position.z = zf + 0.012;
		// Back: frosted glass, seen when the phone is turned round.
		const back = new THREE.Mesh(face, this.backMat);
		back.rotation.y = Math.PI;
		back.position.z = -zf - 0.002;
		this.phone.add(glass, screen, glare, back);

		if (iphone) {
			const iw = sw * 0.32;
			const ih = sw * 0.094;
			const island = new THREE.Mesh(
				roundedRectGeometry(iw, ih, ih / 2 - 0.001),
				new THREE.MeshBasicMaterial({ color: 0x000000 }),
			);
			island.position.set(0, sh / 2 - sw * 0.03 - ih / 2, zf + 0.006);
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
			this.phone.add(island, lens, glint);

			// Camera module: top left as seen from behind, so +x from the front.
			const plate = new THREE.Mesh(
				new RoundedBoxGeometry(3.05, 3.05, 0.16, 4, 0.55),
				this.frameMat,
			);
			plate.position.set(bw / 2 - 1.85, bh / 2 - 1.85, -zf - 0.06);
			this.phone.add(plate);
			const lensGlass = new THREE.MeshPhysicalMaterial({
				color: 0x0a0c14,
				roughness: 0.05,
				clearcoat: 1,
			});
			for (const [x, y] of [
				[-0.65, 0.65],
				[-0.65, -0.65],
				[0.65, 0],
			]) {
				const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.6, 0.18, 40), this.frameMat);
				ring.rotation.x = Math.PI / 2;
				ring.position.set(plate.position.x - x, plate.position.y + y, -zf - 0.2);
				const eye = new THREE.Mesh(new THREE.CircleGeometry(0.44, 40), lensGlass);
				eye.rotation.y = Math.PI;
				eye.position.set(ring.position.x, ring.position.y, -zf - 0.295);
				this.phone.add(ring, eye);
			}
		}

		// Buttons: action, volume up/down on the left; side button and camera control on the right.
		const btn = (x: number, y: number, h: number) => {
			const m = new THREE.Mesh(new RoundedBoxGeometry(0.2, h, 0.34, 3, 0.09), this.frameMat);
			m.position.set(x, y, 0);
			this.phone.add(m);
		};
		const L = -bw / 2 - 0.04;
		const R = bw / 2 + 0.04;
		btn(L, bh * 0.29, 0.62);
		btn(L, bh * 0.19, 1.1);
		btn(L, bh * 0.1, 1.1);
		btn(R, bh * 0.2, 1.65);
		if (iphone) btn(R, -bh * 0.1, 0.9);
		return { W: bw / 2, H: bh / 2, sw, sh };
	}

	/** Draws one frame: `frame` is the recording; `backdrop`, when set, is an image or video frame
	 *  behind the phone instead of the gradient. */
	render(
		frame: CanvasImageSource | null,
		backdrop: CanvasImageSource | null = null,
		motion: Motion | null = null,
		taps: TapVisual[] = [],
	) {
		if (!this.dims) return;
		if (motion) this.applyMotion(motion);
		this.paintScreen(frame, taps);
		this.renderer.render(this.scene, this.camera);

		const ctx = this.out;
		const W = ctx.canvas.width;
		const H = ctx.canvas.height;
		const st = this.settings;
		const [c0, c1] = st.background;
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
		if (backdrop) {
			const blur = (st.backdropBlur * W) / 1080;
			ctx.save();
			if (blur > 0) ctx.filter = `blur(${blur}px)`;
			// Overscan a little when blurred so the edges stay solid.
			drawCover(ctx, backdrop, W, H, st.backdropScale * (blur > 0 ? 1.06 : 1));
			ctx.restore();
		}

		ctx.save();
		if (st.shadow > 0) {
			ctx.shadowColor = `rgba(0,0,0,${0.55 * st.shadow})`;
			ctx.shadowBlur = W * 0.06 * st.shadow;
			ctx.shadowOffsetY = W * 0.035 * st.shadow;
		}
		ctx.drawImage(this.glCanvas, 0, 0, W, H);
		ctx.restore();
	}

	private paintScreen(frame: CanvasImageSource | null, taps: TapVisual[]) {
		const ctx = this.screenCtx;
		const W = this.screenCanvas.width;
		const H = this.screenCanvas.height;
		ctx.fillStyle = "#000";
		ctx.fillRect(0, 0, W, H);
		if (frame) drawCover(ctx, frame, W, H);
		if (this.settings.statusBar) drawStatusBar(ctx, W);
		drawTaps(ctx, W, H, taps);
		this.screenTex.needsUpdate = true;
	}

	dispose() {
		this.renderer.dispose();
	}
}
