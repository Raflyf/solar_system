/**
 * Mode permukaan (POV) berbasis quadtree tile.
 *
 * Prinsip:
 * - Permukaan = kumpulan tile resmi (Esri World Imagery untuk Bumi, NASA
 *   Trek WMTS 2:1 untuk benda lain) yang dipilih menurut jarak dari kamera.
 *   Tidak ada alpha-fade dan tidak ada tingkat yang saling tumpang tindih:
 *   partisi tile selalu disjoint sehingga tidak ada kotak batas atau
 *   z-fighting.
 * - Pemilihan tile hanya bergantung pada posisi pengamat, ketinggian, dan
 *   fov — BUKAN arah pandang. Menoleh ke atas/bawah tidak memuat ulang apa pun.
 * - Sebuah node quadtree baru dipecah ke 4 anaknya setelah keempat anak siap;
 *   selama menunggu, node induk yang sudah ada tetap tampil. Tidak pernah ada
 *   lubang atau kedipan.
 * - Satu tudung fallback bertekstur peta global (sedikit di bawah radius
 *   tile) selalu ada di bawah segalanya: menutup celah T-junction, mengisi
 *   area saat tile pertama belum siap, dan menjadi satu-satunya permukaan
 *   untuk benda tanpa sumber tile.
 * - Bola planet utama disembunyikan selama POV; langit atmosfer diurus
 *   SurfaceSky; garis orbit, sabuk asteroid, dan rasi disembunyikan.
 */
import * as THREE from 'three';
import { DEG } from './astro';
import { clampf, type Ctx, type RuntimeBody } from './state';
import {
  loadTileTexture, mercatorLat, mercatorY, rootTiles, surfacePyramid,
  tileBounds, type LonLatBox, type TilePyramid,
} from './surfaceTiles';
import { SurfaceSky } from './surfaceSky';

const SURFACE_VERT = [
  '#include <common>',
  '#include <logdepthbuf_pars_vertex>',
  'varying vec2 vUv;',
  'varying vec3 vNormalW;',
  'varying vec3 vPosW;',
  'varying vec3 vPosL;',
  'varying vec3 vCenterW;',
  'void main() {',
  '  vUv = uv;',
  '  vPosL = position;',
  '  vNormalW = normalize(mat3(modelMatrix) * normal);',
  '  vec4 wp = modelMatrix * vec4(position, 1.0);',
  '  vPosW = wp.xyz;',
  '  vCenterW = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;',
  '  gl_Position = projectionMatrix * viewMatrix * wp;',
  '  #include <logdepthbuf_vertex>',
  '}',
].join('\n');

const SURFACE_FRAG = [
  '#include <common>',
  '#include <logdepthbuf_pars_fragment>',
  'uniform sampler2D uDay;',
  'uniform sampler2D uNormal;',
  'uniform sampler2D uGlobal;',
  'uniform vec2 uDayOff;',
  'uniform vec2 uDayRep;',
  'uniform float uGlobalMix;',
  'uniform vec3 uSunPos;',
  'uniform vec3 uHazeColor;',
  'uniform float uUseLocal;',
  'uniform float uHasNormal;',
  'uniform float uHazeStrength;',
  'uniform float uSpec;',
  'uniform float uBump;',
  'uniform float uGrain;',
  'uniform float uGrainSeed;',
  'uniform float uAmbient;',
  'uniform float uRadius;',
  'varying vec2 vUv;',
  'varying vec3 vNormalW;',
  'varying vec3 vPosW;',
  'varying vec3 vPosL;',
  'varying vec3 vCenterW;',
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
  '  vec3 pn = normalize(vPosL);',
  '  vec2 uvEq = vec2(',
  '    fract(atan(pn.z, -pn.x) * 0.1591549431),',
  '    0.5 + asin(clamp(pn.y, -1.0, 1.0)) * 0.3183098862);',
  // Batas cakrawala sejati bola: fragmen di sisi jauh lengkung (termasuk
  // segitiga chord tessellasi dan rok tile yang menjorok) dibuang agar
  // siluet halus dan tidak ada potongan tile mengambang di atas cakrawala.
  // Uji memakai radius permukaan (uRadius), bukan radius vertex, supaya rok
  // yang turun di bawah permukaan ikut terpotong di horizon yang sama.
  '  vec3 nW = normalize(vPosW - vCenterW);',
  '  vec3 pTop = vCenterW + nW * uRadius;',
  '  if (dot(nW, cameraPosition - pTop) <= 0.0) discard;',
  '  vec2 uv = uUseLocal > 0.5 ? vUv : vUv * uDayRep + uDayOff;',
  '  float camD = length(vPosW - cameraPosition);',
  '  vec3 albedo = texture2D(uDay, uv).rgb;',
  '  float globalMix = 0.0;',
  '  if (uGlobalMix > 0.001) {',
  // Citra tile pada zoom berbeda punya warna laut/atmosfer berbeda.
  // Campur ke peta global seiring jarak agar batas zoom tidak tampak
  // sebagai kotak persegi, tanpa menghilangkan detail dekat.
  '    globalMix = smoothstep(0.0025, 0.018, camD / max(uRadius, 1e-5)) * uGlobalMix;',
  '    albedo = mix(albedo, texture2D(uGlobal, uvEq).rgb, globalMix);',
  '  }',
  '  vec3 Ng = normalize(vNormalW);',
  '  vec3 N = Ng;',
  '  if (uHasNormal > 0.5) {',
  '    vec3 ref = abs(Ng.y) > 0.985 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);',
  '    vec3 T = normalize(cross(ref, Ng));',
  '    vec3 B = cross(Ng, T);',
  '    vec3 nm = texture2D(uNormal, uvEq).xyz * 2.0 - 1.0;',
  '    nm.xy *= uBump;',
  '    N = normalize(T * nm.x + B * nm.y + Ng * max(nm.z, 0.35));',
  '  }',
  '  // butir halus dekat kamera: menutupi pembesaran tekstur sumber terbatas',
  '  float nearFade = 1.0 - smoothstep(0.0035, 0.012, camD / max(uRadius, 1e-5));',
  '  float grainEdge = smoothstep(0.0, 0.06, min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y)));',
  '  if (uGrain > 0.0 && nearFade > 0.01 && grainEdge > 0.0) {',
  '    vec3 gp = vec3(vUv * 640.0, uGrainSeed);',
  '    float g = vnoise(gp) * 0.55 + vnoise(gp * 2.63 + 9.7) * 0.45 - 0.5;',
  '    albedo *= 1.0 + g * uGrain * nearFade * grainEdge * 1.8;',
  '  }',
  '  vec3 L = normalize(uSunPos - vPosW);',
  '  vec3 V = normalize(cameraPosition - vPosW);',
  '  float ndl = dot(N, L);',
  '  float dayF = smoothstep(-0.10, 0.30, ndl);',
  '  vec3 lit = albedo * (uAmbient + 1.03 * pow(clamp(ndl, 0.0, 1.0), 0.82));',
  '  vec3 H = normalize(L + V);',
  '  float oceanMask = clamp((albedo.b - albedo.r) * 4.0, 0.0, 1.0);',
  '  float spec = pow(max(dot(N, H), 0.0), 96.0) * uSpec * oceanMask * dayF;',
  '  float term = exp(-pow(ndl * 3.2, 2.0));',
  '  vec3 sunset = vec3(1.0, 0.46, 0.20) * term * 0.075 * (0.35 + albedo);',
  '  vec3 col = lit + vec3(spec) + sunset;',
  '  float fog = 1.0 - exp(-uHazeStrength * uHazeStrength * camD * camD);',
  '  col = mix(col, uHazeColor, clamp(fog, 0.0, 1.0));',
  '  gl_FragColor = vec4(col, 1.0);',
  '  #include <colorspace_fragment>',
  '}',
].join('\n');

