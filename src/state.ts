/**
 * State bersama semua modul. Satu objek `ctx` dibuat di main.ts dan
 * diisi bertahap (renderer -> langit -> planet -> kontrol -> jet);
 * modul lain mengimpor referensinya, bukan membuat salinan sendiri.
 */
import * as THREE from 'three';
import type { CoreApi } from './wasm';
import type { MoonDef, PlanetDef } from './astro';
import type { StarRecord } from './sky';

export type TierName = 'hi' | 'lo';

export interface RuntimeBody {
  id: string;
  key: string;
  name: string;
  kind: 'sun' | 'planet' | 'moon';
  def: PlanetDef | null;
  moonDef: MoonDef | null;
  host: RuntimeBody | null;
  group: THREE.Group;
  tiltGroup: THREE.Group;
  spin: THREE.Group;
  mesh: THREE.Mesh;
  /** jari-jari dalam UNIT dunia (1 unit = jari-jari Bumi = 6371 km), skala 1:1 */
  radiusKm: number;
  realRadiusKm: number;
  colorHex: number;
  info: [string, string][];
  absPos: THREE.Vector3;
  /** posisi absolut frame sebelumnya (dipakai pewarisan gerak jet) */
  prevPos: THREE.Vector3;
  periodDays: number;
  texFile: string | null;
  material: THREE.ShaderMaterial | null;
  atmoMesh: THREE.Mesh | null;
  ringMesh: THREE.Mesh | null;
  cloudSpin: THREE.Group | null;
  orbitLine: THREE.LineLoop | null;
  beacon: THREE.Sprite | null;
  labelEl: HTMLDivElement | null;
  spinPhase: number;
  isEarth: boolean;
  /** indeks satelit dalam urutan inti Rust/TS (khusus bulan) */
  moonIndex: number;
}

export interface CameraState {
  pos: THREE.Vector3; // absolut
  vel: THREE.Vector3;
  yaw: number;
  pitch: number;
  baseSpeed: number;
  boosting: boolean;
  transition: { t: number; dur: number; fromPos: THREE.Vector3; toYaw: number; toPitch: number } | null;
  target: RuntimeBody | null;
  followDist: number;
  followYaw: number;
  followPitch: number;
  followAutoFit: boolean;
  userZoomed: boolean;
}

export interface AppState {
  days: number; // hari sejak J2000
  daysPerSecond: number;
  paused: boolean;
  labelsOn: boolean;
  orbitsOn: boolean;
  constellationsOn: boolean;
  milkywayOn: boolean;
  starNamesOn: boolean;
  qualityTier: TierName;
  ready: boolean;
  fps: number;
}

/** Antarmuka mode jet yang dipakai kontrol & loop utama. */
export interface JetApi {
  flying: boolean;
  frame(dt: number): void;
  applyFlight(dt: number): void;
  drag(dx: number, dy: number): void;
  wheel(k: number): void;
  setDestination(body: RuntimeBody): void;
  toggle(on?: boolean): void;
  isFlying(): boolean;
}

export interface Ctx {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** semua benda langit; digeser sebesar -cameraState.pos tiap frame */
  worldGroup: THREE.Group;
  /** langit (Bima Sakti + bintang): selalu di pusat render */
  skyGroup: THREE.Group;
  bodies: RuntimeBody[];
  pickables: THREE.Object3D[];
  cameraState: CameraState;
  keys: Record<string, boolean>;
  app: AppState;
  core: CoreApi | null;
  /** katalog bintang terpilih (untuk picking bintang) */
  skyStars: StarRecord[] | null;
  /** material langit untuk mode permukaan (siang/malam) */
  skyFx: { milkyway: THREE.ShaderMaterial; starMat: THREE.ShaderMaterial } | null;
  /** posisi render Matahari (render = absolut − pos kamera) */
  sunRenderPos: THREE.Vector3;
  jet: JetApi | null;
  findBody(key: string): RuntimeBody | null;
  findBodyByName(name: string): RuntimeBody | null;
  bodyWorldPos(body: RuntimeBody, out: THREE.Vector3): THREE.Vector3;
}

/** Isi awal ctx sebelum renderer dibuat (diisi main saat boot). */
export function createCtxShell(): Ctx {
  const bodies: RuntimeBody[] = [];
  const ctx: Ctx = {
    // diisi main.ts saat boot; nilai awal hanya agar tipe tidak nullable
    renderer: undefined as unknown as THREE.WebGLRenderer,
    scene: undefined as unknown as THREE.Scene,
    camera: undefined as unknown as THREE.PerspectiveCamera,
    worldGroup: new THREE.Group(),
    skyGroup: new THREE.Group(),
    bodies,
    pickables: [],
    cameraState: {
      pos: new THREE.Vector3(0, 5200, 13500),
      vel: new THREE.Vector3(),
      yaw: Math.PI,
      pitch: -0.34,
      baseSpeed: 3000,
      boosting: false,
      transition: null,
      target: null,
      followDist: 0,
      followYaw: 0.7,
      followPitch: 0.32,
      followAutoFit: false,
      userZoomed: false,
    },
    keys: {},
    app: {
      days: 0,
      daysPerSecond: 1 / 86400,
      paused: false,
      labelsOn: true,
      orbitsOn: true,
      constellationsOn: true,
      milkywayOn: true,
      starNamesOn: true,
      qualityTier: 'hi',
      ready: false,
      fps: 0,
    },
    core: null,
    skyStars: null,
    skyFx: null,
    sunRenderPos: new THREE.Vector3(),
    jet: null,
    findBody(key: string) {
      for (const b of bodies) if (b.key === key) return b;
      return null;
    },
    findBodyByName(name: string) {
      for (const b of bodies) if (b.name === name) return b;
      return null;
    },
    bodyWorldPos(body, out) {
      return out.copy(body.absPos);
    },
  };
  return ctx;
}

export function clampf(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

export function dirFromAngles(yaw: number, pitch: number, out: THREE.Vector3): THREE.Vector3 {
  return out.set(
    Math.cos(pitch) * Math.sin(yaw),
    Math.sin(pitch),
    Math.cos(pitch) * Math.cos(yaw),
  );
}
