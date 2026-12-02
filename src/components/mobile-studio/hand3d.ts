/**
 * A stylised low-poly 3D hand built in code, with a real joint hierarchy:
 * wrist → palm → (thumb CMC, MCP, IP) and four fingers (MCP, PIP, DIP).
 * Finger joints are hinges with anatomical limits; the thumb's base swings in a cone. Poses come
 * from flexion angles (with the natural DIP ≈ 2/3 PIP coupling) or from CCD inverse kinematics
 * toward a fingertip target, so the motion stays plausible even though the look is not realistic.
 *
 * Built as a RIGHT hand in its own frame: fingers along +Y, palm facing −Z, thumb on −X.
 * All solving runs in the space of the hand's parent, so a mirrored (left-hand) parent works too.
 */
import * as THREE from "three";

export type Finger = "thumb" | "index" | "middle" | "ring" | "pinky";
export const FINGERS: Finger[] = ["thumb", "index", "middle", "ring", "pinky"];

interface Joint {
	obj: THREE.Object3D;
	rest: THREE.Quaternion;
	angle: number;
	min: number;
	max: number;
	/** Free swing (thumb base) instead of a hinge. */
	swing?: number;
}

const AXIS = new THREE.Vector3(-1, 0, 0); // hinge axis: positive angles curl toward the palm (−Z)
const deg = THREE.MathUtils.degToRad;

/** Capsule from y=0 (radius r1) to y=len (radius r2). */
function capsule(r1: number, r2: number, len: number, radial: number, arc: number) {
	const pts: THREE.Vector2[] = [];
	for (let i = 0; i <= arc; i++) {
		const a = -Math.PI / 2 + (i / arc) * (Math.PI / 2);
		pts.push(new THREE.Vector2(Math.cos(a) * r1 + 1e-4, Math.sin(a) * r1));
	}
	for (let i = 0; i <= arc; i++) {
		const a = (i / arc) * (Math.PI / 2);
		pts.push(new THREE.Vector2(Math.cos(a) * r2 + 1e-4, len + Math.sin(a) * r2));
	}
	const g = new THREE.LatheGeometry(pts, radial);
	// Fingers are a little wider than deep.
	g.scale(1.08, 1, 0.9);
	return g;
}

/** Soft "buffed" matcap made from the skin colour: light from the upper left, warm shadow. */
export function makeMatcap(skin: string, paper: boolean): THREE.CanvasTexture {
	const c = document.createElement("canvas");
	c.width = c.height = 256;
	const g = c.getContext("2d") as CanvasRenderingContext2D;
	const base = new THREE.Color(skin);
	const css = (col: THREE.Color) => `#${col.getHexString()}`;
	const light = base.clone().lerp(new THREE.Color("#ffffff"), paper ? 0.55 : 0.45);
	const shadow = base.clone().multiplyScalar(0.62).lerp(new THREE.Color("#7a2e1a"), 0.18);
	const grad = g.createRadialGradient(92, 84, 8, 128, 128, 132);
	grad.addColorStop(0, css(light));
	grad.addColorStop(0.45, css(base));
	grad.addColorStop(0.85, css(shadow));
	grad.addColorStop(1, css(base.clone().multiplyScalar(0.8)));
	g.fillStyle = grad;
	g.fillRect(0, 0, 256, 256);
	// Faint rim light, as from a bright background.
	const rim = g.createRadialGradient(128, 128, 104, 128, 128, 128);
	rim.addColorStop(0, "rgba(255,255,255,0)");
	rim.addColorStop(1, paper ? "rgba(255,255,255,0.08)" : "rgba(255,240,230,0.28)");
	g.fillStyle = rim;
	g.fillRect(0, 0, 256, 256);
	if (paper) {
		// Paper fibre: fine deterministic speckle.
		let seed = 7;
		const img = g.getImageData(0, 0, 256, 256);
		for (let i = 0; i < img.data.length; i += 4) {
			seed = (seed * 16807) % 2147483647;
			const n = ((seed % 21) - 10) * 0.9;
			img.data[i] += n;
			img.data[i + 1] += n;
			img.data[i + 2] += n;
		}
		g.putImageData(img, 0, 0);
	}
	const tex = new THREE.CanvasTexture(c);
	tex.colorSpace = THREE.SRGBColorSpace;
	return tex;
}

interface FingerSpec {
	base: [number, number, number];
	lengths: number[];
	radii: number[];
	splay: number; // degrees around the palm normal
}