/** Ketinggian awal (km) yang disesuaikan dengan resolusi citra sumber.
 *  Sumber beresolusi rendah (Mars/Moon/Venus/Titan) dimulai lebih tinggi
 *  agar tidak tampak sebagai pembesaran tekstur yang ekstrem. */
const INITIAL_ALT_KM: Record<string, number> = {
  earth: 2.5, moon: 25, bulan: 25, mars: 60, mercury: 40, venus: 150,
  jupiter: 5000, saturn: 5000, uranus: 3000, neptune: 3000,
  io: 80, europa: 120, ganymede: 200, callisto: 200, titan: 250,
  rhea: 100, iapetus: 150, titania: 200, triton: 200,
  phobos: 4, deimos: 8,
};

/** Tebal efektif atmosfer (km) untuk memudarkan kabut dan langit saat
 *  pengamat naik. Titan tetap berkabut pada 60 km, sedangkan raksasa gas
 *  sudah bersih pada ketinggian orbit awalnya. */
const ATMO_TOP_KM: Record<string, number> = {
  earth: 110, venus: 250, mars: 90, titan: 600,
  jupiter: 1800, saturn: 1800, uranus: 1100, neptune: 1100,
};

/** Pengali kekuatan kabut (Titan tetap berkabut tetapi tetap terbaca). */
const HAZE_SCALE: Record<string, number> = { titan: 0.55, venus: 1.15 };

/** Kunci satelit berbentuk `induk:Nama` (mis. `saturn:Titan`). */
const shortKey = (key: string): string => {
  const i = key.indexOf(':');
  return (i >= 0 ? key.slice(i + 1) : key).toLowerCase();
};

const MAX_INFLIGHT = 16;
const TILE_CACHE_MAX = 320;
const TILE_CACHE_KEEP = 220;
/** Radius tudung fallback sedikit di bawah tile agar tidak z-fight dan
 *  tetap menutup celah di bawah lengkungan tessellasi tile. */
const FALLBACK_SINK = 2.5e-5;
/** Rok (skirt) keliling tile sebagai fraksi radius; menutup celah T-junction. */
const SKIRT_DROP = 1.2e-4;

interface TileEntry {
  key: string;
  z: number;
  x: number;
  y: number;
  state: 'idle' | 'queued' | 'loading' | 'done' | 'failed';
  /** Cap rencana terakhir yang membutuhkan tile ini (0 = tidak pernah). */
  wanted: number;
  inView: boolean;
  dist: number;
  retryAt: number;
  placeholder: boolean;
  texture: THREE.Texture | null;
  mesh: THREE.Mesh | null;
  mat: THREE.ShaderMaterial | null;
  visible: boolean;
  used: number;
}

function disposeEntry(e: TileEntry | null | undefined): void {
  if (!e) return;
  if (e.mesh) {
    e.mesh.parent?.remove(e.mesh);
    e.mesh.geometry.dispose();
    e.mesh = null;
  }
  if (e.mat) { e.mat.dispose(); e.mat = null; }
  if (e.texture) { e.texture.dispose(); e.texture = null; }
  e.visible = false;
  e.state = 'failed';
}

