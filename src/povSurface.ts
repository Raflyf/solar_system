/**
 * Mode permukaan (POV) yang stabil dan tanpa sambungan terlihat.
 *
 * Prinsip:
 * - Pengamat berdiri pada radius bola sebenarnya; tidak ada patch yang
 *   "melayang" di atas tanah (penyebab celah/tepi piringan pada versi lama).
 * - Detail dibuat sebagai clipmap: beberapa tudung bola di radius yang sama,
 *   masing-masing 2,4x lebih lebar dari sebelumnya, dari kaki langit dekat
 *   sampai melewati horizon. Tepi patch memudar (alpha) sehingga peralihan
 *   resolusi tidak terlihat sebagai garis.
 * - Rentang patch hanya bergantung pada ketinggian, bukan arah pandang, agar
 *   melihat sekeliling tidak memicu muat ulang tekstur (penyebab layar
 *   berubah menjadi peta global yang kabur).
 * - Patch lama tetap tampil sampai tekstur pengganti siap; tidak pernah ada
 *   jeda "tanah kosong" saat pengamat berjalan atau mengubah ketinggian.
 * - Bola planet utama disembunyikan selama POV agar tidak z-fight dengan
 *   patch resolusi tinggi; patch sendirilah yang membentuk siluet limb.
 * - Semua tekstur gagal -> peta global NASA dengan offset/repeat yang
 *   benar (bukan tekstur karangan), jadi tidak pernah ada lubang hitam.
 */
import * as THREE from 'three';
import { DEG } from './astro';
import { clampf, type Ctx, type RuntimeBody } from './state';
import { loadPatchTexture, surfaceSourceKey } from './surfaceTiles';
import { SurfaceSky } from './surfaceSky';

const SURFACE_VERT = [
  '#include <common>',
  '#include <logdepthbuf_pars_vertex>',
  'varying vec2 vUv;',
  'varying vec3 vNormalW;',
  'varying vec3 vPosW;',
  'void main() {',
  '  vUv = uv;',
  '  vNormalW = normalize(mat3(modelMatrix) * normal);',
  '  vec4 wp = modelMatrix * vec4(position, 1.0);',
  '  vPosW = wp.xyz;',
  '  gl_Position = projectionMatrix * viewMatrix * wp;',
  '  #include <logdepthbuf_vertex>',
  '}',
].join('\n');

const SURFACE_FRAG = [
  '#include <common>',
  '#include <logdepthbuf_pars_fragment>',
  'uniform sampler2D uDay;',
  'uniform sampler2D uNight;',
  'uniform sampler2D uNormal;',
  'uniform vec2 uDayOff;',
  'uniform vec2 uDayRep;',
  'uniform vec3 uSunPos;',
  'uniform vec3 uHazeColor;',
  'uniform float uUseLocal;',
  'uniform float uHasNight;',
  'uniform float uHasNormal;',
  'uniform float uNightStrength;',
  'uniform float uHazeStrength;',
  'uniform float uSpec;',
  'uniform float uBump;',
  'uniform float uGrain;',
  'uniform float uGrainSeed;',
  'uniform float uAmbient;',
  'uniform float uRadius;',
  'uniform float uEdgeFade;',
  'varying vec2 vUv;',
  'varying vec3 vNormalW;',
  'varying vec3 vPosW;',
  '',
  'float h31(vec3 p) {',
  '  p = fract(p * 0.1031);',
  '  p += dot(p, p.yzx + 33.33);',
  '  return fract((p.x + p.y) * p.z);',
  '}',
  'float vnoise(vec3 p) {',
  '  vec3 i = floor(p);',
  '  vec3 f = fract(p);',
  '  f = f * f * (3.0 - 2.0 * f);',
  '  float n000 = h31(i);',
  '  float n100 = h31(i + vec3(1.0, 0.0, 0.0));',
  '  float n010 = h31(i + vec3(0.0, 1.0, 0.0));',
  '  float n110 = h31(i + vec3(1.0, 1.0, 0.0));',
  '  float n001 = h31(i + vec3(0.0, 0.0, 1.0));',
  '  float n101 = h31(i + vec3(1.0, 0.0, 1.0));',
  '  float n011 = h31(i + vec3(0.0, 1.0, 1.0));',
  '  float n111 = h31(i + vec3(1.0, 1.0, 1.0));',
  '  return mix(',
  '    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),',
  '    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);',
  '}',
  '',
  'void main() {',
  '  #include <logdepthbuf_fragment>',
  '  vec2 uvDay = uUseLocal > 0.5 ? vUv : vUv * uDayRep + uDayOff;',
  '  vec2 uvNight = vUv * uDayRep + uDayOff;',
  '  vec3 albedo = texture2D(uDay, uvDay).rgb;',
  '  vec3 Ng = normalize(vNormalW);',
  '  vec3 N = Ng;',
  '  if (uHasNormal > 0.5) {',
  '    vec3 ref = abs(Ng.y) > 0.985 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);',
  '    vec3 T = normalize(cross(ref, Ng));',
  '    vec3 B = cross(Ng, T);',
  '    vec3 nm = texture2D(uNormal, uvNight).xyz * 2.0 - 1.0;',
  '    nm.xy *= uBump;',
  '    N = normalize(T * nm.x + B * nm.y + Ng * max(nm.z, 0.35));',
  '  }',
  '  // butir halus dekat kamera: menutupi pembesaran tekstur sumber terbatas',
  '  float camD = length(vPosW - cameraPosition);',
  '  float nearFade = 1.0 - smoothstep(0.0035, 0.012, camD / max(uRadius, 1e-5));',
  '  if (uGrain > 0.0 && nearFade > 0.01) {',
  '    vec3 gp = vec3(vUv * 640.0, uGrainSeed);',
  '    float g = vnoise(gp) * 0.55 + vnoise(gp * 2.63 + 9.7) * 0.45 - 0.5;',
  '    albedo *= 1.0 + g * uGrain * nearFade * 1.8;',
  '  }',
  '  vec3 L = normalize(uSunPos - vPosW);',
  '  vec3 V = normalize(cameraPosition - vPosW);',
  '  float ndl = dot(N, L);',
  '  float dayF = smoothstep(-0.10, 0.30, ndl);',
  '  vec3 lit = albedo * (uAmbient + 1.03 * pow(clamp(ndl, 0.0, 1.0), 0.82));',
  '  vec3 night = vec3(0.0);',
  '  if (uHasNight > 0.5) {',
  '    night = texture2D(uNight, uvNight).rgb * uNightStrength;',
  '    night *= vec3(1.12, 0.92, 0.66) * 1.7 * (1.0 - smoothstep(-0.16, 0.20, ndl));',
  '  }',
  '  vec3 H = normalize(L + V);',
  '  float oceanMask = clamp((albedo.b - albedo.r) * 4.0, 0.0, 1.0);',
  '  float spec = pow(max(dot(N, H), 0.0), 96.0) * uSpec * oceanMask * dayF;',
  '  float term = exp(-pow(ndl * 3.2, 2.0));',
  '  vec3 sunset = vec3(1.0, 0.46, 0.20) * term * 0.075 * (0.35 + albedo);',
  '  vec3 col = lit + night + vec3(spec) + sunset;',
  '  float fog = 1.0 - exp(-uHazeStrength * uHazeStrength * camD * camD);',
  '  col = mix(col, uHazeColor, clamp(fog, 0.0, 1.0));',
  '  float edge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));',
  '  float alpha = uEdgeFade > 0.0 ? smoothstep(0.0, uEdgeFade, edge) : 1.0;',
  '  gl_FragColor = vec4(col, alpha);',
  '  #include <colorspace_fragment>',
  '}',
].join('\n');