const SPECS: Record<Exclude<Finger, "thumb">, FingerSpec> = {
	index: {
		base: [-2.75, 8.3, 0],
		lengths: [3.8, 2.3, 1.85],
		radii: [1.08, 0.98, 0.9, 0.82],
		splay: 5,
	},
	middle: {
		base: [-0.88, 8.6, 0],
		lengths: [4.2, 2.6, 1.95],
		radii: [1.1, 1.0, 0.92, 0.84],
		splay: 1,
	},
	ring: {
		base: [0.95, 8.35, 0],
		lengths: [3.9, 2.45, 1.9],
		radii: [1.05, 0.96, 0.88, 0.8],
		splay: -4,
	},
	pinky: {
		base: [2.7, 7.6, 0],
		lengths: [3.0, 1.95, 1.7],
		radii: [0.92, 0.84, 0.78, 0.72],
		splay: -9,
	},
};
const LIMITS = {
	finger: [
		[-15, 90],
		[0, 105],
		[0, 80],
	],
	thumb: [
		[-20, 50],
		[-10, 60],
		[-15, 80],
	],
};

export class Hand3D {
	readonly root = new THREE.Group();
	private readonly joints = {} as Record<Finger, Joint[]>;
	private readonly tips = {} as Record<Finger, THREE.Object3D>;
	private readonly meshes: THREE.Mesh[] = [];

	constructor(
		private material: THREE.Material,
		readonly lowPoly: boolean,
	) {
		const radial = lowPoly ? 7 : 20;
		const arc = lowPoly ? 3 : 8;
		const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry) => {
			const m = new THREE.Mesh(geo, this.material);
			parent.add(m);
			this.meshes.push(m);
			return m;
		};

		// Palm: a tapered rounded slab, wider at the knuckles than at the wrist.
		const palmGeo = lowPoly
			? new THREE.CylinderGeometry(1, 1, 1, 8, 2)
			: new THREE.CylinderGeometry(1, 1, 1, 28, 6);
		palmGeo.translate(0, 0.5, 0);
		const pos = palmGeo.attributes.position;
		for (let i = 0; i < pos.count; i++) {
			const y = pos.getY(i);
			const w = 3.3 + Math.sin(y * Math.PI * 0.9) * 0.55 + y * 0.6; // half width, fuller mid-palm
			const d = 1.35 - y * 0.25; // half thickness
			pos.setXYZ(i, pos.getX(i) * w, y * 8.4, pos.getZ(i) * d);
		}
		palmGeo.computeVertexNormals();
		add(this.root, palmGeo);
		// Rounded top of the palm (knuckle line) and heel.
		const knuckles = add(this.root, new THREE.SphereGeometry(1, radial + 4, arc * 2 + 2));
		knuckles.position.set(-0.1, 8.25, 0);
		knuckles.scale.set(4.35, 1.25, 1.12);
		const heel = add(this.root, new THREE.SphereGeometry(1, radial + 4, arc * 2 + 2));
		heel.position.set(0.3, 0.9, -0.1);
		heel.scale.set(3.5, 1.6, 1.25);
		// Thenar pad (ball of the thumb).
		const thenar = add(this.root, new THREE.SphereGeometry(1, radial + 2, arc * 2 + 2));
		thenar.position.set(-2.2, 3.2, -0.55);
		thenar.scale.set(1.7, 2.6, 1.25);
		thenar.rotation.z = 0.45;
		// Forearm leaving the frame.
		const arm = add(this.root, capsule(2.0, 2.6, 30, radial + 4, arc));
		arm.rotation.z = Math.PI;
		arm.position.set(0.2, 0.4, 0.05);
		arm.scale.set(1.35, 1, 0.82);

		for (const name of ["index", "middle", "ring", "pinky"] as const) {
			const s = SPECS[name];
			const base = new THREE.Object3D();
			base.position.set(...s.base);
			base.rotation.z = deg(s.splay);
			this.root.add(base);
			this.joints[name] = this.chain(base, s.lengths, s.radii, LIMITS.finger, radial, arc, add);
			this.tips[name] = this.joints[name][2].obj.children.find(
				(c) => c.name === "tip",
			) as THREE.Object3D;
		}