/** Posisi + normal radial pada bola radius `r` dari lat/lon ekuirektangular. */
function sphereVertex(lat: number, lon: number, r: number, out: Float32Array): void {
  const theta = (90 - lat) * DEG;
  const st = Math.sin(theta);
  const ct = Math.cos(theta);
  const phi = Math.PI + lon * DEG;
  const x = -Math.cos(phi) * st;
  const z = Math.sin(phi) * st;
  out[0] = x * r;
  out[1] = ct * r;
  out[2] = z * r;
  out[3] = x;
  out[4] = ct;
  out[5] = z;
}

/** Arah unit lokal (ruang spin benda) untuk lat/lon. */
function sphereDir(lat: number, lon: number, out: THREE.Vector3): THREE.Vector3 {
  const latR = lat * DEG;
  const c = Math.cos(latR);
  const phi = Math.PI + lon * DEG;
  return out.set(-Math.cos(phi) * c, Math.sin(latR), Math.sin(phi) * c);
}

/**
 * Grid patch (segX+1)x(segY+1) dengan rok keliling yang turun ke radius
 * `r - skirtDrop`. `place(u, v, rad, out)` menulis posisi+normal ke out[0..5].
 * Rok menutup celah T-junction di perbatasan dua tingkat zoom.
 */
function buildPatch(
  segX: number, segY: number, r: number, skirtDrop: number,
  place: (u: number, v: number, rad: number, out: Float32Array) => void,
): THREE.BufferGeometry {
  const cols = segX + 1;
  const rows = segY + 1;
  const base = cols * rows;
  const perimCount = 2 * (segX + segY);
  const positions = new Float32Array((base + perimCount) * 3);
  const normals = new Float32Array((base + perimCount) * 3);
  const uvs = new Float32Array((base + perimCount) * 2);
  const tmp = new Float32Array(6);
  for (let j = 0; j < rows; j++) {
    const v = j / segY;
    for (let i = 0; i < cols; i++) {
      const u = i / segX;
      const k = j * cols + i;
      place(u, v, r, tmp);
      positions[k * 3] = tmp[0]!;
      positions[k * 3 + 1] = tmp[1]!;
      positions[k * 3 + 2] = tmp[2]!;
      normals[k * 3] = tmp[3]!;
      normals[k * 3 + 1] = tmp[4]!;
      normals[k * 3 + 2] = tmp[5]!;
      uvs[k * 2] = u;
      uvs[k * 2 + 1] = v;
    }
  }
  // Perimeter CCW dilihat dari luar: selatan -> timur -> utara -> barat.
  const perim: number[] = [];
  const pu: number[] = [];
  const pv: number[] = [];
  for (let i = 0; i <= segX; i++) { perim.push(i); pu.push(i / segX); pv.push(0); }
  for (let j = 1; j <= segY; j++) { perim.push(j * cols + segX); pu.push(1); pv.push(j / segY); }
  for (let i = segX - 1; i >= 0; i--) { perim.push(segY * cols + i); pu.push(i / segX); pv.push(1); }
  for (let j = segY - 1; j >= 1; j--) { perim.push(j * cols); pu.push(0); pv.push(j / segY); }
  const bottomStart = base;
  if (skirtDrop > 0) {
    for (let k = 0; k < perimCount; k++) {
      const idx = bottomStart + k;
      place(pu[k]!, pv[k]!, r - skirtDrop, tmp);
      positions[idx * 3] = tmp[0]!;
      positions[idx * 3 + 1] = tmp[1]!;
      positions[idx * 3 + 2] = tmp[2]!;
      normals[idx * 3] = tmp[3]!;
      normals[idx * 3 + 1] = tmp[4]!;
      normals[idx * 3 + 2] = tmp[5]!;
      uvs[idx * 2] = pu[k]!;
      uvs[idx * 2 + 1] = pv[k]!;
    }
  }
  const indices = new Uint32Array(segX * segY * 6 + (skirtDrop > 0 ? perimCount * 6 : 0));
  let q = 0;
  for (let j = 0; j < segY; j++) {
    for (let i = 0; i < segX; i++) {
      const a = j * cols + i;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices[q++] = a; indices[q++] = b; indices[q++] = c;
      indices[q++] = b; indices[q++] = d; indices[q++] = c;
    }
  }
  if (skirtDrop > 0) {
    for (let k = 0; k < perimCount; k++) {
      const kn = (k + 1) % perimCount;
      const topK = perim[k]!;
      const topN = perim[kn]!;
      const botK = bottomStart + k;
      const botN = bottomStart + kn;
      indices[q++] = topK; indices[q++] = botK; indices[q++] = topN;
      indices[q++] = topN; indices[q++] = botK; indices[q++] = botN;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), r);
  return geo;
}

/**
 * Geometri tile dengan UV mengikuti proyeksi sumber:
 * - Mercator: langkah lintang mengikuti Mercator sehingga citra tidak
 *   terdistorsi di dalam tile.
 * - Grid 2:1 Trek: langkah lintang linear, tile persegi dalam derajat.
 * Kerapatan segmen <= 0.75° agar chord tetap menempel bola.
 */