/**
 * Span minimum (derajat) agar tekstur sumber tidak diperbesar ekstrem.
 * Perkiraan dari resolusi asli mosaik NASA/Trek.
 */
const MIN_DETAIL_SPAN: Record<string, number> = {
  earth: 0.004,
  moon: 0.4,
  mars: 0.6,
  mercury: 2.8,
  venus: 10,
  io: 8,
  europa: 10,
  ganymede: 6,
  rhea: 19,
  iapetus: 15,
  phobos: 5.6,
  titan: 22,
};

const MAX_LEVELS = 5;

/** Tebal efektif atmosfer (km) untuk memudarkan kabut dan langit saat
 *  pengamat naik. Titan tetap berkabut pada 60 km, sedangkan raksasa gas
 *  sudah bersih pada ketinggian orbit awalnya. */
const ATMO_TOP_KM: Record<string, number> = {
  earth: 110, venus: 250, mars: 90, titan: 600,
  jupiter: 1800, saturn: 1800, uranus: 1100, neptune: 1100,
};

/** Pengali kekuatan kabut. Titan sangat berkabut, tetapi 100% kabut membuat
 *  permukaannya tidak terbaca sama sekali pada 60 km. */
const HAZE_SCALE: Record<string, number> = { titan: 0.55, venus: 1.15 };

/** Kunci satelit berbentuk `induk:Nama` (mis. `saturn:Titan`); peta di atas
 *  memakai nama pendek huruf kecil. */
const shortKey = (key: string): string => {
  const i = key.indexOf(':');
  return (i >= 0 ? key.slice(i + 1) : key).toLowerCase();
};

/** Ketinggian awal (km) yang disesuaikan dengan resolusi citra sumber.
 *  Semakin kasar mosaiknya, semakin tinggi titik awal agar permukaan tidak
 *  hanya memperbesar beberapa texel menjadi layar penuh. */
const INITIAL_ALT_KM: Record<string, number> = {
  earth: 2.5, moon: 2.5, bulan: 2.5, mars: 5, mercury: 8, venus: 60,
  jupiter: 5000, saturn: 5000, uranus: 3000, neptune: 3000,
  io: 50, europa: 50, ganymede: 50, callisto: 150, titan: 60,
  rhea: 40, iapetus: 50, titania: 150, triton: 150,
  phobos: 4, deimos: 1.5,
};

interface PatchLevel {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  index: number;
  spanLat: number;
  spanLon: number;
  lat: number;
  lon: number;
  alive: boolean;
  local: THREE.Texture | null;
  deadline: number;
}

function disposePatch(p: PatchLevel | null): void {
  if (!p || !p.alive) return;
  p.alive = false;
  p.mesh.parent?.remove(p.mesh);
  p.mesh.geometry.dispose();
  p.mat.dispose();
  if (p.local) p.local.dispose();
}

