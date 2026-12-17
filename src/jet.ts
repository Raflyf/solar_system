/**
 * JF-01 GARUDA: mode jet yang bisa diterbangkan di tata surya 1:1.
 *
 * Fisika: kecepatan relatif disimpan terpisah; setiap frame jet mewarisi
 * kecepatan absolut benda jangkar terdekat (planet induk) sehingga tetap
 * berada di dekat Bumi yang bergerak 29,8 km/s mengelilingi Matahari.
 * Kamera kejar/kokpit ditulis ke cameraState (kontrol di controls.ts).
 *
 * Misi berantai: Stasiun Garuda → Bulan → 3 gerbang sabuk asteroid →
 * pindai cincin Saturnus → pulang ke Bumi (+ bonus Komet GF-1).
 * Warp antarplanet (X) diperlukan karena skala 1:1: jarak Bumi–Neptunus
 * 4,5 miliar km tidak mungkin ditempuh jet pada kecepatan wajar.
 */
import * as THREE from 'three';
import { AU_KM, AU_UNITS, BELT, COMET, DEG, RAD_KM, cometIntoFallback, fmtIntID, fmtKm, PLANETS } from './astro';
import { clampf, dirFromAngles, type Ctx, type JetApi, type RuntimeBody } from './state';
import { makeGlowTexture } from './textures';
import type { CameraController } from './controls';
// Generator model parametrik Polyfork (dipakai juga di proyek video-studio
// pengguna; lisensi mengizinkan penggunaan & modifikasi di proyek sendiri).
// @ts-expect-error berkas .mjs tanpa deklarasi tipe
import { createAsset as createCommSat } from './models/comm-satellite.mjs';
// @ts-expect-error berkas .mjs tanpa deklarasi tipe
import { createAsset as createSolarWing } from './models/solar-panel-wing.mjs';

// Semua kecepatan dalam satuan dunia = jari-jari Bumi (6371 km).
const CRUISE_VMAX = 14;
const BOOST_VMAX = 42;
const THRUST = 9;
const BOOST_MULT = 3.2;
const STRAFE_ACC = 4;
const TURN_YAW = 1.15;
const TURN_PITCH = 0.95;

interface Particle { alive: boolean; pos: THREE.Vector3; vel: THREE.Vector3; life: number; maxLife: number; r: number; g: number; b: number; drag: number }
interface Gate { pos: THREE.Vector3; mesh: THREE.Mesh; glow: THREE.Sprite; passed: boolean }
interface ProbeDef { label: string; anchor: string | null; orbitR: number; periodDays: number; phase: number; fixed?: THREE.Vector3 }
interface Probe { def: ProbeDef; mesh: THREE.Mesh; glow: THREE.Sprite; got: boolean }

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3();
const _v6 = new THREE.Vector3();
const _v7 = new THREE.Vector3();
const _v8 = new THREE.Vector3();
const _v9 = new THREE.Vector3();
const _v10 = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _c64 = new Float64Array(3);

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function fmtTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const MISSION_TEXT: [string, string][] = [
  ['MISI 1: PATROLI STASIUN GARUDA', 'Merapat ke Stasiun Garuda di orbit Bumi. Hampir sampai = bahan bakar & hull terisi otomatis.'],
  ['MISI 2: TERBANG BULAN', 'Terbang mendekati Bulan sampai jaraknya < 45.000 km dari pusat. Jarak Bumi→Bulan 384.400 km: warp (X) sangat membantu.'],
  ['MISI 3: GERBANG SABUK ASTEROID', 'Lewati 3 gerbang hijau di sabuk utama (2,7 SA). Tekan X untuk warp ke gerbang aktif.'],
  ['MISI 4: SELFI DI CINCIN SATURNUS', 'Masuk ke bidang cincin Saturnus dan tahan posisi 2,5 detik untuk memindai cincin (termasuk Divisi Cassini).'],
  ['MISI 5: PULANG KE BUMI', 'Kembali ke Bumi dan tahan posisi dekat Bumi selama 2 detik untuk menyelesaikan patroli.'],
  ['BONUS: KEJAR KOMET GF-1', 'Opsional: dekati Komet GF-1 periodik dan bertahan 1,5 detik. Tekan X untuk warp ke komet.'],
  ['SEMUA MISI SELESAI', 'Patroli tata surya tuntas. Terbang bebas: kumpulkan probe yang tersisa.'],
];

export class JetGame implements JetApi {
  flying = false;
  private inited = false;
  private jetPlaced = false;
  private group: THREE.Group | null = null;
  private flameOuter: THREE.Mesh | null = null;
  private flameInner: THREE.Mesh | null = null;
  private navRed: THREE.Mesh | null = null;
  private navGreen: THREE.Mesh | null = null;
  private jetLight: THREE.PointLight | null = null;
  private sunLight: THREE.DirectionalLight | null = null;
  private stationGroup: THREE.Group | null = null;
  private stationRing: THREE.Mesh | null = null;
  private stationBeacon: THREE.Sprite | null = null;
  private cometGroup: THREE.Group | null = null;
  private cometComa: THREE.Sprite | null = null;
  private cometTail: THREE.Mesh | null = null;
  private cometHolder: THREE.Group | null = null;
  private cometPeriDays = 0;
  private auroraMat: THREE.ShaderMaterial | null = null;

  private particles: { points: THREE.Points; geo: THREE.BufferGeometry; pool: Particle[]; cursor: number } | null = null;
  private gates: Gate[] = [];
  private probes: Probe[] = [];

  private jetPos = new THREE.Vector3();
  private relVel = new THREE.Vector3();
  private yaw = 0;
  private pitch = 0;
  private bank = 0;
  private bankTarget = 0;
  private throttle = 0.55;
  private camMode: 'chase' | 'cockpit' = 'chase';
  private snapCam = true;
  private dragDx = 0;
  private dragDy = 0;
  private wheelK = 1;
  private fuel = 100;
  private hull = 100;
  private autopilot = false;
  private warpCooldown = 0;
  private warpFlash = 0;
  private shake = 0;
  private damageFlash = 0;
  private collideCd = 0;

  private anchor: RuntimeBody | null = null;
  private anchorVel = new THREE.Vector3();
  private anchorInitDone = false;

  private missionStarted = false;
  private missionTime = 0;
  private score = 0;
  private probesGot = 0;
  private visited = new Set<string>();
  private best: { score: number; time: number } | null = null;

  private missionIndex = 0;
  private gateIndex = 0;
  private scanProgress = 0;
  private dwellProgress = 0;
  private bonusDone = false;
  private completeShown = false;
  private lastWarpIdx = -1;
  private stationTick = -1;
  private emitAcc = 0;
  private contrailAcc = 0;
  private toastTimer = 0;

  private hud: Record<string, HTMLElement | null> = {};

  constructor(private ctx: Ctx, private controller: CameraController) {
    try {
      const raw = localStorage.getItem('solarium_best_v1');
      this.best = raw ? (JSON.parse(raw) as { score: number; time: number }) : null;
    } catch { this.best = null; }
    window.addEventListener('keydown', (e) => this.onKey(e));
    const bj = document.getElementById('btnJet');
    if (bj) bj.addEventListener('click', () => this.setFlying(!this.flying));
  }

  isFlying(): boolean { return this.flying; }
  drag(dx: number, dy: number): void { this.dragDx += dx; this.dragDy += dy; }
  wheel(k: number): void { this.wheelK *= k; }
  toggle(on?: boolean): void { this.setFlying(on ?? !this.flying); }