function buildTileGeometry(p: TilePyramid, z: number, x: number, y: number, radius: number): THREE.BufferGeometry | null {
  const b = tileBounds(p, z, x, y);
  if (!b) return null;
  const lonDeg = b.lonMax - b.lonMin;
  const latDeg = b.latMax - b.latMin;
  const merc = p.kind === 'merc';
  // Segmen per tile dibulatkan ke pangkat dua dan dihitung dari rentang
  // tile, sehingga anak (setengah rentang) selalu memakai tepat separuh
  // segmen induk: titik tepinya berimpit (tanpa T-junction) tetapi tile
  // zoom dalam tetap ringan (2x2), bukan 32x32.
  const span = merc
    ? Math.max(lonDeg / 360, Math.abs(mercatorY(b.latMax) - mercatorY(b.latMin)))
    : Math.max(lonDeg, latDeg) / 360;
  const segX = Math.max(2, Math.min(64, 2 ** Math.ceil(Math.log2(Math.max(1e-6, span / (1.5 / 360))))));
  const segY = segX;
  const yTop = merc ? mercatorY(b.latMax) : 0;
  const yBot = merc ? mercatorY(b.latMin) : 0;
  return buildPatch(segX, segY, radius, radius * SKIRT_DROP, (u, v, rad, out) => {
    // v = 0 di selatan (bawah gambar), 1 di utara
    const lat = merc ? mercatorLat(yBot * (1 - v) + yTop * v) : b.latMin + latDeg * v;
    sphereVertex(lat, b.lonMin + lonDeg * u, rad, out);
  });
}

/** Bola/pita lintang 360° untuk tudung fallback peta global. */
function buildBandGeometry(
  latMin: number, latMax: number, radius: number, segX = 256, segY = 0,
): THREE.BufferGeometry {
  const sx = Math.max(8, segX);
  const sy = segY > 0 ? Math.max(3, segY) : Math.max(6, Math.min(48, Math.ceil((latMax - latMin) / 1.0)));
  const latDeg = latMax - latMin;
  return buildPatch(sx, sy, radius, 0, (u, v, rad, out) => {
    sphereVertex(latMin + latDeg * v, -180 + 360 * u, rad, out);
  });
}