/** Geometri tudung bola dengan UV ekuirektangular yang tepat. */
function buildCapGeometry(
  lat: number, lon: number, spanLat: number, spanLon: number,
  radius: number, near: boolean,
): THREE.BufferGeometry {
  const latMin = Math.max(-89.9, lat - spanLat / 2);
  const latMax = Math.min(89.9, lat + spanLat / 2);
  const vSpan = Math.max(0.002, latMax - latMin);
  const uSpan = Math.max(0.002, spanLon);
  const lonMin = lon - uSpan / 2;
  const uSeg = Math.max(near ? 40 : 28, Math.min(128, Math.ceil(uSpan * 1.6)));
  const vSeg = Math.max(24, Math.min(112, Math.ceil(vSpan * 1.6)));
  const count = (uSeg + 1) * (vSeg + 1);
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  let k = 0;
  for (let j = 0; j <= vSeg; j++) {
    const v = j / vSeg;
    const la = latMin + v * vSpan;
    const theta = (90 - la) * DEG;
    const st = Math.sin(theta);
    const ct = Math.cos(theta);
    for (let i = 0; i <= uSeg; i++) {
      const u = i / uSeg;
      const lo = lonMin + u * uSpan;
      const phi = Math.PI + lo * DEG;
      const x = -Math.cos(phi) * st;
      const z = Math.sin(phi) * st;
      const y = ct;
      positions[k * 3] = x * radius;
      positions[k * 3 + 1] = y * radius;
      positions[k * 3 + 2] = z * radius;
      normals[k * 3] = x;
      normals[k * 3 + 1] = y;
      normals[k * 3 + 2] = z;
      uvs[k * 2] = u;
      uvs[k * 2 + 1] = v;
      k++;
    }
  }
  const indices: number[] = [];
  const row = uSeg + 1;
  for (let j = 0; j < vSeg; j++) {
    for (let i = 0; i < uSeg; i++) {
      const a = j * row + i;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius);
  return geo;
}

interface SpanTarget { lat: number; lon: number }

/** Mode permukaan: state + clipmap patch + langit atmosfer. */
export class SurfacePOV {
  active = false;
  body: RuntimeBody | null = null;
  lat = 0;
  lon = 0;
  az = 0;
  el = 0.06;
  fov = 55;
  altFrac = 0.0004;
  patch: THREE.Mesh | null = null;
  patchSpan = 0;
  sunAltDeg = 0;
  zenith = new THREE.Vector3(0, 1, 0);
  sunDir = new THREE.Vector3(1, 0, 0);
  textureSource = '';
  loading = false;
  altLimit = 0.5;

  private levels: (PatchLevel | null)[] = [];
  private pending: (PatchLevel | null)[] = [];
  private queue: PatchLevel[] = [];
  private inflight = 0;
  /** Patch fokus: tudung tambahan tepat di titik yang ditatap kamera, supaya
   *  lensa sempit (fov kecil) di atas permukaan tidak hanya memperbesar peta
   *  global yang kabur. Clipmap dasar tetap menjamin tidak ada lubang. */
  private focus: PatchLevel | null = null;
  private focusPending: PatchLevel | null = null;
  private focusKey = '';
  private focusRetry = 0;
  private focusGen = 0;
  private lastAlt = -1;
  private generation = 0;
  private queueTimer = 0;
  private belt: THREE.Object3D | null = null;
  private constLines: THREE.Object3D | null = null;
  private sky: SurfaceSky;
  private readonly ctx: Ctx;
  private _q = new THREE.Quaternion();
  private _v4 = new THREE.Vector3();
  private _v5 = new THREE.Vector3();
  private _v6 = new THREE.Vector3();
  private _tmp = new THREE.Vector3();
  private _tmp2 = new THREE.Vector3();
  private _tmp3 = new THREE.Vector3();
  private _tmp4 = new THREE.Vector3();
  private _f1 = new THREE.Vector3();
  private _f2 = new THREE.Vector3();
  private _f3 = new THREE.Vector3();
  private _m4 = new THREE.Matrix4();
  private _cHaze = new THREE.Color(0x000000);
  private _cSunset = new THREE.Color(0xe8905a);

  constructor(ctx: Ctx) {
    this.ctx = ctx;
    this.sky = new SurfaceSky();
    ctx.scene.add(this.sky.mesh);
  }

  get span(): number { return this.patchSpan; }

  enter(body: RuntimeBody, lat: number, lon: number): boolean {
    if (!body || body.kind === 'sun') return false;
    const ctx = this.ctx;
    if (ctx.jet?.flying) return false;
    if (this.active) this.exit();
    const cs = ctx.cameraState;
    cs.target = null;
    cs.transition = null;
    cs.vel.set(0, 0, 0);
    this.active = true;
    this.body = body;
    this.lat = clampf(lat, -85, 85);
    this.lon = ((lon + 540) % 360) - 180;
    this.az = 0;
    this.el = -0.06;
    this.fov = 55;
    const altKm = this.initialAltitude(body);
    this.altFrac = Math.min(0.5, Math.max(0.00006, altKm / Math.max(1, body.realRadiusKm)));
    this.lastAlt = -1;
    this.textureSource = '';
    this.loading = false;
    this.clearFocus();
    this.generation++;
    body.mesh.visible = false;
    if (body.cloudSpin) body.cloudSpin.visible = false;
    if (body.atmoMesh) body.atmoMesh.visible = false;
    // garis orbit & sabuk asteroid adalah lapisan skematik; di permukaan
    // keduanya tampak seperti garis aneh melintasi langit
    for (const b of ctx.bodies) if (b.orbitLine) b.orbitLine.visible = false;
    this.belt = ctx.scene.getObjectByName('asteroidBeltDust') ?? null;
    if (this.belt) this.belt.visible = false;
    this.constLines = ctx.scene.getObjectByName('constellationLines') ?? this.constLines;
    if (this.constLines) this.constLines.visible = false;
    this.sky.setBody(shortKey(body.key), body.name);
    this.sky.setVisible(true);
    this.ensurePatches(true);
    this.update(0);
    // Badan tanpa citra detail (gas giant) tidak punya "tempat" nyata;
    // bila titik masuk kebetulan di sisi malam, pindahkan pengamat ke sisi
    // siang agar pita awan langsung terlihat, bukan layar gelap.
    if (!surfaceSourceKey(body.key, body.name) && this.sunAltDeg < 8) {
      body.spin.getWorldQuaternion(this._q);
      this._v4.copy(this.sunDir).applyQuaternion(this._q.invert());
      const phi = Math.atan2(this._v4.z, -this._v4.x);
      this.lon = (((phi - Math.PI) / DEG + 25 + 540) % 360) - 180;
      this.update(0);
    }
    return true;
  }

  /** Ketinggian awal sesuai resolusi sumber; gas giant tanpa tile tetap
   *  lebih tinggi agar pita awan terbaca, bukan satu warna penuh. */
  private initialAltitude(body: RuntimeBody): number {
    const tuned = INITIAL_ALT_KM[body.key] ?? INITIAL_ALT_KM[body.name.toLowerCase()];
    if (tuned !== undefined) return tuned;
    const base = Math.min(2.5, Math.max(0.12, body.realRadiusKm * 0.004));
    const hasTiles = !!surfaceSourceKey(body.key, body.name);
    return hasTiles ? base : Math.max(base, body.realRadiusKm * 0.012);
  }

  exit(): RuntimeBody | null {
    if (!this.active) return null;
    const ctx = this.ctx;
    const body = this.body;
    this.active = false;
    this.generation++;
    this.clearFocus();
    for (const p of this.levels) disposePatch(p);
    for (const p of this.pending) disposePatch(p);
    this.levels = [];
    this.pending = [];
    this.queue = [];
    this.inflight = 0;
    if (this.queueTimer) { window.clearTimeout(this.queueTimer); this.queueTimer = 0; }
    this.patch = null;
    this.patchSpan = 0;
    this.loading = false;
    this.textureSource = '';
    this.sky.setVisible(false);
    for (const b of ctx.bodies) if (b.orbitLine) b.orbitLine.visible = ctx.app.orbitsOn;
    if (this.belt) { this.belt.visible = true; this.belt = null; }
    if (this.constLines) this.constLines.visible = ctx.app.constellationsOn;
    if (body) {
      body.mesh.visible = true;
      if (body.cloudSpin) body.cloudSpin.visible = true;
      if (body.atmoMesh) body.atmoMesh.visible = true;
      if (body.material?.uniforms['uHazeStrength']) body.material.uniforms['uHazeStrength']!.value = 0;
      if (body.material?.uniforms['uHazeColor']) (body.material.uniforms['uHazeColor']!.value as THREE.Color).setRGB(0, 0, 0);
    }
    if (ctx.skyFx) {
      ctx.skyFx.milkyway.uniforms['uOpacity']!.value = 1;
      ctx.skyFx.starMat.uniforms['uOpacity']!.value = 1;
    }
    const bg = ctx.scene.background as THREE.Color | null;
    if (bg && bg.isColor) bg.set(0x010208);
    ctx.camera.up.set(0, 1, 0);
    if (ctx.camera.fov !== 55 || Math.abs(ctx.camera.near - 0.0005) > 1e-12) {
      ctx.camera.fov = 55;
      ctx.camera.near = 0.0005;
      ctx.camera.updateProjectionMatrix();
    }
    this.body = null;
    return body;
  }

  /** Paksa muat ulang tekstur (dipakai setelah ganti kualitas). */
  refreshTextures(): void {
    if (!this.active) return;
    this.clearFocus();
    this.ensurePatches(true);
  }

  update(dt: number): void {
    if (!this.active || !this.body) return;
    const ctx = this.ctx;
    const body = this.body;
    const cs = ctx.cameraState;
    const keys = ctx.keys;

    const maxHalf = Math.max(0.01, (89 - Math.abs(this.lat)) * DEG);
    this.altLimit = Math.min(0.5, 1 / Math.cos(maxHalf / 1.12) - 1);
    if (this.altFrac > this.altLimit) this.altFrac = this.altLimit;

    // Perubahan ketinggian besar membuat horizon turun jauh (mis. 42° pada
    // 2.230 km); tanpa ini kamera hanya melihat langit. Hanya aktif saat
    // ketinggian berubah, jadi pengguna tetap bebas menoleh ke atas.
    const dip = Math.acos(clampf(1 / (1 + this.altFrac), -1, 1));
    const halfFov = (this.fov * DEG) / 2;
    if (this.lastAlt < 0) {
      this.lastAlt = this.altFrac;
      if (this.el > -dip + halfFov * 0.6) {
        this.el = -Math.max(0.06, dip * (this.altFrac > 0.03 ? 0.95 : 0.8));
      }
    } else if (Math.abs(this.altFrac - this.lastAlt) > Math.max(1e-7, this.lastAlt * 0.02)) {
      this.lastAlt = this.altFrac;
      if (this.el >= -dip + halfFov * 0.6) {
        this.el = -Math.max(0.06, dip * (this.altFrac > 0.03 ? 0.95 : 0.8));
      }
    }

    if (dt > 0) {
      const altKm = this.altFrac * body.realRadiusKm;
      const speed = Math.max(120, altKm * 3) * (keys['ShiftLeft'] || keys['ShiftRight'] ? 10 : 1);
      const perSec = (speed / (body.realRadiusKm * 1000)) * (180 / Math.PI);
      let dLat = 0, dLon = 0;
      if (keys['KeyW']) dLat += 1;
      if (keys['KeyS']) dLat -= 1;
      if (keys['KeyD']) dLon += 1;
      if (keys['KeyA']) dLon -= 1;
      if (keys['ArrowLeft']) this.az -= dt * 1.4;
      if (keys['ArrowRight']) this.az += dt * 1.4;
      const len = Math.hypot(dLat, dLon);
      if (len > 0) {
        const cosLat = Math.max(0.1, Math.cos(this.lat * DEG));
        this.lat = clampf(this.lat + (dLat / len) * perSec * dt, -85, 85);
        this.lon = ((this.lon + (dLon / len) * perSec * dt / cosLat + 540) % 360) - 180;
      }
    }

    // cek patch yang telat: tampilkan apa adanya agar tanah tetap di bawah kaki
    const now = performance.now();
    for (let i = 0; i < this.pending.length; i++) {
      const p = this.pending[i];
      if (p && p.alive && now > p.deadline) this.finalize(p, false);
    }
    if (this.focusPending && now > this.focusPending.deadline) this.dropFocusPending();

    body.spin.getWorldQuaternion(this._q);
    const phi = Math.PI + this.lon * DEG;
    const latR = this.lat * DEG;
    this._v4.set(-Math.cos(phi) * Math.cos(latR), Math.sin(latR), Math.sin(phi) * Math.cos(latR));
    const zenith = this._v5.copy(this._v4).applyQuaternion(this._q);
    this.zenith.copy(zenith);
    const east = this._v6.set(Math.sin(phi), 0, Math.cos(phi)).applyQuaternion(this._q);
    const north = this._tmp.crossVectors(zenith, east).normalize();

    cs.pos.copy(body.absPos).addScaledVector(zenith, body.radiusKm * (1 + this.altFrac));
    cs.vel.set(0, 0, 0);

    const fwd = this._tmp3.copy(zenith).multiplyScalar(Math.sin(this.el))
      .addScaledVector(north, Math.cos(this.el) * Math.cos(this.az))
      .addScaledVector(east, Math.cos(this.el) * Math.sin(this.az))
      .normalize();
    const right = this._tmp4.crossVectors(fwd, zenith);
    if (right.lengthSq() < 1e-9) right.copy(east);
    right.normalize();
    const upCam = this._tmp2.crossVectors(right, fwd).normalize();
    this._m4.makeBasis(right, upCam, this._v4.copy(fwd).multiplyScalar(-1));
    ctx.camera.position.set(0, 0, 0);
    ctx.camera.quaternion.setFromRotationMatrix(this._m4);
    ctx.camera.up.copy(upCam);
    ctx.worldGroup.position.copy(cs.pos).multiplyScalar(-1);

    if (Math.abs(ctx.camera.fov - this.fov) > 0.01) {
      ctx.camera.fov = this.fov;
      ctx.camera.updateProjectionMatrix();
    }

    this.ensurePatches(false);

    const nearWanted = Math.max(1e-7, this.altFrac * body.radiusKm * 0.02);
    if (Math.abs(ctx.camera.near - nearWanted) > nearWanted * 0.4) {
      ctx.camera.near = nearWanted;
      ctx.camera.updateProjectionMatrix();
    }

    const sunDir = this._v4.set(0, 0, 0).sub(body.absPos).normalize();
    this.sunDir.copy(sunDir);
    const sunAlt = (Math.asin(clampf(zenith.dot(sunDir), -1, 1)) * 180) / Math.PI;
    this.sunAltDeg = sunAlt;
    const smooth = (a: number, b: number, x: number) => {
      const t = clampf((x - a) / (b - a), 0, 1);
      return t * t * (3 - 2 * t);
    };
    const hasAtmo = this.sky.hasAtmo;
    const dayF = hasAtmo ? smooth(-7, 3, sunAlt) : 0;
    const altKm = this.altFrac * body.realRadiusKm;
    const topKm = Math.max(20, ATMO_TOP_KM[shortKey(body.key)] ?? 120);
    const airDensity = hasAtmo ? 1 - smooth(0.75, 1.45, altKm / topKm) : 0;
    if (ctx.skyFx) {
      const space = 1 - airDensity;
      const vis = Math.max(1 - dayF, space * 0.95);
      ctx.skyFx.milkyway.uniforms['uOpacity']!.value = vis * 0.62;
      ctx.skyFx.starMat.uniforms['uOpacity']!.value = vis * 0.92;
    }
    this.sky.update(sunDir, zenith, sunAlt, airDensity);
    // jaga lapisan skematik tetap tersembunyi meski tombol Orbit ditekan
    for (const b of ctx.bodies) if (b.orbitLine && b.orbitLine.visible) b.orbitLine.visible = false;
    if (this.belt?.visible) this.belt.visible = false;
    if (this.constLines?.visible) this.constLines.visible = false;
    const bg = ctx.scene.background as THREE.Color | null;
    if (bg && bg.isColor) bg.set(0x010208);

    this._cHaze.set(0x000000);
    if (hasAtmo) {
      this.sky.horizonColor(this._cHaze);
      const sunsetAmt = Math.exp(-((sunAlt / 5) * (sunAlt / 5)));
      this._cHaze.lerp(this._cSunset, sunsetAmt * 0.55);
      if (sunAlt < -2) this._cHaze.multiplyScalar(clampf(1 + sunAlt / 10, 0.08, 1));
    }
    const horizonUnits = body.radiusKm * Math.sin(Math.acos(1 / (1 + this.altFrac)));
    const hazeK = hasAtmo
      ? Math.min(4000, (1.6 * (HAZE_SCALE[shortKey(body.key)] ?? 1)) / Math.max(1e-5, horizonUnits)) * airDensity
      : 0;

    const applyFog = (mat: THREE.ShaderMaterial | null | undefined) => {
      if (!mat?.uniforms['uHazeStrength']) return;
      mat.uniforms['uHazeStrength']!.value = hazeK;
      (mat.uniforms['uHazeColor']!.value as THREE.Color).copy(this._cHaze);
    };
    applyFog(body.material);
    for (const p of this.levels) applyFog(p?.mat);
    for (const p of this.pending) applyFog(p?.mat);
    applyFog(this.focus?.mat);
    applyFog(this.focusPending?.mat);
    this.patch = this.levels[0]?.mesh ?? null;
    this.updateFocus();
  }

  /** Lepas patch fokus yang belum selesai dimuat (juga membatalkan hasil
   *  permintaan yang masih berjalan lewat perubahan `focusGen`). */
  private dropFocusPending(): void {
    const p = this.focusPending;
    this.focusPending = null;
    this.focusGen++;
    if (!p?.alive) return;
    p.alive = false;
    p.mesh.parent?.remove(p.mesh);
    p.mesh.geometry.dispose();
    p.mat.dispose();
    if (p.local) p.local.dispose();
  }

  private clearFocus(): void {
    this.dropFocusPending();
    disposePatch(this.focus);
    this.focus = null;
    this.focusKey = '';
  }

  /** Titik tanah yang ditatap kamera, lalu satu tudung resolusi tinggi di
   *  sana. Clipmap dasar tetap tampil sampai tekstur fokus siap, jadi tidak
   *  ada kedipan atau lubang saat menoleh. */
  private updateFocus(): void {
    if (!this.active || !this.body) { this.clearFocus(); return; }
    if (surfaceSourceKey(this.body.key, this.body.name) !== 'earth') {
      if (this.focus) this.focus.mesh.visible = false;
      if (this.focusPending) this.dropFocusPending();
      return;
    }
    // fokus hanya berguna saat lensa sempit; pada fov lebar clipmap dasar
    // sudah lebih tajam daripada satu tudung fokus berukuran besar.
    if (this.fov > 30) {
      if (this.focus) this.focus.mesh.visible = false;
      if (this.focusPending) this.dropFocusPending();
      return;
    }
    // tunggu patch terdekat dulu agar fokus tidak berebut koneksi saat masuk
    if (!this.levels[0]?.local) {
      if (this.focus) this.focus.mesh.visible = false;
      return;
    }
    const body = this.body;
    const ctx = this.ctx;
    const R = body.radiusKm;
    const o = this._f1.copy(ctx.cameraState.pos).sub(body.absPos);
    const dir = ctx.camera.getWorldDirection(this._f2);
    const b = o.dot(dir);
    const c = o.lengthSq() - R * R;
    const disc = b * b - c;
    if (b > 0 || disc <= 0) {
      if (this.focus) this.focus.mesh.visible = false;
      if (this.focusPending) this.dropFocusPending();
      return;
    }
    const t = -b - Math.sqrt(disc);
    if (t <= 0.0001) {
      if (this.focus) this.focus.mesh.visible = false;
      return;
    }
    const tKm = t * body.realRadiusKm;
    this._f3.copy(dir).multiplyScalar(t).add(o);
    body.spin.getWorldQuaternion(this._q).invert();
    this._f3.applyQuaternion(this._q);
    const len = Math.max(1e-6, this._f3.length());
    const lat = Math.asin(clampf(this._f3.y / len, -1, 1)) / DEG;
    const phi = Math.atan2(this._f3.z, -this._f3.x);
    const lon = (((phi - Math.PI) / DEG + 540) % 360) - 180;
    const kmPerDeg = (Math.PI * body.realRadiusKm) / 180;
    const nearKm = this.patchSpan * kmPerDeg;
    // bila titik tatap sudah tercakup patch terdekat, tidak perlu patch baru
    if (tKm < nearKm * 0.6) {
      if (this.focus) this.focus.mesh.visible = false;
      return;
    }
    const halfH = tKm * Math.tan((this.fov * DEG) / 2);
    const spanKm = Math.max(0.2, halfH * 2 * 1.8);
    const spanLat = clampf(spanKm / kmPerDeg, 0.0008, 12);
    const spanLon = spanLat / Math.max(0.1, Math.cos(lat * DEG));
    if (spanLat > 8 || spanLat < 0.0009) {
      if (this.focus) this.focus.mesh.visible = false;
      return;
    }
    const key = `${lat.toFixed(4)}|${lon.toFixed(4)}|${spanLat.toFixed(4)}`;
    if (this.focus) {
      const dLat = Math.abs(lat - this.focus.lat);
      const dLon = Math.min(Math.abs(lon - this.focus.lon), 360 - Math.abs(lon - this.focus.lon));
      const spanRatio = spanLat / Math.max(1e-9, this.focus.spanLat);
      if (spanRatio > 0.72 && spanRatio < 1.4
        && dLat < this.focus.spanLat * 0.35 && dLon < this.focus.spanLon * 0.35) {
        this.focus.mesh.visible = true;
        return;
      }
    }
    if (this.focusPending) return;
    if (performance.now() < this.focusRetry) return;
    this.buildFocus(lat, lon, spanLat, spanLon, key);
  }

  private buildFocus(lat: number, lon: number, spanLat: number, spanLon: number, key: string): void {
    const body = this.body!;
    const radius = body.radiusKm * (1 + MAX_LEVELS * 4e-6);
    const geo = buildCapGeometry(lat, lon, spanLat, spanLon, radius, true);
    const mat = this.makeMaterial(0, spanLat, spanLon, lat, lon, 0.14);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 130;
    mesh.frustumCulled = false;
    mesh.visible = false;
    body.spin.add(mesh);
    const p: PatchLevel = {
      mesh, mat, index: 0, spanLat, spanLon, lat, lon,
      alive: true, local: null, deadline: performance.now() + 5200,
    };
    this.focusPending = p;
    const gen = ++this.focusGen;
    const hi = this.ctx.app.qualityTier === 'hi';
    loadPatchTexture({
      bodyKey: body.key,
      bodyName: body.name,
      radiusKm: body.realRadiusKm,
      lat, lon, spanLat, spanLon,
      size: hi ? 1536 : 1024,
      anisotropy: this.ctx.renderer.capabilities.getMaxAnisotropy(),
    }).then((res) => {
      if (!p.alive || gen !== this.focusGen || !this.active || res === null) {
        if (res) res.texture.dispose();
        if (p.alive) {
          p.alive = false;
          p.mesh.parent?.remove(p.mesh);
          p.mesh.geometry.dispose();
          p.mat.dispose();
        }
        if (this.focusPending === p) this.focusPending = null;
        if (res === null) this.focusRetry = performance.now() + 5000;
        return;
      }
      p.local = res.texture;
      p.mat.uniforms['uDay']!.value = res.texture;
      p.mat.uniforms['uUseLocal']!.value = 1;
      this.textureSource = res.source;
      p.mesh.visible = true;
      this.focusPending = null;
      this.focusKey = key;
      if (this.focus && this.focus !== p) disposePatch(this.focus);
      this.focus = p;
    }).catch(() => {
      if (p.alive) {
        p.alive = false;
        p.mesh.parent?.remove(p.mesh);
        p.mesh.geometry.dispose();
        p.mat.dispose();
      }
      if (this.focusPending === p) this.focusPending = null;
      this.focusRetry = performance.now() + 5000;
    });
  }

  /**
   * Rentang total (derajat) tiap tingkat clipmap. Tingkat 0 = paling tajam
   * di dekat kaki pengamat; tingkat terakhir = horizon penuh. Rasio 2,4x.
   * Tidak bergantung pada arah pandang agar tidak memicu muat ulang.
   */
  private targetSpans(): SpanTarget[] {
    const body = this.body!;
    const Rkm = Math.max(1, body.realRadiusKm);
    const key = surfaceSourceKey(body.key, body.name);
    const minSpan = key ? (MIN_DETAIL_SPAN[key] ?? 0.05) : 0.05;
    const kmPerDeg = (Math.PI * Rkm) / 180;
    const hKm = this.altFrac * Rkm;
    const horizonKm = Rkm * Math.sin(Math.acos(1 / (1 + this.altFrac)));
    const maxLat = Math.max(0.02, 2 * (89.5 - Math.abs(this.lat)));
    let farLat = Math.min(160, (2 * horizonKm * 1.12) / kmPerDeg, maxLat);
    farLat = Math.max(0.02, farLat);
    const cosLat = Math.max(0.02, Math.cos(this.lat * DEG));
    // tanpa citra detail, satu tudung global sudah cukup (hindari overdraw)
    if (!key) return [{ lat: farLat, lon: Math.min(360, farLat / cosLat) }];
    // pandangan dekat mengikuti luas tanah yang tampak di layar, bukan arah
    // pandang; roda zoom memperhalus patch secara bertahap.
    const halfFov = (Math.min(120, Math.max(0.6, this.fov)) * DEG) / 2;
    const viewKm = hKm * Math.tan(halfFov) * 2;
    let near = Math.max(minSpan, Math.min(hKm * 6, Math.max(0.3, viewKm * 1.15)) / kmPerDeg);
    // di ketinggian orbit tampilan didominasi globe; peta global lebih tajam
    if (hKm > Rkm * 0.05) near = farLat;
    near = Math.min(near, farLat);

    // tangga geometris: rasio maksimum ~3,3x agar setiap tingkat berguna
    const ratio = farLat / Math.max(1e-9, near);
    if (!Number.isFinite(ratio) || ratio <= 1.05) {
      return [{ lat: farLat, lon: Math.min(360, farLat / cosLat) }];
    }
    const count = Math.min(MAX_LEVELS, Math.ceil(Math.log(ratio) / Math.log(3.2)) + 1);
    const step = Math.pow(ratio, 1 / (count - 1));
    const spans: number[] = [];
    for (let i = 0; i < count; i++) spans.push(near * Math.pow(step, i));
    spans[count - 1] = farLat;
    return spans.map((lat) => ({ lat: Math.min(360 * cosLat, lat), lon: Math.min(360, lat / cosLat) }));
  }

  private ensurePatches(force: boolean): void {
    if (!this.active || !this.body) return;
    const targets = this.targetSpans();
    this.patchSpan = targets[0]?.lat ?? 0;
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i]!;
      this.ensureLevel(i, t.lat, t.lon, force);
    }
    for (let i = targets.length; i < this.levels.length; i++) {
      disposePatch(this.levels[i] ?? null);
      disposePatch(this.pending[i] ?? null);
      this.levels[i] = null;
      this.pending[i] = null;
    }
    while (this.levels.length > targets.length && !this.levels[this.levels.length - 1]) this.levels.pop();
    while (this.pending.length > targets.length && !this.pending[this.pending.length - 1]) this.pending.pop();
    this.syncOuterFlags(targets.length);
  }

  private ensureLevel(index: number, spanLat: number, spanLon: number, force: boolean): void {
    const cur = this.levels[index] ?? null;
    if (this.pending[index]) return;
    if (cur) {
      const spanRatio = spanLat / Math.max(cur.spanLat, 1e-6);
      let dLon = Math.abs(this.lon - cur.lon);
      if (dLon > 180) dLon = 360 - dLon;
      const moved = Math.abs(this.lat - cur.lat) > cur.spanLat * 0.22 || dLon > cur.spanLon * 0.22;
      if (!force && !moved && spanRatio > 0.78 && spanRatio < 1.28) return;
    }
    const p = this.buildLevel(index, spanLat, spanLon);
    if (!cur) {
      p.mesh.visible = true;
      this.levels[index] = p;
    } else {
      p.mesh.visible = false;
    }
    this.pending[index] = p;
    this.requestTexture(p);
  }

  private buildLevel(index: number, spanLat: number, spanLon: number): PatchLevel {
    const body = this.body!;
    // tiap tingkat sedikit lebih tinggi dari tingkat di luarnya: permukaan
    // tidak koplanar, sehingga tidak ada z-fighting berbentuk segitiga.
    const radius = body.radiusKm * (1 + (MAX_LEVELS - index) * 4e-6);
    const geo = buildCapGeometry(this.lat, this.lon, spanLat, spanLon, radius, index === 0);
    const mat = this.makeMaterial(index, spanLat, spanLon);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 120 - index;
    mesh.frustumCulled = false;
    mesh.visible = false;
    body.spin.add(mesh);
    return {
      mesh, mat, index, spanLat, spanLon, lat: this.lat, lon: this.lon,
      alive: true, local: null, deadline: performance.now() + 5200,
    };
  }

  private makeMaterial(
    index: number, spanLat: number, spanLon: number,
    lat = this.lat, lon = this.lon, fadeOverride = -1,
  ): THREE.ShaderMaterial {
    const body = this.body!;
    const day = body.material?.uniforms['uDay']?.value as THREE.Texture | undefined;
    const night = body.material?.uniforms['uNight']?.value as THREE.Texture | undefined;
    const normal = body.material?.uniforms['uNormal']?.value as THREE.Texture | undefined;
    const hasNormal = !!body.material?.uniforms['uHasNormal']
      && (body.material.uniforms['uHasNormal']!.value as number) > 0.5;
    const latMin = Math.max(-90, lat - spanLat / 2);
    const rep = new THREE.Vector2(spanLon / 360, Math.max(1e-5, spanLat / 180));
    const off = new THREE.Vector2((lon - spanLon / 2 + 180) / 360, (latMin + 90) / 180);
    const rocky = !body.def || (!body.def.atmo && body.name !== 'Titan');
    const hasTiles = !!surfaceSourceKey(body.key, body.name);
    const grain = rocky ? (hasTiles ? 0.05 : 0.1) : 0.008;
    const fade = fadeOverride >= 0 ? fadeOverride : index === 0 ? 0.11 : 0.08;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uDay: { value: day ?? null },
        uNight: { value: night ?? day ?? null },
        uNormal: { value: normal ?? day ?? null },
        uDayOff: { value: off },
        uDayRep: { value: rep },
        uSunPos: { value: this.ctx.sunRenderPos },
        uHazeColor: { value: new THREE.Color(0x000000) },
        uUseLocal: { value: 0 },
        uHasNight: { value: body.isEarth ? 1 : 0 },
        uHasNormal: { value: hasNormal && normal ? 1 : 0 },
        uNightStrength: { value: body.isEarth ? 1 : 0 },
        uHazeStrength: { value: 0 },
        uSpec: { value: body.def?.spec ?? 0.01 },
        uBump: { value: rocky ? 1.35 : 0.35 },
        uGrain: { value: grain },
        uGrainSeed: { value: Math.random() * 37 },
        // cahaya bintang/sinar bumi minimum agar sisi malam tidak hitam total
        uAmbient: { value: body.isEarth ? 0.035 : 0.28 },
        uRadius: { value: body.radiusKm },
        uEdgeFade: { value: fade },
      },
      vertexShader: SURFACE_VERT,
      fragmentShader: SURFACE_FRAG,
      transparent: true,
      depthWrite: false,
      // lapisan dalam digambar belakangan berdasarkan renderOrder; uji depth
      // terhadap lapisan luar yang hampir koplanar hanya menghasilkan garis
      // segitiga (z-fighting) di sudut pandang grazing.
      depthTest: false,
    });
    return mat;
  }

  /** Hanya tingkat terluar yang menulis depth dan tanpa pinggiran transparan;
   *  jumlah tingkat bisa berubah saat ketinggian berubah, jadi status ini
   *  disinkronkan setiap kali susunan clipmap berubah. */
  private syncOuterFlags(count: number): void {
    const apply = (p: PatchLevel | null, outer: boolean) => {
      if (!p) return;
      const mat = p.mat;
      if (outer) {
        if (mat.transparent || !mat.depthWrite || !mat.depthTest) {
          mat.transparent = false;
          mat.depthWrite = true;
          mat.depthTest = true;
          mat.uniforms['uEdgeFade']!.value = 0;
          mat.needsUpdate = true;
        }
      } else if (!mat.transparent || mat.depthWrite || mat.depthTest) {
        mat.transparent = true;
        mat.depthWrite = false;
        mat.depthTest = false;
        mat.uniforms['uEdgeFade']!.value = p.index === 0 ? 0.11 : 0.08;
        mat.needsUpdate = true;
      }
    };
    for (let i = 0; i < this.levels.length; i++) apply(this.levels[i] ?? null, i === count - 1);
    for (let i = 0; i < this.pending.length; i++) apply(this.pending[i] ?? null, i === count - 1);
  }

  private requestTexture(p: PatchLevel): void {
    const body = this.body;
    if (!body) return;
    if (!surfaceSourceKey(body.key, body.name)) {
      this.finalize(p, true);
      return;
    }
    this.queue.push(p);
    this.queue.sort((a, b) => a.index - b.index);
    this.pumpQueue(0);
  }

  private pumpQueue(delayMs: number): void {
    if (this.queueTimer) return;
    const run = () => {
      this.queueTimer = 0;
      while (this.inflight < 2 && this.queue.length) {
        const p = this.queue.shift()!;
        if (!p.alive || !this.active || !this.body) continue;
        const body = this.body;
        const hi = this.ctx.app.qualityTier === 'hi';
        const size = p.index === 0
          ? (hi ? 1536 : 1024)
          : p.index === 1
            ? (hi ? 1280 : 960)
            : p.index === 2
              ? (hi ? 1024 : 768)
              : (hi ? 1024 : 640);
        this.inflight++;
        this.loading = true;
        loadPatchTexture({
          bodyKey: body.key,
          bodyName: body.name,
          radiusKm: body.realRadiusKm,
          lat: p.lat,
          lon: p.lon,
          spanLat: p.spanLat,
          spanLon: p.spanLon,
          size,
          anisotropy: this.ctx.renderer.capabilities.getMaxAnisotropy(),
        }).then((res) => {
          if (!p.alive || !this.active || res === null) {
            if (res) res.texture.dispose();
            this.finalize(p, false);
            return;
          }
          p.local = res.texture;
          p.mat.uniforms['uDay']!.value = res.texture;
          p.mat.uniforms['uUseLocal']!.value = 1;
          this.textureSource = res.source;
          this.finalize(p, true);
        }).catch(() => {
          this.finalize(p, false);
        }).finally(() => {
          this.inflight = Math.max(0, this.inflight - 1);
          this.loading = this.inflight > 0 || this.queue.length > 0;
          this.pumpQueue(30);
        });
      }
      this.loading = this.inflight > 0 || this.queue.length > 0;
    };
    if (delayMs > 0) {
      this.queueTimer = window.setTimeout(run, delayMs);
    } else {
      run();
    }
  }

  private finalize(p: PatchLevel, ok: boolean): void {
    if (!p.alive) return;
    const i = p.index;
    if (this.pending[i] === p) this.pending[i] = null;
    const cur = this.levels[i];
    if (cur === p) {
      if (ok) p.mesh.visible = true;
      return;
    }
    if (!this.active) {
      disposePatch(p);
      return;
    }
    // tampilkan pengganti; patch lama baru dilepas setelah pengganti siap
    p.mesh.visible = true;
    this.levels[i] = p;
    if (cur && cur !== p) disposePatch(cur);
  }
}