  private onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.code === 'KeyJ') this.setFlying(!this.flying);
    else if (!this.flying) return;
    else if (e.code === 'KeyC') this.cycleCamera();
    else if (e.code === 'KeyV') this.controller.toggleMouseSteer();
    else if (e.code === 'KeyG') this.toggleAutopilot();
    else if (e.code === 'KeyX') this.warpAction();
    else if (e.code === 'KeyF') this.hud['jetHelp']?.classList.toggle('jet-hidden');
    else if (e.code === 'KeyN') this.toggleMute();
  }

  /* ============================ inisialisasi ============================ */
  private ensureInit(): void {
    if (this.inited) return;
    this.inited = true;
    const ctx = this.ctx;
    this.group = this.buildJetMesh();
    this.group.scale.setScalar(0.18);
    this.group.visible = false;
    ctx.worldGroup.add(this.group);

    this.stationGroup = this.buildStationMesh();
    ctx.worldGroup.add(this.stationGroup);

    this.buildAurora();
    this.buildComet();

    this.particles = this.buildParticles();
    ctx.worldGroup.add(this.particles.points);

    this.sunLight = new THREE.DirectionalLight(0xfff2dd, 1.6);
    ctx.worldGroup.add(this.sunLight);
    ctx.worldGroup.add(this.sunLight.target);

    // gerbang sabuk asteroid
    const beltR = (2.7 * AU_KM) / RAD_KM;
    const glowTex = makeGlowTexture('rgba(120,255,190,0.9)', 'rgba(40,200,140,0.3)');
    [2.2, 2.26, 2.32].forEach((a) => {
      const gp = new THREE.Vector3(Math.cos(a) * beltR, Math.sin(a) * beltR * 0.06, Math.sin(a) * beltR);
      const gm = new THREE.Mesh(
        new THREE.TorusGeometry(5, 0.22, 10, 48),
        new THREE.MeshBasicMaterial({ color: 0x38ffb0, transparent: true, opacity: 0.85 }),
      );
      gm.position.copy(gp);
      gm.lookAt(gp.x - Math.sin(a), gp.y, gp.z + Math.cos(a));
      ctx.worldGroup.add(gm);
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.7 }));
      glow.scale.set(2.2, 2.2, 1);
      glow.position.copy(gp);
      ctx.worldGroup.add(glow);
      this.gates.push({ pos: gp, mesh: gm, glow, passed: false });
    });

    // probe data
    const probeDefs: ProbeDef[] = [
      { label: 'Probe Stasiun', anchor: 'earth', orbitR: 14, periodDays: 0.5, phase: 2.0 },
      { label: 'Probe Bulan', anchor: 'earth', orbitR: 408, periodDays: 27.3, phase: 0.7 },
      { label: 'Probe Mars', anchor: 'mars', orbitR: 3.2, periodDays: 0.32, phase: 1.0 },
      { label: 'Probe Sabuk A', anchor: null, orbitR: 0, periodDays: 0, phase: 0, fixed: this.gates[0].pos.clone().add(new THREE.Vector3(60, 6, -80)) },
      { label: 'Probe Sabuk B', anchor: null, orbitR: 0, periodDays: 0, phase: 0, fixed: this.gates[2].pos.clone().add(new THREE.Vector3(-90, -5, 60)) },
      { label: 'Probe Europa', anchor: 'jupiter', orbitR: 105, periodDays: 3.55, phase: 0.4 },
      { label: 'Probe Titan', anchor: 'saturn', orbitR: 192, periodDays: 15.95, phase: 2.2 },
      { label: 'Probe Cincin', anchor: 'saturn', orbitR: 95, periodDays: 0.94, phase: 4.0 },
      { label: 'Probe Uranus', anchor: 'uranus', orbitR: 6.5, periodDays: 4.14, phase: 1.4 },
      { label: 'Probe Neptunus', anchor: 'neptune', orbitR: 18, periodDays: 5.88, phase: 3.1 },
    ];
    const discTex = makeGlowTexture('rgba(255,214,110,0.95)', 'rgba(255,170,40,0.35)');
    for (const def of probeDefs) {
      const m = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.55),
        new THREE.MeshStandardMaterial({ color: 0xffc84d, emissive: 0x8a5a00, emissiveIntensity: 0.9, metalness: 0.7, roughness: 0.3 }),
      );
      m.scale.setScalar(0.06);
      ctx.worldGroup.add(m);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: discTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.85 }));
      sp.scale.set(0.5, 0.5, 1);
      ctx.worldGroup.add(sp);
      this.probes.push({ def, mesh: m, glow: sp, got: false });
    }

    this.bindHUD();
  }

  private buildJetMesh(): THREE.Group {
    const g = new THREE.Group();
    g.rotation.order = 'YXZ';
    const hullMat = new THREE.MeshStandardMaterial({ color: 0xc2d2e2, metalness: 0.15, roughness: 0.45 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x39414c, metalness: 0.3, roughness: 0.55 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xff7722, metalness: 0.15, roughness: 0.5, emissive: 0x431a00 });
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x0a1626, metalness: 0.9, roughness: 0.12, emissive: 0x0a2c4d, emissiveIntensity: 0.5 });
    const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      g.add(m);
      return m;
    };
    mesh(new THREE.CylinderGeometry(0.085, 0.115, 0.62, 12), hullMat, 0, 0, -0.05, Math.PI / 2);
    mesh(new THREE.ConeGeometry(0.085, 0.34, 12), hullMat, 0, 0, 0.43, Math.PI / 2);
    mesh(new THREE.CylinderGeometry(0.125, 0.105, 0.22, 12), darkMat, 0, 0, -0.44, Math.PI / 2);
    const canopy = mesh(new THREE.SphereGeometry(0.1, 16, 12), canopyMat, 0, 0.085, 0.14);
    canopy.scale.set(0.85, 0.62, 2.3);
    mesh(new THREE.BoxGeometry(0.09, 0.11, 0.34), darkMat, 0.13, -0.02, -0.08);
    mesh(new THREE.BoxGeometry(0.09, 0.11, 0.34), darkMat, -0.13, -0.02, -0.08);
    mesh(new THREE.BoxGeometry(0.62, 0.018, 0.3), hullMat, 0.36, -0.02, -0.16, 0, -0.38);
    mesh(new THREE.BoxGeometry(0.62, 0.018, 0.3), hullMat, -0.36, -0.02, -0.16, 0, 0.38);
    mesh(new THREE.BoxGeometry(0.1, 0.022, 0.16), accentMat, 0.62, -0.02, -0.33, 0, -0.38);
    mesh(new THREE.BoxGeometry(0.1, 0.022, 0.16), accentMat, -0.62, -0.02, -0.33, 0, 0.38);
    mesh(new THREE.BoxGeometry(0.34, 0.016, 0.16), hullMat, 0.24, 0.01, -0.5, 0, -0.3);
    mesh(new THREE.BoxGeometry(0.34, 0.016, 0.16), hullMat, -0.24, 0.01, -0.5, 0, 0.3);
    mesh(new THREE.BoxGeometry(0.02, 0.3, 0.24), accentMat, 0.13, 0.17, -0.44, 0, 0, -0.42);
    mesh(new THREE.BoxGeometry(0.02, 0.3, 0.24), accentMat, -0.13, 0.17, -0.44, 0, 0, 0.42);
    mesh(new THREE.CylinderGeometry(0.008, 0.012, 0.22, 6), darkMat, 0, 0, 0.68, Math.PI / 2);
    const flameMatO = new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const flameMatB = new THREE.MeshBasicMaterial({ color: 0xa8ccff, transparent: true, opacity: 0.65, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.flameOuter = mesh(new THREE.ConeGeometry(0.09, 0.9, 18, 1, true), flameMatO, 0, 0, -0.95, -Math.PI / 2);
    this.flameInner = mesh(new THREE.ConeGeometry(0.05, 0.55, 14, 1, true), flameMatB, 0, 0, -0.8, -Math.PI / 2);
    this.flameOuter.renderOrder = 8;
    this.flameInner.renderOrder = 9;
    const pl = new THREE.PointLight(0xff9a3c, 1.4, 0, 0);
    pl.position.set(0, 0, -0.7);
    g.add(pl);
    this.jetLight = pl;
    this.navRed = mesh(new THREE.SphereGeometry(0.028, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff2a2a }), -0.66, 0, -0.33);
    this.navGreen = mesh(new THREE.SphereGeometry(0.028, 8, 6), new THREE.MeshBasicMaterial({ color: 0x2aff66 }), 0.66, 0, -0.33);
    return g;
  }

  private buildStationMesh(): THREE.Group {
    // Bus satelit komunikasi Polyfork + dua sayap panel surya + cincin dok.
    const g = new THREE.Group();
    try {
      const bus = (createCommSat as (o?: object) => THREE.Group)({ colorway: 'signal-grey', wingCells: 3 });
      bus.scale.setScalar(0.55);
      g.add(bus);
      const wingL = (createSolarWing as (o?: object) => THREE.Group)({ colorway: 'station-grey', cellColumns: 3 });
      wingL.scale.setScalar(0.42);
      wingL.position.set(-2.1, 0, 0);
      wingL.rotation.y = Math.PI / 2;
      g.add(wingL);
      const wingR = wingL.clone();
      wingR.position.x = 2.1;
      wingR.rotation.y = -Math.PI / 2;
      g.add(wingR);
    } catch (err) {
      console.warn('[solarium] model stasiun Polyfork gagal, memakai cadangan:', err);
      const white = new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 0.4, roughness: 0.45 });
      const core = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 1.8, 14), white);
      g.add(core);
      const panelMat = new THREE.MeshStandardMaterial({ color: 0x1c3f8f, metalness: 0.7, roughness: 0.25, emissive: 0x081c4d, emissiveIntensity: 0.6 });
      const p1 = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.03, 0.6), panelMat);
      p1.position.x = 1.7; g.add(p1);
      const p2 = p1.clone(); p2.position.x = -1.7; g.add(p2);
    }
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.05, 0.09, 10, 40),
      new THREE.MeshStandardMaterial({ color: 0x3a4149, metalness: 0.5, roughness: 0.5 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.18;
    g.add(ring);
    this.stationRing = ring;
    const beacon = new THREE.Sprite(new THREE.SpriteMaterial({
      map: makeGlowTexture('rgba(255,90,90,0.95)', 'rgba(255,60,60,0.3)'),
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    beacon.scale.set(2.4, 2.4, 1);
    beacon.position.set(0, 1.05, 0);
    g.add(beacon);
    this.stationBeacon = beacon;
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: makeGlowTexture('rgba(190,220,255,0.55)', 'rgba(120,170,255,0.18)'),
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.5,
    }));
    glow.scale.set(9, 9, 1);
    g.add(glow);
    // model Polyfork berskala meter; grup diskala ke ~0,2 jari-jari Bumi
    g.scale.setScalar(0.03);
    return g;
  }

  private buildParticles(): { points: THREE.Points; geo: THREE.BufferGeometry; pool: Particle[]; cursor: number } {
    const MAX = 700;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(MAX * 3);
    const col = new Float32Array(MAX * 3);
    for (let i = 0; i < MAX; i++) pos[i * 3 + 1] = -99999;
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.035,
      map: makeGlowTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0.35)'),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
      sizeAttenuation: true,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.renderOrder = 7;
    const pool: Particle[] = [];
    for (let j = 0; j < MAX; j++) {
      pool.push({ alive: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, maxLife: 1, r: 1, g: 1, b: 1, drag: 0 });
    }
    return { points, geo, pool, cursor: 0 };
  }

  private spawnParticle(pos: THREE.Vector3, vel: THREE.Vector3, life: number, r: number, g: number, b: number, drag = 0): void {
    if (!this.particles) return;
    const p = this.particles.pool[this.particles.cursor];
    this.particles.cursor = (this.particles.cursor + 1) % this.particles.pool.length;
    p.alive = true;
    p.pos.copy(pos);
    p.vel.copy(vel);
    p.life = life;
    p.maxLife = life;
    p.r = r; p.g = g; p.b = b; p.drag = drag;
  }

  private burst(pos: THREE.Vector3, n: number, r: number, g: number, b: number, speed: number, life: number): void {
    for (let i = 0; i < n; i++) {
      _v5.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(speed * (0.3 + Math.random() * 0.7));
      this.spawnParticle(pos, _v5, life * (0.5 + Math.random() * 0.8), r, g, b, 0.3);
    }
  }

  private buildAurora(): void {
    const earth = this.ctx.findBody('earth');
    if (!earth) return;
    const R = earth.radiusKm;
    this.auroraMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) } },
      vertexShader: [
        '#include <common>',
        '#include <logdepthbuf_pars_vertex>',
        'varying vec2 vUv;', 'varying vec3 vN;',
        'void main(){ vUv = uv; vN = normalize(mat3(modelMatrix) * normal);',
        ' gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);',
        ' #include <logdepthbuf_vertex>', '}',
      ].join('\n'),
      fragmentShader: [
        '#include <common>',
        '#include <logdepthbuf_pars_fragment>',
        'uniform float uTime;', 'uniform vec3 uSunDir;',
        'varying vec2 vUv;', 'varying vec3 vN;',
        'void main(){',
        ' #include <logdepthbuf_fragment>',
        ' float night = clamp(0.5 - dot(normalize(vN), normalize(uSunDir)), 0.0, 1.0);',
        ' float rays = 0.55 + 0.45 * sin(vUv.x*220.0 + sin(vUv.x*40.0 + uTime*0.7)*3.0 + uTime*1.7);',
        ' float rays2 = 0.6 + 0.4 * sin(vUv.x*61.0 - uTime*1.1);',
        ' float vertical = smoothstep(0.0, 0.35, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));',
        ' vec3 col = mix(vec3(0.1,1.0,0.45), vec3(0.55,0.2,0.9), smoothstep(0.35,1.0,vUv.y));',
        ' float a = vertical * rays * rays2 * night * 0.5;',
        ' gl_FragColor = vec4(col * a * 1.6, a);',
        ' #include <colorspace_fragment>',
        '}',
      ].join('\n'),
    });
    const geo = new THREE.CylinderGeometry(R * 0.34, R * 0.5, R * 0.42, 72, 1, true);
    const north = new THREE.Mesh(geo, this.auroraMat);
    north.position.set(0, R * 0.86, 0);
    north.renderOrder = 6;
    earth.spin.add(north);
    const south = new THREE.Mesh(geo, this.auroraMat);
    south.position.set(0, -R * 0.86, 0);
    south.rotation.x = Math.PI;
    south.renderOrder = 6;
    earth.spin.add(south);
  }

  private buildComet(): void {
    this.cometPeriDays = this.ctx.app.days - 2.2 * 365.25;
    const g = new THREE.Group();
    const nucleus = new THREE.Mesh(
      new THREE.SphereGeometry(0.02, 12, 9),
      new THREE.MeshStandardMaterial({ color: 0xbfc8cc, roughness: 0.9, metalness: 0.1, emissive: 0x223038 }),
    );
    g.add(nucleus);
    const coma = new THREE.Sprite(new THREE.SpriteMaterial({
      map: makeGlowTexture('rgba(190,230,255,0.95)', 'rgba(110,180,255,0.35)'),
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    g.add(coma);
    const tail = new THREE.Mesh(
      new THREE.ConeGeometry(1, 1, 20, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x9fd4ff, transparent: true, opacity: 0.34, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    );
    tail.renderOrder = 5;
    const holder = new THREE.Group();
    holder.add(tail);
    g.add(holder);
    this.ctx.worldGroup.add(g);
    this.cometGroup = g;
    this.cometComa = coma;
    this.cometTail = tail;
    this.cometHolder = holder;
  }

  private cometPosAbs(out: THREE.Vector3): THREE.Vector3 {
    const days = this.ctx.app.days;
    if (this.ctx.core) this.ctx.core.comet(days, this.cometPeriDays, _c64);
    else cometIntoFallback(days, this.cometPeriDays, _c64);
    return out.set(_c64[0] * AU_UNITS, _c64[1] * AU_UNITS, _c64[2] * AU_UNITS);
  }

  /* ============================ HUD ============================ */
  private bindHUD(): void {
    const ids = [
      'jetSpd', 'jetThrBar', 'jetThrVal', 'jetFuelBar', 'jetFuelVal', 'jetHullBar', 'jetHullVal',
      'jetAnchor', 'jetAlt', 'jetWarpInfo', 'jetMissionTitle', 'jetMissionDesc', 'jetMissionBar',
      'jetMissionDist', 'jetScore', 'jetProbes', 'jetTimer', 'jetCamLabel', 'jetMarker',
      'jetMarkerLabel', 'jetToast', 'jetHelp', 'jetComplete', 'jetCompleteStats', 'jetRadar',
      'jetDamage', 'jetFlash', 'jetHud',
    ];
    for (const id of ids) this.hud[id] = document.getElementById(id);
    const on = (id: string, fn: () => void) => document.getElementById(id)?.addEventListener('click', fn);
    on('jetMissionToggle', () => document.getElementById('jetMissionPanel')?.classList.toggle('jet-mission-mini'));
    on('jetBtnAuto', () => this.toggleAutopilot());
    on('jetBtnWarp', () => this.warpAction());
    on('jetBtnCam', () => this.cycleCamera());
    on('jetBtnMouse', () => this.controller.toggleMouseSteer());
    on('jetBtnSound', () => this.toggleMute());
    on('jetBtnHelp', () => this.hud['jetHelp']?.classList.toggle('jet-hidden'));
    on('jetBtnExit', () => this.setFlying(false));
    on('jetBtnAgain', () => this.resetGame());
    on('jetBtnFree', () => this.hud['jetComplete']?.classList.add('jet-hidden'));
  }

  private showToast(msg: string, ms = 3200): void {
    const el = this.hud['jetToast'];
    if (!el) return;
    el.textContent = msg;
    el.style.opacity = '1';
    this.toastTimer = ms / 1000;
  }

  /* ============================ audio ============================ */
  private AC: AudioContext | null = null;
  private engOsc: OscillatorNode | null = null;
  private engGain: GainNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private noiseGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private muted = false;

  private audioInit(): void {
    if (this.AC) { void this.AC.resume(); return; }
    try {
      const CtxCtor = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
        ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!CtxCtor) return;
      this.AC = new CtxCtor();
      this.masterGain = this.AC.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.9;
      this.masterGain.connect(this.AC.destination);
      this.engFilter = this.AC.createBiquadFilter();
      this.engFilter.type = 'lowpass';
      this.engFilter.frequency.value = 420;
      this.engGain = this.AC.createGain();
      this.engGain.gain.value = 0;
      this.engOsc = this.AC.createOscillator();
      this.engOsc.type = 'sawtooth';
      this.engOsc.frequency.value = 52;
      this.engOsc.connect(this.engGain);
      this.engGain.connect(this.engFilter);
      this.engFilter.connect(this.masterGain);
      this.engOsc.start();
      const len = this.AC.sampleRate * 2;
      const buf = this.AC.createBuffer(1, len, this.AC.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const src = this.AC.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      this.noiseGain = this.AC.createGain();
      this.noiseGain.gain.value = 0;
      const nf = this.AC.createBiquadFilter();
      nf.type = 'bandpass';
      nf.frequency.value = 700;
      nf.Q.value = 0.6;
      src.connect(nf);
      nf.connect(this.noiseGain);
      this.noiseGain.connect(this.masterGain);
      src.start();
    } catch { this.AC = null; }
  }

  private beep(freq: number, dur: number, type: OscillatorType, vol: number, slideTo?: number, delay = 0): void {
    if (!this.AC || !this.masterGain || this.muted) return;
    try {
      const t0 = this.AC.currentTime + delay;
      const o = this.AC.createOscillator();
      const g = this.AC.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t0);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
      g.gain.setValueAtTime(vol, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g);
      g.connect(this.masterGain);
      o.start(t0);
      o.stop(t0 + dur + 0.05);
    } catch { /* abaikan */ }
  }
  private sfxPickup(): void { this.beep(880, 0.14, 'sine', 0.14); this.beep(1318, 0.22, 'sine', 0.12, undefined, 0.09); }
  private sfxWarp(): void { this.beep(90, 0.55, 'sawtooth', 0.1, 1400); this.beep(180, 0.5, 'sine', 0.08, 2200, 0.05); }
  private sfxHit(): void { this.beep(140, 0.25, 'square', 0.16, 45); this.beep(60, 0.3, 'sine', 0.2, 30); }
  private sfxMission(): void { [523, 659, 784, 1046].forEach((f, i) => this.beep(f, 0.32, 'triangle', 0.14, undefined, i * 0.13)); }
  private toggleMute(): void {
    this.audioInit();
    this.muted = !this.muted;
    if (this.masterGain) this.masterGain.gain.value = this.muted ? 0 : 0.9;
    this.showToast(this.muted ? 'Suara dimatikan (N)' : 'Suara dinyalakan (N)', 1600);
  }
  private audioFrame(boosting: boolean): void {
    if (!this.AC || !this.engGain || !this.engOsc || !this.engFilter || !this.noiseGain) return;
    const t = this.AC.currentTime;
    const on = this.flying && !this.muted;
    this.engGain.gain.setTargetAtTime(on ? 0.02 + this.throttle * 0.045 : 0, t, 0.08);
    this.noiseGain.gain.setTargetAtTime(on ? 0.015 + this.throttle * 0.05 + (boosting ? 0.06 : 0) : 0, t, 0.08);
    this.engOsc.frequency.setTargetAtTime(48 + this.throttle * 46 + (boosting ? 38 : 0), t, 0.1);
    this.engFilter.frequency.setTargetAtTime(380 + this.throttle * 750 + (boosting ? 1300 : 0), t, 0.1);
  }

  /* ============================ posisi stasiun & probe ============================ */
  private stationPos(out: THREE.Vector3): THREE.Vector3 {
    const earth = this.ctx.findBody('earth')!;
    out.copy(earth.absPos);
    const th = 1.3 + this.ctx.app.days * ((Math.PI * 2) / 0.0644);
    const r = earth.radiusKm * 1.45;
    out.x += Math.cos(th) * r;
    out.y += Math.sin(th) * r * 0.35;
    out.z += Math.sin(th) * r * 0.94;
    return out;
  }
  private stationVelDir(out: THREE.Vector3): THREE.Vector3 {
    const th = 1.3 + this.ctx.app.days * ((Math.PI * 2) / 0.0644);
    return out.set(-Math.sin(th), Math.cos(th) * 0.35, Math.cos(th) * 0.94).normalize();
  }
  private probePos(def: ProbeDef, out: THREE.Vector3): THREE.Vector3 {
    if (def.fixed) return out.copy(def.fixed);
    const host = this.ctx.findBody(def.anchor ?? '');
    if (!host) return out.set(0, 0, 0);
    out.copy(host.absPos);
    const th = def.phase + this.ctx.app.days * ((Math.PI * 2) / def.periodDays);
    out.x += Math.cos(th) * def.orbitR;
    out.y += Math.sin(th) * def.orbitR * 0.22;
    out.z += Math.sin(th) * def.orbitR * 0.97;
    return out;
  }

  private yawPitchToward(from: THREE.Vector3, to: THREE.Vector3): { yaw: number; pitch: number } {
    _v6.copy(to).sub(from);
    const len = _v6.length() || 1;
    return {
      yaw: Math.atan2(_v6.x, _v6.z),
      pitch: clampf(Math.asin(clampf(_v6.y / len, -1, 1)), -1.45, 1.45),
    };
  }

  private placeJetAtStation(): void {
    this.stationPos(this.jetPos);
    const tan = this.stationVelDir(_v1);
    this.jetPos.addScaledVector(tan, -7);
    this.jetPos.y += 2.2;
    const tgt = this.stationPos(_v2);
    const yp = this.yawPitchToward(this.jetPos, tgt);
    this.yaw = yp.yaw;
    this.pitch = yp.pitch;
    this.bank = 0;
    this.relVel.set(0, 0, 0);
    this.anchor = this.ctx.findBody('earth');
    this.anchorVel.set(0, 0, 0);
    this.jetPlaced = true;
    this.snapCam = true;
  }

  /* ============================ mode on/off ============================ */
  private setFlying(on: boolean): void {
    this.ensureInit();
    const ctx = this.ctx;
    if (on) {
      this.audioInit();
      this.controller.stopTour();
      this.controller.exitSurface(false);
      ctx.cameraState.target = null;
      ctx.cameraState.transition = null;
      if (!this.jetPlaced) this.placeJetAtStation();
      this.flying = true;
      this.snapCam = true;
      document.body.classList.add('jet-active');
      this.hud['jetHud']?.classList.remove('jet-hidden');
      document.getElementById('btnJet')?.classList.add('jet-on');
      if (this.group) this.group.visible = this.camMode !== 'cockpit';
      this.missionStarted = true;
      this.showToast('MODE JET AKTIF: W = thrust · Shift = afterburner · seret mouse = belok · roda = throttle. F = bantuan.', 5600);
      this.beep(440, 0.3, 'sine', 0.1, 880);
    } else {
      this.flying = false;
      this.autopilot = false;
      if (this.controller.mouseSteerOn) this.controller.toggleMouseSteer();
      document.body.classList.remove('jet-active');
      this.hud['jetHud']?.classList.add('jet-hidden');
      document.getElementById('btnJet')?.classList.remove('jet-on');
      if (this.group) this.group.visible = true;
      ctx.cameraState.vel.copy(this.relVel);
      if (ctx.camera.fov !== 55) {
        ctx.camera.fov = 55;
        ctx.camera.updateProjectionMatrix();
      }
      this.showToast('Mode jet nonaktif. Wahana diparkir: tekan J untuk terbang lagi.', 2600);
    }
  }

  private cycleCamera(): void {
    this.camMode = this.camMode === 'chase' ? 'cockpit' : 'chase';
    if (this.group) this.group.visible = this.camMode !== 'cockpit';
    this.snapCam = true;
    this.showToast(this.camMode === 'cockpit' ? 'Kamera kokpit: pandangan dari JF-01' : 'Kamera kejar', 1800);
  }

  private toggleAutopilot(): void {
    if (!this.flying) return;
    this.autopilot = !this.autopilot;
    this.showToast(this.autopilot ? 'AUTOPILOT aktif: menuju target misi (G untuk mematikan)' : 'Autopilot nonaktif: kendali manual', 2200);
    this.beep(this.autopilot ? 660 : 330, 0.18, 'sine', 0.1);
  }

  /* ============================ misi ============================ */
  private getObjective(outPos: THREE.Vector3): { pos: THREE.Vector3; label: string; kind: string; body: RuntimeBody | null } {
    const ctx = this.ctx;
    if (this.missionIndex === 0) { this.stationPos(outPos); return { pos: outPos, label: 'STASIUN GARUDA', kind: 'station', body: null }; }
    if (this.missionIndex === 1) { const m = ctx.findBodyByName('Bulan'); if (m) outPos.copy(m.absPos); return { pos: outPos, label: 'BULAN', kind: 'body', body: m }; }
    if (this.missionIndex === 2) { const gt = this.gates[this.gateIndex]; if (gt) outPos.copy(gt.pos); return { pos: outPos, label: `GERBANG SABUK ${this.gateIndex + 1}/3`, kind: 'gate', body: null }; }
    if (this.missionIndex === 3) { const s = ctx.findBody('saturn'); if (s) outPos.copy(s.absPos); return { pos: outPos, label: 'SATURNUS: CINCIN', kind: 'saturn', body: s }; }
    if (this.missionIndex === 4) { const e = ctx.findBody('earth'); if (e) outPos.copy(e.absPos); return { pos: outPos, label: 'BUMI: PULANG', kind: 'earth', body: e }; }
    if (this.missionIndex === 5 && !this.bonusDone) { this.cometPosAbs(outPos); return { pos: outPos, label: 'KOMET GF-1 (BONUS)', kind: 'comet', body: null }; }
    return { pos: outPos, label: '', kind: 'none', body: null };
  }

  private addScore(n: number, why: string): void {
    this.score += n;
    this.showToast(`${why} +${fmtIntID(n)} · Skor ${fmtIntID(this.score)}`, 2400);
  }

  private completeMission(): void {
    this.missionIndex++;
    this.scanProgress = 0;
    this.dwellProgress = 0;
    this.sfxMission();
    if (this.missionIndex === 5 && !this.completeShown) {
      this.completeShown = true;
      this.saveBest();
      const stats = this.hud['jetCompleteStats'];
      if (stats) {
        stats.innerHTML = `Skor akhir <b>${fmtIntID(this.score)}</b> · Probe ${this.probesGot}/10 · Waktu misi ${fmtTime(this.missionTime)}`
          + (this.best ? `<br>Terbaik: ${fmtIntID(this.best.score)} · ${fmtTime(this.best.time)}` : '');
      }
      this.hud['jetComplete']?.classList.remove('jet-hidden');
    }
    if (this.missionIndex <= 5) this.showToast(`MISI SELESAI: ${MISSION_TEXT[Math.min(this.missionIndex, 6)][0]}`, 3800);
  }

  private saveBest(): void {
    if (!this.best || this.score > this.best.score) {
      this.best = { score: this.score, time: Math.round(this.missionTime) };
      try { localStorage.setItem('solarium_best_v1', JSON.stringify(this.best)); } catch { /* abaikan */ }
    }
  }

  private resetGame(): void {
    this.missionIndex = 0;
    this.gateIndex = 0;
    this.scanProgress = 0;
    this.dwellProgress = 0;
    this.score = 0;
    this.probesGot = 0;
    this.missionTime = 0;
    this.bonusDone = false;
    this.completeShown = false;
    this.fuel = 100;
    this.hull = 100;
    this.visited.clear();
    for (const g of this.gates) {
      g.passed = false;
      (g.mesh.material as THREE.MeshBasicMaterial).color.set(0x38ffb0);
      (g.mesh.material as THREE.MeshBasicMaterial).opacity = 0.85;
      g.glow.visible = true;
    }
    for (const p of this.probes) { p.got = false; p.mesh.visible = true; p.glow.visible = true; }
    this.hud['jetComplete']?.classList.add('jet-hidden');
    this.placeJetAtStation();
    this.showToast('Misi diulang dari awal. Semoga beruntung, pilot!', 2600);
  }

  private checkMissions(dt: number): void {
    if (this.missionIndex === 0) {
      this.stationPos(_v1);
      if (this.jetPos.distanceTo(_v1) < 3.2) { this.addScore(1000, 'Merapat di STASIUN GARUDA'); this.completeMission(); }
    } else if (this.missionIndex === 1) {
      const m = this.ctx.findBodyByName('Bulan');
      if (m && this.jetPos.distanceTo(m.absPos) < 7) { this.addScore(1000, 'Terbang lintas BULAN'); this.completeMission(); }
    } else if (this.missionIndex === 2) {
      const gt = this.gates[this.gateIndex];
      if (gt && this.jetPos.distanceTo(gt.pos) < 6) {
        gt.passed = true;
        this.addScore(250, `GERBANG ${this.gateIndex + 1} DILEWATI`);
        this.beep(990, 0.2, 'sine', 0.13);
        this.gateIndex++;
        if (this.gateIndex >= this.gates.length) { this.addScore(500, 'SLALOM SABUK ASTEROID TUNTAS'); this.completeMission(); }
        else this.showToast('Gerbang berikutnya aktif: tekan X bila jauh', 2600);
      }
    } else if (this.missionIndex === 3) {
      const s = this.ctx.findBody('saturn');
      if (s) {
        const d = this.jetPos.distanceTo(s.absPos);
        const axis = _v2.set(0, 1, 0).applyQuaternion(s.spin.getWorldQuaternion(_q));
        _v3.copy(this.jetPos).sub(s.absPos);
        const planeD = Math.abs(_v3.dot(axis));
        if (d > s.radiusKm * 1.05 && d < s.radiusKm * 3.3 && planeD < s.radiusKm * 0.22) {
          this.scanProgress += dt;
          if (this.scanProgress >= 2.5) { this.addScore(1000, 'Pindai CINCIN SATURNUS selesai'); this.completeMission(); }
        } else {
          this.scanProgress = Math.max(0, this.scanProgress - dt * 0.5);
        }
      }
    } else if (this.missionIndex === 4) {
      const e = this.ctx.findBody('earth');
      if (e) {
        if (this.jetPos.distanceTo(e.absPos) < e.radiusKm * 4) {
          this.dwellProgress += dt;
          if (this.dwellProgress >= 2) { this.addScore(1000, 'Tiba kembali di BUMI'); this.completeMission(); }
        } else this.dwellProgress = Math.max(0, this.dwellProgress - dt);
      }
    } else if (this.missionIndex === 5 && !this.bonusDone) {
      this.cometPosAbs(_v1);
      if (this.jetPos.distanceTo(_v1) < 30) {
        this.dwellProgress += dt;
        if (this.dwellProgress >= 1.5) {
          this.bonusDone = true;
          this.addScore(1500, 'BONUS: dekatan dengan KOMET GF-1');
          this.missionIndex = 6;
          this.saveBest();
          this.sfxMission();
        }
      } else this.dwellProgress = Math.max(0, this.dwellProgress - dt);
    }
  }

  private missionProgress(): number {
    if (this.missionIndex === 2) return this.gateIndex / 3;
    if (this.missionIndex === 3) return clampf(this.scanProgress / 2.5, 0, 1);
    if (this.missionIndex === 4) return clampf(this.dwellProgress / 2, 0, 1);
    if (this.missionIndex === 5) return clampf(this.dwellProgress / 1.5, 0, 1);
    if (this.missionIndex >= 6) return 1;
    const obj = this.getObjective(_v4);
    const d = this.jetPos.distanceTo(obj.pos);
    const denom = obj.kind === 'station' ? 40 : obj.kind === 'body' ? 130 : obj.kind === 'earth' ? 220 : 600;
    return clampf(1 - d / denom, 0.04, 1);
  }

  /* ============================ warp ============================ */
  private nearestBodyTo(pos: THREE.Vector3): RuntimeBody | null {
    let best: RuntimeBody | null = null;
    let bestD = Infinity;
    for (const b of this.ctx.bodies) {
      if (b.kind === 'sun') continue;
      const d = pos.distanceTo(b.absPos) - b.radiusKm;
      if (d < bestD) { bestD = d; best = b; }
    }
    return best;
  }

  private finishWarpCommon(label: string): void {
    this.fuel = Math.max(0, this.fuel - 12);
    this.warpCooldown = 4;
    this.warpFlash = 1;
    this.snapCam = true;
    this.anchor = this.nearestBodyTo(this.jetPos);
    this.anchorVel.set(0, 0, 0);
    for (const b of this.ctx.bodies) b.prevPos.copy(b.absPos);
    this.sfxWarp();
    this.burst(this.jetPos, 36, 0.5, 0.8, 1.0, 0.9, 0.9);
    this.showToast(`WARP → ${label} (bahan bakar −12)`, 2800);
  }

  private warpArrive(destPos: THREE.Vector3, label: string, arriveDist: number): void {
    _v1.copy(destPos);
    _v2.copy(destPos).normalize();
    _v2.y += 0.3;
    _v2.normalize();
    _v1.addScaledVector(_v2, arriveDist);
    this.jetPos.copy(_v1);
    // insertion tangensial: bergerak sejajar permukaan benda, bukan menabraknya
    const toDest = _v3.copy(destPos).sub(this.jetPos).normalize();
    const tangent = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), toDest);
    if (tangent.lengthSq() < 1e-6) tangent.set(1, 0, 0);
    tangent.normalize();
    const yp = this.yawPitchToward(this.jetPos, _v4.copy(this.jetPos).add(tangent));
    this.yaw = yp.yaw;
    this.pitch = yp.pitch;
    this.bank = 0;
    this.relVel.copy(tangent).multiplyScalar(2.2);
    this.finishWarpCommon(label);
  }

  private warpAction(): void {
    if (!this.flying) return;
    this.ensureInit();
    if (this.warpCooldown > 0) {
      this.showToast(`Warp pendingin… ${Math.ceil(this.warpCooldown)} dtk lagi`, 1400);
      return;
    }
    if (this.warpDestination) {
      const b = this.warpDestination;
      this.warpDestination = null;
      this.warpArrive(b.absPos, b.name.toUpperCase(), Math.max(b.radiusKm * 4.2, b.radiusKm + 8));
      return;
    }
    const obj = this.getObjective(_v3);
    const distObj = this.jetPos.distanceTo(obj.pos);
    const farThreshold = obj.kind === 'gate' || obj.kind === 'comet' ? 0 : 4000;
    if (obj.kind !== 'none' && distObj > farThreshold) {
      if (obj.kind === 'station') {
        this.stationVelDir(_v4);
        this.jetPos.copy(obj.pos).addScaledVector(_v4, -16);
        this.jetPos.y += 3;
        const yp = this.yawPitchToward(this.jetPos, obj.pos);
        this.yaw = yp.yaw; this.pitch = yp.pitch; this.bank = 0;
        this.relVel.copy(dirFromAngles(this.yaw, this.pitch, _v3)).multiplyScalar(4.5);
        this.finishWarpCommon('Stasiun Garuda');
        return;
      }
      if (obj.kind === 'gate') {
        const gt = this.gates[this.gateIndex];
        _v4.set(-Math.sin(2.2), 0.06, Math.cos(2.2)).normalize();
        this.jetPos.copy(gt.pos).addScaledVector(_v4, -32);
        this.jetPos.y += 5;
        const yp = this.yawPitchToward(this.jetPos, gt.pos);
        this.yaw = yp.yaw; this.pitch = yp.pitch; this.bank = 0;
        this.relVel.copy(dirFromAngles(this.yaw, this.pitch, _v3)).multiplyScalar(6);
        this.finishWarpCommon(`Gerbang Sabuk ${this.gateIndex + 1}`);
        return;
      }
      if (obj.kind === 'comet') {
        _v4.copy(obj.pos).normalize();
        this.jetPos.copy(obj.pos).addScaledVector(_v4, -55);
        this.jetPos.y += 12;
        const yp = this.yawPitchToward(this.jetPos, obj.pos);
        this.yaw = yp.yaw; this.pitch = yp.pitch; this.bank = 0;
        this.relVel.copy(dirFromAngles(this.yaw, this.pitch, _v3)).multiplyScalar(5);
        this.finishWarpCommon('Komet GF-1');
        return;
      }
      const body = obj.body;
      const arriveR = body ? Math.max(body.radiusKm * 4.2, body.radiusKm + 8) : 40;
      this.warpArrive(obj.pos, obj.label, arriveR);
      if (body) this.lastWarpIdx = PLANETS.findIndex((p) => p.key === body.key);
      return;
    }
    // sudah dekat target misi: warp ke planet berikutnya searah pandangan
    const fwd = dirFromAngles(this.yaw, this.pitch, new THREE.Vector3());
    let bestB: RuntimeBody | null = null;
    let bestDot = 0.55;
    for (const def of PLANETS) {
      const b = this.ctx.findBody(def.key);
      if (!b) continue;
      _v4.copy(b.absPos).sub(this.jetPos);
      const d = _v4.length();
      if (d < 1) continue;
      const dot = _v4.normalize().dot(fwd);
      if (dot > bestDot) { bestDot = dot; bestB = b; }
    }
    if (!bestB) {
      this.lastWarpIdx = (this.lastWarpIdx + 1) % PLANETS.length;
      bestB = this.ctx.findBody(PLANETS[this.lastWarpIdx].key);
    } else {
      this.lastWarpIdx = PLANETS.findIndex((p) => p.key === bestB!.key);
    }
    if (bestB) this.warpArrive(bestB.absPos, bestB.name.toUpperCase(), Math.max(bestB.radiusKm * 4.2, bestB.radiusKm + 8));
  }

  private warpDestination: RuntimeBody | null = null;
  setDestination(body: RuntimeBody): void {
    if (!this.flying) return;
    this.warpDestination = body;
    this.warpCooldown = 0;
    this.showToast(`Tujuan warp: ${body.name.toUpperCase()}: tekan X untuk warp ke sana`, 2400);
  }

  /* ============================ penerbangan ============================ */
  applyFlight(dtRaw: number): void {
    const dt = Math.min(dtRaw, 0.05);
    const ctx = this.ctx;
    const keys = ctx.keys;
    if (this.wheelK !== 1) {
      this.throttle = clampf(this.throttle * this.wheelK, 0.1, 1);
      this.wheelK = 1;
    }
    this.jetPos.addScaledVector(this.anchorVel, dt);
    const boosting = !!(keys['ShiftLeft'] || keys['ShiftRight'] || ctx.cameraState.boosting) && this.fuel > 0.5;
    const limp = this.fuel <= 0.5;

    if (this.autopilot) {
      const obj = this.getObjective(_v3);
      if (obj.kind !== 'none') {
        const yp = this.yawPitchToward(this.jetPos, obj.pos);
        const yawErr = wrapAngle(yp.yaw - this.yaw);
        const pitErr = yp.pitch - this.pitch;
        this.yaw += clampf(yawErr, -TURN_YAW * dt, TURN_YAW * dt);
        this.pitch += clampf(pitErr, -TURN_PITCH * dt, TURN_PITCH * dt);
        this.bankTarget = clampf(-yawErr * 1.4, -0.9, 0.9);
        this.throttle = clampf(this.throttle, 0.3, 0.9);
      }
    }

    let yawIn = 0;
    let pitIn = 0;
    // A = belok kiri (yaw membesar menuju +X yang tampil di kiri layar
    // saat menghadap +Z), D = belok kanan.
    if (keys['KeyA'] || keys['ArrowLeft']) yawIn += 1;
    if (keys['KeyD'] || keys['ArrowRight']) yawIn -= 1;
    if (keys['ArrowUp']) pitIn += 1;
    if (keys['ArrowDown']) pitIn -= 1;
    if ((yawIn !== 0 || pitIn !== 0) && this.autopilot) {
      this.autopilot = false;
      this.showToast('Autopilot dimatikan: kendali manual', 1600);
    }
    this.yaw += yawIn * TURN_YAW * dt * (boosting ? 0.75 : 1);
    this.pitch = clampf(this.pitch + pitIn * TURN_PITCH * dt, -1.45, 1.45);

    if (this.dragDx !== 0 || this.dragDy !== 0) {
      this.autopilot = false;
      this.yaw -= this.dragDx * 0.0034;
      // seret ke bawah = hidung turun (selaras kamera bebas/FPS)
      this.pitch = clampf(this.pitch - this.dragDy * 0.0034, -1.45, 1.45);
      this.bankTarget = clampf(this.dragDx * 0.012, -1.0, 1.0);
      this.dragDx = 0;
      this.dragDy = 0;
    } else if (yawIn !== 0) {
      this.bankTarget = -yawIn * 0.85;
    } else if (!this.autopilot) {
      this.bankTarget *= Math.exp(-dt * 3.2);
    }
    this.bank += (this.bankTarget - this.bank) * Math.min(1, dt * 7);

    _e.set(-this.pitch, this.yaw, this.bank);
    _q.setFromEuler(_e);
    const fwd = dirFromAngles(this.yaw, this.pitch, _v7);
    const right = _v8.set(1, 0, 0).applyQuaternion(_q);
    const upL = _v9.set(0, 1, 0).applyQuaternion(_q);

    const acc = _v10.set(0, 0, 0);
    const thrustOn = !!(keys['KeyW'] || keys['ArrowUp']);
    if (thrustOn) acc.addScaledVector(fwd, THRUST * this.throttle * (boosting ? BOOST_MULT : 1) * (limp ? 0.12 : 1));
    if (keys['KeyS'] || keys['ArrowDown']) acc.addScaledVector(fwd, -12 * (limp ? 0.2 : 1));
    if (keys['KeyE']) acc.addScaledVector(upL, STRAFE_ACC);
    if (keys['KeyQ']) acc.addScaledVector(upL, -STRAFE_ACC);
    this.relVel.addScaledVector(acc, dt);

    // redaman terpisah: komponen lateral diredam kuat agar badan jet
    // terasa menempel pada arah gerak (tidak drift menyamping berlebihan),
    // sedangkan komponen maju tetap licin seperti pesawat luar angkasa.
    const braking = !!(keys['Space'] || keys['KeyS']);
    const dampF = braking ? 2.4 : 0.35;
    const dampL = braking ? 2.4 : boosting ? 1.4 : 2.0;
    const vForward = this.relVel.dot(fwd);
    const eF = Math.exp(-dt * dampF);
    const eL = Math.exp(-dt * dampL);
    this.relVel.set(
      fwd.x * vForward * eF + (this.relVel.x - fwd.x * vForward) * eL,
      fwd.y * vForward * eF + (this.relVel.y - fwd.y * vForward) * eL,
      fwd.z * vForward * eF + (this.relVel.z - fwd.z * vForward) * eL,
    );

    const vmax = boosting ? BOOST_VMAX : CRUISE_VMAX;
    const sp = this.relVel.length();
    if (sp > vmax) this.relVel.multiplyScalar(1 - Math.min(1, dt * 2.2) * ((sp - vmax) / sp));

    this.jetPos.addScaledVector(this.relVel, dt);
    this.warpCooldown = Math.max(0, this.warpCooldown - dt);

    if (thrustOn) this.fuel -= dt * this.throttle * (boosting ? 3.6 : 0.3);
    if (keys['KeyA'] || keys['KeyD'] || keys['KeyQ'] || keys['KeyE']) this.fuel -= dt * 0.12;
    this.fuel = clampf(this.fuel, 0, 100);

    this.collide(dt);

    const cs = ctx.cameraState;
    cs.yaw = this.yaw;
    cs.pitch = this.pitch;
    cs.vel.copy(this.relVel);
    if (this.camMode === 'cockpit') {
      cs.pos.copy(this.jetPos).addScaledVector(fwd, 0.15).addScaledVector(upL, 0.1);
    } else {
      _v4.copy(this.jetPos).addScaledVector(fwd, -1.2).addScaledVector(upL, 0.3);
      if (this.snapCam) { cs.pos.copy(_v4); this.snapCam = false; }
      else cs.pos.lerp(_v4, 1 - Math.exp(-dt * 9));
    }
    if (this.camMode === 'cockpit') this.snapCam = false;
    this.shake = Math.max(0, this.shake - dt * 1.8);
    if (this.shake > 0) {
      cs.pos.x += (Math.random() - 0.5) * this.shake * 0.14;
      cs.pos.y += (Math.random() - 0.5) * this.shake * 0.14;
    }
    this.warpFlash = Math.max(0, this.warpFlash - dt * 2.2);
    // tendangan FOV saat afterburner menyala
    const targetFov = boosting ? 68 : 55;
    if (Math.abs(ctx.camera.fov - targetFov) > 0.05) {
      ctx.camera.fov += (targetFov - ctx.camera.fov) * Math.min(1, dt * 4);
      ctx.camera.updateProjectionMatrix();
    }
    this.audioFrame(boosting);
  }

  private collide(dt: number): void {
    for (const b of this.ctx.bodies) {
      if (b.kind === 'sun') continue;
      const d = b.absPos.distanceTo(this.jetPos);
      const minD = b.radiusKm * 1.03;
      if (d < minD && d > 1e-9) {
        _v6.copy(this.jetPos).sub(b.absPos).normalize();
        this.jetPos.copy(b.absPos).addScaledVector(_v6, minD);
        const vn = this.relVel.dot(_v6);
        if (vn < 0) {
          this.relVel.addScaledVector(_v6, -vn * 1.35);
          const dmg = clampf(-vn * 0.3, 2, 26);
          if (this.collideCd <= 0) {
            this.hull = clampf(this.hull - dmg, 0, 100);
            this.damageFlash = Math.min(1, dmg / 18 + 0.3);
            this.shake = Math.min(1, dmg / 14);
            this.sfxHit();
            this.burst(this.jetPos, 22, 1.0, 0.55, 0.15, 0.55, 0.7);
            this.showToast(`TABRAKAN dengan ${b.name.toUpperCase()}: hull −${Math.round(dmg)}%`, 2400);
            this.collideCd = 0.7;
          }
        }
      }
    }
    if (this.collideCd > 0) this.collideCd -= dt;
    if (this.hull <= 0) {
      this.hull = 25;
      this.fuel = Math.max(this.fuel, 30);
      this.placeJetAtStation();
      this.damageFlash = 1;
      this.score = Math.max(0, this.score - 500);
      this.showToast('HULL HABIS: JF-01 diselamatkan ke Stasiun Garuda (skor −500)', 4200);
      this.sfxHit();
    }
  }

  /* ============================ frame visual ============================ */
  frame(dtRaw: number): void {
    if (!this.inited) {
      if (!this.ctx.bodies.length) return;
      this.ensureInit();
    }
    const dt = Math.min(dtRaw, 0.05);
    const ctx = this.ctx;
    if (this.flying && this.missionStarted) this.missionTime += dt;

    // kecepatan jangkar untuk frame berikutnya
    const newAnchor = this.nearestBodyTo(this.jetPos);
    if (this.anchorInitDone) {
      if (newAnchor && newAnchor !== this.anchor) {
        this.anchor = newAnchor;
        this.anchorVel.set(0, 0, 0);
      }
      if (this.anchor && dt > 0) {
        this.anchorVel.copy(this.anchor.absPos).sub(this.anchor.prevPos).divideScalar(dt);
        if (this.anchorVel.length() > 3e5) this.anchorVel.setLength(3e5);
      }
    } else {
      this.anchor = newAnchor;
      this.anchorInitDone = true;
    }
    for (const b of ctx.bodies) b.prevPos.copy(b.absPos);

    // stasiun
    if (this.stationGroup) {
      this.stationPos(_v1);
      this.stationGroup.position.copy(_v1);
      this.stationGroup.rotation.y += dt * 0.25;
      if (this.stationBeacon) this.stationBeacon.visible = (performance.now() * 0.001) % 1.4 < 0.9;
    }

    // jet
    if (this.group) {
      this.group.position.copy(this.jetPos);
      this.group.rotation.set(-this.pitch, this.yaw, this.bank);
      this.group.visible = this.flying ? this.camMode !== 'cockpit' : true;
      const thNow = this.flying ? this.throttle : 0;
      const boostNow = this.flying && !!(ctx.keys['ShiftLeft'] || ctx.keys['ShiftRight']) && this.fuel > 0.5;
      const fl = (0.25 + thNow * 1.1 + (boostNow ? 0.9 : 0)) * (0.9 + 0.16 * Math.sin(performance.now() * 0.045) + Math.random() * 0.06);
      if (this.flameOuter) { this.flameOuter.scale.set(1, Math.max(0.05, fl), 1); this.flameOuter.visible = this.flying && thNow > 0.12; }
      if (this.flameInner) { this.flameInner.scale.set(1, Math.max(0.05, fl * 0.8), 1); this.flameInner.visible = this.flying && thNow > 0.12; }
      if (this.jetLight) this.jetLight.intensity = this.flying ? 0.4 + thNow * 1.6 + (boostNow ? 1.2 : 0) : 0;
      const blink = (performance.now() * 0.001) % 1.6 < 1.1;
      if (this.navRed) this.navRed.visible = blink;
      if (this.navGreen) this.navGreen.visible = !blink;
    }
    if (this.sunLight && this.group) {
      const jetRender = _v1.copy(this.group.position).sub(ctx.cameraState.pos);
      _v2.copy(ctx.sunRenderPos).sub(jetRender).normalize();
      this.sunLight.position.copy(jetRender).addScaledVector(_v2, 100);
      this.sunLight.target.position.copy(jetRender);
      this.sunLight.target.updateMatrixWorld();
    }

    this.updateParticles(dt);
    if (this.flying) this.emitEngineTrail(dt);

    for (const gt of this.gates) {
      gt.mesh.position.copy(gt.pos);
      gt.mesh.rotation.z += dt * 0.35;
      const isActive = this.missionIndex === 2 && this.gates.indexOf(gt) === this.gateIndex;
      const pul = 1 + 0.06 * Math.sin(performance.now() * 0.004 + this.gates.indexOf(gt));
      gt.mesh.scale.set(pul, pul, pul);
      (gt.mesh.material as THREE.MeshBasicMaterial).opacity = gt.passed ? 0.18 : isActive ? 0.95 : 0.45;
      gt.glow.position.copy(gt.pos);
      gt.glow.visible = !gt.passed;
    }

    for (const pr of this.probes) {
      if (pr.got) continue;
      this.probePos(pr.def, _v1);
      pr.mesh.position.copy(_v1);
      pr.mesh.rotation.y += dt * 1.6;
      pr.mesh.rotation.x += dt * 0.7;
      pr.glow.position.copy(_v1);
      const sc = 0.5 + Math.sin(performance.now() * 0.004 + this.probes.indexOf(pr) * 1.7) * 0.1;
      pr.glow.scale.set(sc, sc, 1);
      if (this.flying && this.jetPos.distanceTo(_v1) < 2.4) {
        pr.got = true;
        this.probesGot++;
        pr.mesh.visible = false;
        pr.glow.visible = false;
        this.burst(_v1, 26, 1.0, 0.75, 0.25, 0.6, 0.9);
        this.sfxPickup();
        this.addScore(250, `PROBE «${pr.def.label.toUpperCase()}» TERKUMPUL`);
      }
    }

    this.updateComet(dt);

    if (this.auroraMat) {
      this.auroraMat.uniforms['uTime']!.value = (this.auroraMat.uniforms['uTime']!.value as number) + dt;
      const ea = ctx.findBody('earth');
      if (ea) (this.auroraMat.uniforms['uSunDir']!.value as THREE.Vector3).copy(ea.absPos).multiplyScalar(-1).normalize();
    }

    if (this.flying) {
      this.stationPos(_v2);
      const dStation = this.jetPos.distanceTo(_v2);
      if (dStation < 7) {
        if (this.fuel < 100 || this.hull < 100) {
          this.fuel = clampf(this.fuel + dt * 35, 0, 100);
          this.hull = clampf(this.hull + dt * 12, 0, 100);
          const tickNow = Math.floor(performance.now() / 500);
          if (tickNow !== this.stationTick) {
            this.stationTick = tickNow;
            this.showToast('Stasiun Garuda: bahan bakar & hull terisi…', 1100);
          }
        }
      } else if (this.anchor) {
        const surfD = this.jetPos.distanceTo(this.anchor.absPos) - this.anchor.radiusKm;
        if (surfD < this.anchor.radiusKm * 18) this.fuel = clampf(this.fuel + dt * 1.6, 0, 100);
        if (this.anchor.kind === 'planet' && this.anchor.key && !this.visited.has(this.anchor.key)
          && this.jetPos.distanceTo(this.anchor.absPos) < this.anchor.radiusKm * 2.4) {
          this.visited.add(this.anchor.key);
          this.addScore(100, `Lintas dekat ${this.anchor.name.toUpperCase()}`);
        }
      }
      this.checkMissions(dt);
      this.updateHUD();
      this.audioFrame(!!(ctx.keys['ShiftLeft'] || ctx.keys['ShiftRight']));
    } else {
      this.audioFrame(false);
    }

    const flash = this.hud['jetFlash'];
    if (flash) flash.style.opacity = String(this.warpFlash * 0.85);
    const dmgEl = this.hud['jetDamage'];
    if (dmgEl) {
      this.damageFlash = Math.max(0, this.damageFlash - dt * 0.7);
      const lowHull = this.hull < 30 ? 0.25 + 0.2 * Math.sin(performance.now() * 0.006) : 0;
      dmgEl.style.opacity = String(clampf(this.damageFlash * 0.9 + lowHull, 0, 1));
    }
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0 && this.hud['jetToast']) this.hud['jetToast'].style.opacity = '0';
    }
  }

  private emitEngineTrail(dt: number): void {
    const ctx = this.ctx;
    const keys = ctx.keys;
    const fwd = dirFromAngles(this.yaw, this.pitch, _v5);
    const thrustOn = !!(keys['KeyW'] || keys['ArrowUp']);
    if (thrustOn && this.throttle > 0.15) {
      this.emitAcc += dt * (26 + this.throttle * 46);
      const boostNow = !!(keys['ShiftLeft'] || keys['ShiftRight']) && this.fuel > 0.5;
      while (this.emitAcc >= 1) {
        this.emitAcc -= 1;
        _v1.copy(this.jetPos).addScaledVector(fwd, -0.32);
        _v1.x += (Math.random() - 0.5) * 0.02;
        _v1.y += (Math.random() - 0.5) * 0.02;
        _v1.z += (Math.random() - 0.5) * 0.02;
        _v2.copy(this.anchorVel).addScaledVector(this.relVel, 0.25).addScaledVector(fwd, -(0.8 + this.throttle * 1.6 + (boostNow ? 2.2 : 0)));
        if (boostNow) this.spawnParticle(_v1, _v2, 0.55 + Math.random() * 0.4, 0.45, 0.65, 1.0, 0.15);
        else this.spawnParticle(_v1, _v2, 0.5 + Math.random() * 0.45, 1.0, 0.48, 0.14, 0.15);
      }
    }
    if (Math.abs(this.bank) > 0.45 && this.relVel.length() > 18) {
      this.contrailAcc += dt * 34;
      _e.set(-this.pitch, this.yaw, this.bank);
      _q.setFromEuler(_e);
      while (this.contrailAcc >= 1) {
        this.contrailAcc -= 1;
        const side = Math.random() < 0.5 ? 0.2 : -0.2;
        _v3.set(side, 0, -0.12).applyQuaternion(_q).add(this.jetPos);
        _v2.copy(this.anchorVel).addScaledVector(this.relVel, 0.55);
        this.spawnParticle(_v3, _v2, 1.1 + Math.random() * 0.7, 0.35, 0.5, 0.75, 0.1);
      }
    }
  }

  private updateParticles(dt: number): void {
    if (!this.particles) return;
    const posAttr = this.particles.geo.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = this.particles.geo.getAttribute('color') as THREE.BufferAttribute;
    for (let i = 0; i < this.particles.pool.length; i++) {
      const p = this.particles.pool[i];
      if (!p.alive) { posAttr.setXYZ(i, 0, -99999, 0); continue; }
      p.life -= dt;
      if (p.life <= 0) { p.alive = false; posAttr.setXYZ(i, 0, -99999, 0); colAttr.setXYZ(i, 0, 0, 0); continue; }
      if (p.drag) p.vel.multiplyScalar(Math.exp(-dt * p.drag));
      p.pos.addScaledVector(p.vel, dt);
      posAttr.setXYZ(i, p.pos.x, p.pos.y, p.pos.z);
      const f = Math.pow(p.life / p.maxLife, 1.4);
      colAttr.setXYZ(i, p.r * f, p.g * f, p.b * f);
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  private updateComet(dt: number): void {
    if (!this.cometGroup || !this.cometComa || !this.cometTail || !this.cometHolder) return;
    this.cometPosAbs(_v1);
    this.cometGroup.position.copy(_v1);
    const distAU = _v1.length() / AU_UNITS;
    const camD = _v1.distanceTo(this.ctx.cameraState.pos);
    let comaScale = clampf(camD * 0.035, 0.05, 900);
    comaScale = Math.min(comaScale, clampf(420 / Math.max(0.4, distAU), 0.05, 420));
    this.cometComa.scale.set(comaScale, comaScale, 1);
    this.cometComa.material.opacity = clampf(1.6 - distAU * 0.09, 0.25, 0.95);
    const tailLen = clampf(500 / Math.pow(Math.max(0.5, distAU), 1.5), 0, 500);
    if (tailLen > 1) {
      this.cometHolder.visible = true;
      _v2.copy(_v1).normalize();
      this.cometHolder.quaternion.setFromUnitVectors(_up, _v2);
      this.cometTail.scale.set(tailLen * 0.05 + 0.4, tailLen, tailLen * 0.05 + 0.4);
      this.cometTail.position.set(0, tailLen * 0.5, 0);
      (this.cometTail.material as THREE.MeshBasicMaterial).opacity = clampf(0.5 - distAU * 0.03, 0.05, 0.4);
    } else {
      this.cometHolder.visible = false;
    }
    this.cometGroup.rotation.y += dt * 0.2;
  }

  /* ============================ HUD ============================ */
  private projectMarker(absPos: THREE.Vector3, el: HTMLElement, labelEl: HTMLElement | null, label: string): void {
    const ctx = this.ctx;
    ctx.camera.updateMatrixWorld();
    const camFwd = ctx.camera.getWorldDirection(_v5);
    _v4.copy(absPos).sub(ctx.cameraState.pos);
    const behind = _v4.dot(camFwd) < 0;
    if (behind) { _v4.x *= -1; _v4.y *= -1; }
    _v4.project(ctx.camera);
    const W = window.innerWidth;
    const H = window.innerHeight;
    const wide = W > 860;
    const mx = wide ? 282 : 54;
    const my = wide ? 210 : 120;
    let x = (_v4.x * 0.5 + 0.5) * W;
    let y = (-_v4.y * 0.5 + 0.5) * H;
    if (behind || _v4.z > 1) y = H - my;
    x = clampf(x, mx, W - mx);
    y = clampf(y, my, H - my);
    el.style.transform = `translate(${x.toFixed(0)}px,${y.toFixed(0)}px)`;
    if (labelEl) labelEl.textContent = label;
  }

  private updateHUD(): void {
    const set = (id: string, txt: string) => { const e = this.hud[id]; if (e) e.textContent = txt; };
    const spd = this.relVel.length() * RAD_KM;
    set('jetSpd', fmtIntID(spd));
    const bar = (id: string, v: number, low: boolean) => {
      const e = this.hud[id];
      if (e) { e.style.width = `${v.toFixed(0)}%`; e.className = low ? 'low' : ''; }
    };
    bar('jetThrBar', this.throttle * 100, false);
    set('jetThrVal', `${Math.round(this.throttle * 100)}%`);
    bar('jetFuelBar', this.fuel, this.fuel < 25);
    set('jetFuelVal', `${Math.round(this.fuel)}%`);
    bar('jetHullBar', this.hull, this.hull < 30);
    set('jetHullVal', `${Math.round(this.hull)}%`);
    set('jetCamLabel', this.camMode === 'cockpit' ? 'KOKPIT' : 'KEJAR');
    if (this.anchor) {
      const distC = this.jetPos.distanceTo(this.anchor.absPos);
      set('jetAnchor', this.anchor.name.toUpperCase() + (this.autopilot ? ' · AUTOPILOT' : ''));
      set('jetAlt', fmtKm(Math.max(0, distC - this.anchor.radiusKm) * RAD_KM));
    }
    set('jetWarpInfo', this.warpCooldown > 0 ? `Warp pendingin… ${Math.ceil(this.warpCooldown)} dtk` : 'Warp siap: tekan X');
    set('jetScore', fmtIntID(this.score));
    set('jetProbes', `${this.probesGot}/10`);
    set('jetTimer', fmtTime(this.missionTime));
    const txt = MISSION_TEXT[Math.min(this.missionIndex, 6)];
    set('jetMissionTitle', txt[0]);
    set('jetMissionDesc', txt[1]);
    const mb = this.hud['jetMissionBar'];
    if (mb) mb.style.width = `${(this.missionProgress() * 100).toFixed(0)}%`;
    const obj = this.getObjective(_v3);
    const marker = this.hud['jetMarker'];
    if (obj.kind !== 'none' && marker) {
      const dd = this.jetPos.distanceTo(obj.pos);
      set('jetMissionDist', `Target: ${obj.label} · jarak ${fmtKm(dd * RAD_KM)}`);
      marker.style.display = 'block';
      this.projectMarker(obj.pos, marker, this.hud['jetMarkerLabel'], `${obj.label} · ${fmtKm(dd * RAD_KM)}`);
    } else {
      set('jetMissionDist', `Patroli bebas. Probe tersisa: ${this.probes.length - this.probesGot}`);
      if (marker) marker.style.display = 'none';
    }
    document.getElementById('jetBtnAuto')?.classList.toggle('on', this.autopilot);
    this.drawRadar();
  }

  private drawRadar(): void {
    const cv = this.hud['jetRadar'] as HTMLCanvasElement | null;
    if (!cv || !(cv instanceof HTMLCanvasElement)) return;
    const ctx2d = cv.getContext('2d');
    if (!ctx2d) return;
    const W = cv.width;
    const cx = W / 2;
    const cy = W / 2;
    const R = W / 2 - 6;
    ctx2d.clearRect(0, 0, W, W);
    ctx2d.beginPath();
    ctx2d.arc(cx, cy, R, 0, Math.PI * 2);
    ctx2d.fillStyle = 'rgba(3,18,26,0.72)';
    ctx2d.fill();
    ctx2d.strokeStyle = 'rgba(90,220,255,0.55)';
    ctx2d.lineWidth = 1.4;
    ctx2d.stroke();
    ctx2d.strokeStyle = 'rgba(90,220,255,0.18)';
    [0.33, 0.66].forEach((f) => { ctx2d.beginPath(); ctx2d.arc(cx, cy, R * f, 0, Math.PI * 2); ctx2d.stroke(); });
    const sa = (performance.now() * 0.001) % (Math.PI * 2);
    ctx2d.strokeStyle = 'rgba(90,220,255,0.35)';
    ctx2d.beginPath();
    ctx2d.moveTo(cx, cy);
    ctx2d.lineTo(cx + Math.cos(sa) * R, cy + Math.sin(sa) * R);
    ctx2d.stroke();

    const fwd = dirFromAngles(this.yaw, this.pitch, _v5);
    const rxv = _v1.set(-fwd.z, 0, fwd.x).normalize();
    const toRadar = (absPos: THREE.Vector3): { x: number; y: number } => {
      _v2.copy(absPos).sub(this.jetPos);
      const d = _v2.length();
      const px = Math.min(R - 3, 13 * Math.log10(1 + d));
      if (d < 1e-6) return { x: cx, y: cy };
      const rightC = _v2.dot(rxv);
      const fwdC = _v2.x * fwd.x + _v2.z * fwd.z;
      const inv = px / d;
      return { x: cx + rightC * inv, y: cy - fwdC * inv };
    };

    for (const def of PLANETS) {
      const b = this.ctx.findBody(def.key);
      if (!b) continue;
      const p = toRadar(b.absPos);
      ctx2d.fillStyle = `#${new THREE.Color(def.color).getHexString()}`;
      ctx2d.beginPath();
      ctx2d.arc(p.x, p.y, def.radiusKm > 5000 ? 3.2 : 2.2, 0, Math.PI * 2);
      ctx2d.fill();
    }
    const ps = toRadar(_v3.set(0, 0, 0));
    ctx2d.fillStyle = '#ffd76a';
    ctx2d.beginPath(); ctx2d.arc(ps.x, ps.y, 3.4, 0, Math.PI * 2); ctx2d.fill();

    this.stationPos(_v3);
    const pst = toRadar(_v3);
    ctx2d.strokeStyle = '#51ff9e';
    ctx2d.lineWidth = 1.4;
    ctx2d.strokeRect(pst.x - 3.4, pst.y - 3.4, 6.8, 6.8);

    ctx2d.fillStyle = '#ffc84d';
    for (const pr of this.probes) {
      if (pr.got) continue;
      this.probePos(pr.def, _v3);
      const pp = toRadar(_v3);
      ctx2d.fillRect(pp.x - 1.6, pp.y - 1.6, 3.2, 3.2);
    }

    const obj = this.getObjective(_v3);
    if (obj.kind !== 'none') {
      const po = toRadar(obj.pos);
      const rr = Math.max(3, 5 + 2.4 * Math.sin(performance.now() * 0.008));
      ctx2d.strokeStyle = '#ff5d7a';
      ctx2d.lineWidth = 1.8;
      ctx2d.beginPath(); ctx2d.arc(po.x, po.y, rr, 0, Math.PI * 2); ctx2d.stroke();
    }

    ctx2d.fillStyle = '#7df3ff';
    ctx2d.beginPath();
    ctx2d.moveTo(cx, cy - 6);
    ctx2d.lineTo(cx - 4.4, cy + 5);
    ctx2d.lineTo(cx + 4.4, cy + 5);
    ctx2d.closePath();
    ctx2d.fill();
    ctx2d.fillStyle = 'rgba(160,230,255,0.9)';
    ctx2d.font = '9px monospace';
    ctx2d.textAlign = 'left';
    ctx2d.fillText('RADAR', 8, 14);
  }
}