/** Mode permukaan: state + quadtree tile + langit atmosfer. */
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

  private pyramid: TilePyramid | null = null;
  private tiles = new Map<string, TileEntry>();
  private queue: TileEntry[] = [];
  private inflight = 0;
  private stamp = 0;
  private dirty = true;
  private lastTreeAt = 0;
  private gen = 0;
  private fallback: {
    mesh: THREE.Mesh; mat: THREE.ShaderMaterial;
  } | null = null;
  private lastAlt = -1;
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
  private _v7 = new THREE.Vector3();
  private _m4 = new THREE.Matrix4();
  private _m5 = new THREE.Matrix4();
  private _frustum = new THREE.Frustum();
  private _sphere = new THREE.Sphere();
  private lastViewSig = '';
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
    this.pyramid = surfacePyramid(body.key, body.name);
    this.resetSurface();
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
    this.ensureSurface(true);
    this.update(0);
    // Badan tanpa citra detail (gas giant) tidak punya "tempat" nyata;
    // bila titik masuk kebetulan di sisi malam, pindahkan pengamat ke sisi
    // siang agar pita awan langsung terlihat, bukan layar gelap.
    if (!this.pyramid && this.sunAltDeg < 8) {
      body.spin.getWorldQuaternion(this._q);
      this._v4.copy(this.sunDir).applyQuaternion(this._q.invert());
      const phi = Math.atan2(this._v4.z, -this._v4.x);
      this.lon = (((phi - Math.PI) / DEG + 25 + 540) % 360) - 180;
      this.ensureSurface(true);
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
    const hasTiles = !!surfacePyramid(body.key, body.name);
    return hasTiles ? base : Math.max(base, body.realRadiusKm * 0.012);
  }

  exit(): RuntimeBody | null {
    if (!this.active) return null;
    const ctx = this.ctx;
    const body = this.body;
    this.active = false;
    this.gen++;
    this.resetSurface();
    this.pyramid = null;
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

  /** Paksa muat ulang semua tile (dipakai setelah ganti kualitas). */
  refreshTextures(): void {
    if (!this.active) return;
    this.resetSurface();
    this.dirty = true;
    this.lastTreeAt = 0;
  }

  private resetSurface(): void {
    this.gen++;
    for (const e of this.tiles.values()) disposeEntry(e);
    this.tiles.clear();
    this.queue = [];
    this.inflight = 0;
    this.stamp++;
    if (this.fallback) {
      const m = this.fallback.mesh;
      m.parent?.remove(m);
      m.geometry.dispose();
      this.fallback.mat.dispose();
      this.fallback = null;
    }
    this.loading = false;
    this.dirty = true;
    this.lastViewSig = '';
  }

  update(dt: number): void {
    if (!this.active || !this.body) return;
    const ctx = this.ctx;
    const body = this.body;
    const cs = ctx.cameraState;
    const keys = ctx.keys;

    // Nilai dari input/debug tidak boleh membuat basis kamera NaN.
    if (!Number.isFinite(this.lat)) this.lat = 0;
    if (!Number.isFinite(this.lon)) this.lon = 0;
    if (!Number.isFinite(this.altFrac)) this.altFrac = 0.0004;
    if (!Number.isFinite(this.fov)) this.fov = 55;
    if (!Number.isFinite(this.az)) this.az = 0;
    if (!Number.isFinite(this.el)) this.el = -0.06;
    this.lat = clampf(this.lat, -85, 85);
    this.lon = ((this.lon + 540) % 360) - 180;
    this.altFrac = Math.max(1e-6, this.altFrac);
    this.fov = clampf(this.fov, 0.05, 70);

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
      // Laju sudut permukaan naik bersama ketinggian: dekat tanah tetap
      // terasa lambat, di orbit cepat. Satuan langsung derajat/detik.
      const degPerSec = (0.25 + this.altFrac * 6.0)
        * (keys['ShiftLeft'] || keys['ShiftRight'] ? 6 : 1);
      const perSec = degPerSec;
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

    const nearWanted = Math.max(1e-7, this.altFrac * body.radiusKm * 0.02);
    if (Math.abs(ctx.camera.near - nearWanted) > nearWanted * 0.4) {
      ctx.camera.near = nearWanted;
      ctx.camera.updateProjectionMatrix();
    }

    this.ensureSurface(false);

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
      ? Math.min(4000, (2.35 * (HAZE_SCALE[shortKey(body.key)] ?? 1)) / Math.max(1e-5, horizonUnits)) * airDensity
      : 0;
    const applyFog = (mat: THREE.ShaderMaterial | null | undefined) => {
      if (!mat?.uniforms['uHazeStrength']) return;
      mat.uniforms['uHazeStrength']!.value = hazeK;
      (mat.uniforms['uHazeColor']!.value as THREE.Color).copy(this._cHaze);
    };
    applyFog(body.material);
    applyFog(this.fallback?.mat);
    for (const e of this.tiles.values()) if (e.visible) applyFog(e.mat);
    this.patch = this.fallback?.mesh ?? null;
  }

  /* ------------------------------------------------------------------ */
  /*  Material & fallback cap                                            */
  /* ------------------------------------------------------------------ */

  private makeMaterial(tex: THREE.Texture | null, local: boolean): THREE.ShaderMaterial {
    const body = this.body!;
    const bm = body.material;
    const globalDay = bm?.uniforms['uDay']?.value as THREE.Texture | undefined;
    const normal = bm?.uniforms['uNormal']?.value as THREE.Texture | undefined;
    const hasNormal = !!bm?.uniforms['uHasNormal']
      && (bm.uniforms['uHasNormal']!.value as number) > 0.5;
    const rocky = !body.def || (!body.def.atmo && body.name !== 'Titan');
    const hasTiles = !!this.pyramid;
    const grain = (rocky ? 0.05 : 0.008) * (hasTiles ? 0.7 : 1);
    return new THREE.ShaderMaterial({
      uniforms: {
        uDay: { value: tex ?? globalDay ?? null },
        uNormal: { value: normal ?? globalDay ?? null },
        uGlobal: { value: globalDay ?? null },
        uDayOff: { value: new THREE.Vector2(0, 0) },
        uDayRep: { value: new THREE.Vector2(1, 1) },
        // Tile detail memudar ke peta global saat jauh, sehingga batas
        // ubin antar zoom tidak tampak sebagai kotak berwarna berbeda.
        uGlobalMix: { value: tex && globalDay && tex !== globalDay ? 1 : 0 },
        uSunPos: { value: this.ctx.sunRenderPos },
        uHazeColor: { value: new THREE.Color(0x000000) },
        uUseLocal: { value: local ? 1 : 0 },
        uHasNormal: { value: hasNormal && normal ? 1 : 0 },
        uHazeStrength: { value: 0 },
        uSpec: { value: body.def?.spec ?? 0.01 },
        uBump: { value: rocky ? 1.35 : 0.35 },
        uGrain: { value: grain },
        uGrainSeed: { value: Math.random() * 37 },
        // sisi malam tetap terlihat samar (tanpa tekstur lampu kota global
        // yang akan tampak sebagai blok raksasa saat diperbesar di POV)
        uAmbient: { value: body.isEarth ? 0.08 : 0.28 },
        uRadius: { value: body.radiusKm },
      },
      vertexShader: SURFACE_VERT,
      fragmentShader: SURFACE_FRAG,
      transparent: false,
      depthWrite: true,
      depthTest: true,
    });
  }

  /** Bola peta global untuk benda tanpa sumber tile. Benda bertile tidak
   *  memakai bola ini: setiap tile punya mesh placeholder bertekstur peta
   *  global sampai tekstur aslinya siap, sehingga tidak pernah ada lubang
   *  dan tidak ada bola bawah yang menutupi tile di ketinggian rendah. */
  private updateFallback(): void {
    const body = this.body;
    if (!body) return;
    if (this.fallback) return;
    if (this.pyramid) return;
    const geo = buildBandGeometry(
      -90, 90, body.radiusKm * (1 - FALLBACK_SINK), 320, 160,
    );
    const mat = this.makeMaterial(null, false);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -12;
    body.spin.add(mesh);
    this.fallback = { mesh, mat };
    this.patchSpan = 180;
  }

  /* ------------------------------------------------------------------ */
  /*  Quadtree tile                                                      */
  /* ------------------------------------------------------------------ */

  private ensureSurface(force: boolean): void {
    if (!this.active || !this.body) return;
    this.updateFallback();
    if (!this.pyramid) {
      this.patch = this.fallback?.mesh ?? null;
      return;
    }
    const now = performance.now();
    const sig = `${this.az.toFixed(3)}|${this.el.toFixed(3)}|${this.fov.toFixed(2)}|${this.lat.toFixed(4)}|${this.lon.toFixed(4)}|${this.altFrac.toFixed(6)}`;
    if (!force) {
      // Jangan lebih dari ~14 Hz; perubahan arah/fov memicu rencana baru
      // setelah 70 ms, sedang kondisi diam dicek ulang tiap 220 ms.
      if (now - this.lastTreeAt < 70) return;
      const changed = sig !== this.lastViewSig;
      if (!this.dirty && !changed && now - this.lastTreeAt < 220) return;
    }
    this.lastViewSig = sig;
    this.lastTreeAt = now;
    this.dirty = false;
    this.refreshTree(now);
  }

  private keyOf(z: number, x: number, y: number): string {
    return `${z}/${x}/${y}`;
  }

  private ensureEntry(z: number, x: number, y: number): TileEntry {
    const key = this.keyOf(z, x, y);
    let e = this.tiles.get(key);
    if (!e) {
      e = {
        key, z, x, y, state: 'idle', wanted: 0, inView: false, dist: 0, retryAt: 0, placeholder: false,
        texture: null, mesh: null, mat: null, visible: false, used: 0,
      };
      this.tiles.set(key, e);
    }
    return e;
  }

  private refreshTree(now: number): void {
    const p = this.pyramid!;
    const body = this.body!;
    const ctx = this.ctx;
    const cam = ctx.camera;
    const stamp = ++this.stamp;
    const R = Math.max(1, body.realRadiusKm);
    const Rw = Math.max(1e-5, body.radiusKm);
    const h = Math.max(0.0005, this.altFrac * R);
    const Rc = R + h;
    const horizon = Math.acos(clampf(R / Rc, -1, 1)); // rad
    const capRad = Math.min(Math.PI * 0.495, horizon * 1.02 + 0.004);
    const lat0 = this.lat;
    const lon0 = this.lon;
    const H = ctx.renderer.domElement.height || 720;
    const fovRad = Math.max(0.05, this.fov) * DEG;
    const pixRad = fovRad / H;
    const aniso = ctx.renderer.capabilities.getMaxAnisotropy();
    const kmPerDeg = (Math.PI * R) / 180;
    const BIAS = 1.35;
    const marginRad = 0;

    // Frustum dunia (kamera di origin, worldGroup digeser -cs.pos).
    cam.updateMatrixWorld(true);
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    this._m5.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._m5);
    // Transformasi spin terbaru untuk uji bola tile di dunia.
    body.spin.updateWorldMatrix(true, false);

    const gc = (la1: number, lo1: number, la2: number, lo2: number): number => {
      const p1 = la1 * DEG, p2 = la2 * DEG;
      const dp = p2 - p1;
      const dl = (lo2 - lo1) * DEG;
      const s = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
      return 2 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, s))));
    };

    const nearestAngle = (b: LonLatBox): number => {
      const la = clampf(lat0, b.latMin, b.latMax);
      let lo = lon0;
      if (lon0 < b.lonMin || lon0 > b.lonMax) {
        let best = Infinity;
        for (let k = -1; k <= 1; k++) {
          const l = clampf(lon0, b.lonMin + k * 360, b.lonMax + k * 360);
          const d = Math.abs(l - lon0);
          if (d < best) { best = d; lo = l; }
        }
      }
      return gc(lat0, lon0, la, lo);
    };

    const centerAngle = (b: LonLatBox): number =>
      gc(lat0, lon0, (b.latMin + b.latMax) * 0.5, (b.lonMin + b.lonMax) * 0.5);

    const rangeKm = (a: number): number =>
      Math.sqrt(Math.max(0, Rc * Rc + R * R - 2 * Rc * R * Math.cos(a)));

    // `aRef` = sudut pusat acuan; faktor cosI (kemiringan permukaan terhadap
    // garis pandang) melebarkan texel yang boleh dipakai di dekat horizon.
    // Faktor ini murni geometri posisi/ketinggian, bukan arah pandang.
    const needZoom = (b: LonLatBox, aRef: number): number => {
      const d = rangeKm(aRef);
      // Akar cosI: kompromi antara ketajaman lintas-pandang dan jumlah tile.
      // Kuadrat penuh terlalu buram; tanpa faktor ini tile horizon meledak.
      const cosI = Math.sqrt(clampf((Rc * Math.cos(aRef) - R) / Math.max(1e-9, d), 0.05, 1));
      const maxTexel = Math.max(1e-4, (d * pixRad * BIAS) / cosI);
      if (p.kind === 'merc') {
        const cosC = Math.max(0.05, Math.cos(((b.latMin + b.latMax) * 0.5) * DEG));
        const v = Math.log2((360 * kmPerDeg * cosC) / (256 * maxTexel));
        return Math.max(0, Math.min(p.maxZoom, Math.ceil(v)));
      }
      const v = Math.log2((180 * kmPerDeg) / (256 * maxTexel));
      return Math.max(0, Math.min(p.maxZoom, Math.ceil(v)));
    };

    // Uji bola pembatas tile terhadap frustum kamera (dunia).
    const tileHit = (b: LonLatBox): boolean => {
      const cLat = (b.latMin + b.latMax) * 0.5;
      const cLon = (b.lonMin + b.lonMax) * 0.5;
      let half = 0;
      if (b.lonMax - b.lonMin >= 179.9) {
        // Tile akar Mercator melingkupi 360° bujur.
        half = Math.PI;
      } else {
        half = Math.max(
          gc(cLat, cLon, b.latMin, b.lonMin),
          gc(cLat, cLon, b.latMin, b.lonMax),
          gc(cLat, cLon, b.latMax, b.lonMin),
          gc(cLat, cLon, b.latMax, b.lonMax),
        );
      }
      // Radius bola = 1.25x setengah diagonal: padding relatif terhadap
      // ukuran tile sendiri, bukan margin sudut tetap yang membengkak di
      // zoom dalam.
      const ang = Math.min(Math.PI, half * 1.25 + marginRad);
      this._sphere.radius = 2 * Rw * Math.sin(ang * 0.5);
      sphereDir(cLat, cLon, this._v7).multiplyScalar(Rw).applyMatrix4(body.spin.matrixWorld);
      this._sphere.center.copy(this._v7);
      return this._frustum.intersectsSphere(this._sphere);
    };

    // Fase 1 (rencana): hanya subtree yang memotong frustum yang ditelusuri;
    // setiap quad yang dipecah meminta keempat anaknya agar partisi selalu
    // lengkap (tidak ada pecahan sebagian). Penentuan zoom murni geometri:
    // posisi, ketinggian, fov — bukan arah pandang.
    const visit = (z: number, x: number, y: number): void => {
      const b = tileBounds(p, z, x, y);
      if (!b) return;
      const near = nearestAngle(b);
      if (near > capRad) return;
      if (!tileHit(b)) return;
      const e = this.ensureEntry(z, x, y);
      e.wanted = stamp;
      e.inView = true;
      e.dist = rangeKm(Math.max(0, centerAngle(b)));
      if (!e.texture) this.requestTile(e, now);
      // Jarak acuan = tepi terdekat tile. Tile besar bisa memuat area dekat
      // pengamat sementara pusatnya jauh; memakai pusat membuat tepi dekat
      // itu tetap kasar dan tampak sebagai kotak batas.
      const nz = z < p.maxZoom ? needZoom(b, near) : z;
      if (z >= nz) return;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const kz = z + 1;
          const kx = x * 2 + dx;
          const ky = y * 2 + dy;
          const kb = tileBounds(p, kz, kx, ky);
          if (!kb) continue;
          const ke = this.ensureEntry(kz, kx, ky);
          ke.wanted = stamp;
          if (!ke.texture) this.requestTile(ke, now);
          if (nearestAngle(kb) <= capRad && tileHit(kb)) {
            visit(kz, kx, ky);
          } else {
            ke.inView = false;
            ke.dist = rangeKm(Math.max(0, centerAngle(kb)));
          }
        }
      }
    };
    for (const r of rootTiles(p)) visit(0, r.x, r.y);

    // Fase 2 (render): partisi disjoint. Node dipecah ke 4 anak hanya bila
    // zoom geometri menuntut lebih detail DAN keempat anak sudah bertekstur;
    // bila belum, node induk yang tampil. Keputusan tidak bergantung arah
    // pandang sehingga menoleh tidak pernah menukar tekstur.
    const rendered: TileEntry[] = [];
    const active = new Set<string>();
    const descend = (e: TileEntry, b: LonLatBox): void => {
      active.add(e.key);
      if (e.z < p.maxZoom) {
        const near = nearestAngle(b);
        if (near <= capRad) {
          const nz = needZoom(b, near);
          if (e.z < nz) {
            const kids: TileEntry[] = [];
            let ready = true;
            for (let dy = 0; dy < 2 && ready; dy++) {
              for (let dx = 0; dx < 2; dx++) {
                const k = this.tiles.get(this.keyOf(e.z + 1, e.x * 2 + dx, e.y * 2 + dy));
                // Pecah hanya setelah mesh keempat anak siap (dibuat saat
                // teksturnya tiba); tidak ada pembangunan mesh beruntun di
                // momen perpecahan.
                if (!k || !k.mesh) { ready = false; break; }
                kids.push(k);
              }
            }
            if (ready) {
              for (const k of kids) {
                const kb = tileBounds(p, k.z, k.x, k.y);
                if (kb) descend(k, kb);
              }
              return;
            }
          }
        }
      }
      this.ensureTileMesh(e);
      if (e.mesh) rendered.push(e);
    };
    for (const r of rootTiles(p)) {
      const e = this.tiles.get(this.keyOf(0, r.x, r.y));
      if (!e) continue;
      const b = tileBounds(p, 0, r.x, r.y);
      if (b) descend(e, b);
    }

    // Tampilkan partisi disjoint yang dihasilkan; sisanya disembunyikan.
    const vis = new Set<TileEntry>(rendered);
    for (const e of this.tiles.values()) {
      const want = vis.has(e) && !!e.mesh;
      if (e.visible !== want) {
        e.visible = want;
        if (e.mesh) e.mesh.visible = want;
      }
      if (want) e.used = now;
    }

    // Buang antrean yang tidak lagi diinginkan lalu jadwalkan pemuatan.
    for (const q of this.queue) {
      if (q.state === 'queued' && q.wanted !== stamp) q.state = 'idle';
    }
    this.queue = this.queue.filter((q) => q.state === 'queued' && q.wanted === stamp);
    this.pump(aniso, now);

    // Eviksi LRU bila cache membengkak; seluruh pohon yang sedang dirender
    // (termasuk node antara) dan tile tampil tidak pernah dibuang.
    if (this.tiles.size > TILE_CACHE_MAX) {
      const victims = [...this.tiles.values()]
        .filter((e) => !active.has(e.key) && !e.visible && e.wanted !== stamp
          && e.state !== 'loading' && e.state !== 'queued')
        .sort((a, b) => a.used - b.used);
      for (const v of victims) {
        if (this.tiles.size <= TILE_CACHE_KEEP) break;
        disposeEntry(v);
        this.tiles.delete(v.key);
      }
    }
  }

  private requestTile(e: TileEntry, now: number): void {
    if (e.state === 'done' || e.state === 'loading' || e.state === 'queued') return;
    if (e.state === 'failed' && now < e.retryAt) return;
    e.state = 'queued';
    this.queue.push(e);
  }

  private pump(aniso: number, now: number): void {
    while (this.inflight < MAX_INFLIGHT) {
      let best = -1;
      let bestScore = Infinity;
      for (let i = 0; i < this.queue.length; i++) {
        const e = this.queue[i]!;
        if (e.state !== 'queued' || e.wanted !== this.stamp) continue;
        // Zoom kasar dulu agar seluruh permukaan cepat bertekstur nyata
        // (bukan peta global), lalu naik ke zoom detail; di dalam satu
        // tingkat, tile di frustum dan terdekat kamera didahulukan.
        const score = e.z * 1e6 + (e.inView ? 0 : 1e7) + e.dist;
        if (score < bestScore) { bestScore = score; best = i; }
      }
      if (best < 0) break;
      const e = this.queue.splice(best, 1)[0]!;
      this.startLoad(e, aniso, now);
    }
    for (const q of this.queue) if (q.state === 'queued' && q.wanted !== this.stamp) q.state = 'idle';
    this.queue = this.queue.filter((q) => q.state === 'queued');
    this.loading = this.inflight > 0 || this.queue.length > 0;
  }

  private startLoad(e: TileEntry, aniso: number, now: number): void {
    const p = this.pyramid!;
    e.state = 'loading';
    this.inflight++;
    const gen = this.gen;
    loadTileTexture(p, e.z, e.x, e.y, aniso).then((res) => {
      if (gen !== this.gen || !this.active) {
        res.tex?.dispose();
        return;
      }
      if (res.tex) {
        e.texture = res.tex;
        e.state = 'done';
        e.used = now;
        this.buildTileMesh(e);
        this.textureSource = p.label;
      } else {
        e.state = 'failed';
        e.placeholder = res.placeholder;
        e.retryAt = performance.now() + (res.placeholder ? 1e12 : 12000);
      }
    }).catch(() => {
      if (gen !== this.gen) return;
      e.state = 'failed';
      e.retryAt = performance.now() + 12000;
    }).finally(() => {
      if (gen !== this.gen) return;
      this.inflight = Math.max(0, this.inflight - 1);
      this.dirty = true;
      this.loading = this.inflight > 0 || this.queue.length > 0;
    });
  }

  /** Mesh placeholder untuk tile yang belum bertekstur. Bila leluhurnya
   *  sudah bertekstur, tekstur leluhur dipetakan ke sub-persegi tile ini
   *  (uDayOff/uDayRep) sehingga tampilannya identik dengan induk dan tidak
   *  ada kotak peta global yang tiba-tiba muncul. Bila belum ada, peta
   *  global dipakai lewat uvEq. Tekstur asli hanya mengganti uniform saat
   *  tiba, tanpa membangun ulang geometri/material. */
  private ensureTileMesh(e: TileEntry): void {
    if (e.mesh || !this.body || !this.pyramid) return;
    const geo = buildTileGeometry(this.pyramid, e.z, e.x, e.y, this.body.radiusKm);
    if (!geo) return;
    let ancTex: THREE.Texture | null = null;
    let offU = 0, offV = 0, rep = 1;
    let cz = e.z, cx = e.x, cy = e.y;
    while (cz > 0) {
      const dx = cx & 1, dy = cy & 1;
      offU += dx * 0.5 * rep;
      offV += dy * 0.5 * rep;
      rep *= 0.5;
      cx >>= 1; cy >>= 1; cz--;
      const anc = this.tiles.get(this.keyOf(cz, cx, cy));
      if (anc?.texture) { ancTex = anc.texture; break; }
    }
    const mat = this.makeMaterial(null, true);
    if (ancTex) {
      mat.uniforms['uDay']!.value = ancTex;
      mat.uniforms['uUseLocal']!.value = 0;
      (mat.uniforms['uDayRep']!.value as THREE.Vector2).set(rep, rep);
      (mat.uniforms['uDayOff']!.value as THREE.Vector2).set(offU, offV);
      mat.uniforms['uGlobalMix']!.value = 0;
    } else {
      mat.uniforms['uGlobalMix']!.value = 1;
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.body.spin.add(mesh);
    e.mesh = mesh;
    e.mat = mat;
  }

  private buildTileMesh(e: TileEntry): void {
    if (!e.texture) return;
    this.ensureTileMesh(e);
    const mat = e.mat;
    if (!mat) return;
    mat.uniforms['uDay']!.value = e.texture;
    mat.uniforms['uUseLocal']!.value = 1;
    const globalDay = this.body?.material?.uniforms['uDay']?.value as THREE.Texture | undefined;
    mat.uniforms['uGlobalMix']!.value = globalDay && e.texture !== globalDay ? 1 : 0;
  }
}