		// Thumb: base at the side of the palm, pointing up and out, rolled toward the palm.
		const tb = new THREE.Object3D();
		tb.position.set(-2.6, 1.9, -0.75);
		tb.rotation.set(deg(-30), deg(-38), deg(30));
		this.root.add(tb);
		this.joints.thumb = this.chain(
			tb,
			[4.0, 3.1, 2.5],
			[1.25, 1.05, 0.95, 0.86],
			LIMITS.thumb,
			radial,
			arc,
			add,
		);
		this.joints.thumb[0].swing = deg(55);
		this.tips.thumb = this.joints.thumb[2].obj.children.find(
			(c) => c.name === "tip",
		) as THREE.Object3D;
	}

	/** Joint chain: each joint is an Object3D holding its bone mesh and the next joint at its end. */
	private chain(
		parent: THREE.Object3D,
		lengths: number[],
		radii: number[],
		limits: number[][],
		radial: number,
		arc: number,
		add: (p: THREE.Object3D, g: THREE.BufferGeometry) => THREE.Mesh,
	): Joint[] {
		const out: Joint[] = [];
		let at = parent;
		lengths.forEach((len, i) => {
			const j = new THREE.Object3D();
			if (i > 0) j.position.y = lengths[i - 1];
			at.add(j);
			add(j, capsule(radii[i], radii[i + 1], len, radial, arc));
			out.push({
				obj: j,
				rest: j.quaternion.clone(),
				angle: 0,
				min: deg(limits[i][0]),
				max: deg(limits[i][1]),
			});
			at = j;
		});
		const tip = new THREE.Object3D();
		tip.name = "tip";
		// The pad, slightly in from the end and on the palm side.
		tip.position.set(
			0,
			lengths[lengths.length - 1] + radii[radii.length - 1] * 0.25,
			-radii[radii.length - 1] * 0.55,
		);
		at.add(tip);
		return out;
	}

	setMaterial(m: THREE.Material) {
		this.material = m;
		for (const mesh of this.meshes) mesh.material = m;
	}

	private setAngle(j: Joint, a: number) {
		j.angle = THREE.MathUtils.clamp(a, j.min, j.max);
		j.obj.quaternion.copy(j.rest).multiply(new THREE.Quaternion().setFromAxisAngle(AXIS, j.angle));
	}

	/** Flexion in degrees for each joint (proximal first). One number curls the whole finger with
	 *  the natural coupling of a relaxed hand. */
	curl(finger: Finger, degrees: number | number[]) {
		const a = typeof degrees === "number" ? [degrees * 0.85, degrees, degrees * 0.66] : degrees;
		this.joints[finger].forEach((j, i) => {
			j.obj.quaternion.copy(j.rest);
			this.setAngle(j, deg(a[i] ?? 0));
		});
		this.root.updateMatrixWorld(true);
	}

	/** Fingertip pad in the parent's space. */
	tip(finger: Finger, out = new THREE.Vector3()): THREE.Vector3 {
		this.tips[finger].getWorldPosition(out);
		return (this.root.parent as THREE.Object3D).worldToLocal(out);
	}

	/** Position of a finger's joint `i` (0 = base) in the parent's space. */
	jointPos(finger: Finger, i: number, out = new THREE.Vector3()): THREE.Vector3 {
		this.joints[finger][i].obj.getWorldPosition(out);
		return (this.root.parent as THREE.Object3D).worldToLocal(out);
	}

	/** CCD inverse kinematics: bends `finger` within its limits so its pad reaches `target`
	 *  (parent space). `keepOut` can push joints out of solid things (the phone). */
	reach(finger: Finger, target: THREE.Vector3, iterations = 18) {
		const joints = this.joints[finger];
		const parent = this.root.parent as THREE.Object3D;
		const inv = new THREE.Matrix4().copy(parent.matrixWorld).invert();
		const m = new THREE.Matrix4();
		const toTip = new THREE.Vector3();
		const toGoal = new THREE.Vector3();
		const base = new THREE.Vector3();
		for (let it = 0; it < iterations; it++) {
			for (let k = joints.length - 1; k >= 0; k--) {
				const j = joints[k];
				base.setFromMatrixPosition(m.multiplyMatrices(inv, j.obj.matrixWorld));
				const rot = new THREE.Quaternion().setFromRotationMatrix(m);
				toTip.copy(this.tip(finger)).sub(base).normalize();
				toGoal.copy(target).sub(base).normalize();
				if (j.swing) {
					const parentRot = new THREE.Quaternion().setFromRotationMatrix(
						new THREE.Matrix4().multiplyMatrices(inv, (j.obj.parent as THREE.Object3D).matrixWorld),
					);
					const q = new THREE.Quaternion().setFromUnitVectors(toTip, toGoal);
					const local = parentRot
						.clone()
						.invert()
						.multiply(q)
						.multiply(parentRot)
						.multiply(j.obj.quaternion)
						.normalize();
					const dev = j.rest.angleTo(local);
					j.obj.quaternion.copy(dev > j.swing ? j.rest.clone().slerp(local, j.swing / dev) : local);
				} else {
					const axis = AXIS.clone().applyQuaternion(rot).normalize();
					const a = toTip.clone().addScaledVector(axis, -toTip.dot(axis));
					const b = toGoal.clone().addScaledVector(axis, -toGoal.dot(axis));
					if (a.lengthSq() > 1e-8 && b.lengthSq() > 1e-8) {
						const delta = Math.atan2(new THREE.Vector3().crossVectors(a, b).dot(axis), a.dot(b));
						this.setAngle(j, j.angle + delta);
					}
				}
				j.obj.updateMatrixWorld(true);
			}
		}
	}

	/** Puts every joint back to rest. */
	reset() {
		for (const f of FINGERS) {
			for (const j of this.joints[f]) {
				j.angle = 0;
				j.obj.quaternion.copy(j.rest);
			}
		}
		this.root.updateMatrixWorld(true);
	}
}
