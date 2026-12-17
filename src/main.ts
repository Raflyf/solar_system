/**
 * Solarium v2: titik masuk.
 *
 * Urutan boot: renderer → inti Rust/WASM (fallback TS) → langit Bima Sakti
 * + katalog HYG → planet/bulan/sabuk → UI → kontrol → mode jet → loop.
 * Loop memakai floating origin yang sama seperti versi lama:
 *   computePositions → controller.update (jet di dalamnya) → jet.frame →
 *   label/HUD → render.
 */
import * as THREE from 'three';
import { createCtxShell, clampf, dirFromAngles, type Ctx, type RuntimeBody } from './state';
import {
  AU_KM, DEG, J2000_JD, PLANETS, RAD_KM, daysNow, dateToJd, fmtDec, fmtIntID, fmtKm, fmtRA,
  jdToDate, threeDirToRadec, dirToGalactic, galacticBasis,
} from './astro';
import { loadCore } from './wasm';
import { TextureStore } from './textures';
import { buildSky, type SkyBuild, type StarRecord } from './sky';
import { buildPlanets, computePositions, type PlanetsBuild } from './planets';
import { CameraController } from './controls';
import { JetGame } from './jet';
import './style.css';

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemen #${id} tidak ditemukan`);
  return el as T;
}

const CON_FULL: Record<string, string> = {
  Ori: 'Orion', UMa: 'Ursa Major', UMi: 'Ursa Minor', Cas: 'Cassiopeia', And: 'Andromeda',
  Per: 'Perseus', Tau: 'Taurus', Gem: 'Gemini', Cnc: 'Cancer', Leo: 'Leo', Vir: 'Virgo',
  Boo: 'Boötes', CrB: 'Corona Borealis', Her: 'Hercules', Lyr: 'Lyra', Cyg: 'Cygnus',
  Aql: 'Aquila', Sco: 'Scorpius', Sag: 'Sagittarius', Cap: 'Capricornus', Aqr: 'Aquarius',
  Psc: 'Pisces', Ari: 'Aries', Aur: 'Auriga', CMa: 'Canis Major', CMi: 'Canis Minor',
  Car: 'Carina', Cen: 'Centaurus', Cru: 'Crux', Vel: 'Vela', Pup: 'Puppis', Eri: 'Eridanus',
  Tau2: 'Taurus',
};
function conFull(abbr: string): string {
  return CON_FULL[abbr] ?? abbr;
}

const ctx: Ctx = createCtxShell();
let controller: CameraController | null = null;
let sky: SkyBuild | null = null;
let planetsBuild: PlanetsBuild | null = null;
let textures: TextureStore | null = null;
let currentInfoBody: RuntimeBody | null = null;
let currentInfoStar: StarRecord | null = null;

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _fwd = new THREE.Vector3();

function setLoading(pct: number, label: string): void {
  const fill = $<HTMLInputElement>('loaderFill');
  fill.style.width = `${Math.round(pct)}%`;
  $('loaderPct').textContent = `${Math.round(pct)}%`;
  $('loaderTask').textContent = label;
}

function showError(err: unknown): void {
  console.error('[solarium] gagal memulai:', err);
  $('loader').classList.add('done');
  $('errorMsg').textContent = err instanceof Error ? err.message : String(err);
  $('errorBox').classList.remove('hidden-light');
}

/* ============================== label ============================== */
function buildLabels(): void {
  const layer = $('labelLayer');
  for (const b of ctx.bodies) {
    const el = document.createElement('div');
    el.className = 'body-label';
    el.style.display = 'none';
    layer.appendChild(el);
    b.labelEl = el;
  }
  if (!sky) return;
  // label bintang terang
  for (const s of sky.stars) {
    if (s.mag > 2.4 || !s.name) continue;
    const el = document.createElement('div');
    el.className = 'star-label';
    el.textContent = s.name;
    el.style.display = 'none';
    el.dataset['kind'] = 'star';
    layer.appendChild(el);
    starLabelEls.push({ el, star: s });
  }
  for (const g of sky.groups) {
    const el = document.createElement('div');
    el.className = 'const-label';
    el.textContent = g.full || conFull(g.con);
    el.style.display = 'none';
    el.dataset['kind'] = 'const';
    layer.appendChild(el);
    constLabelEls.push({ el, dir: g.centroid });
  }
}
const starLabelEls: { el: HTMLDivElement; star: StarRecord }[] = [];
const constLabelEls: { el: HTMLDivElement; dir: THREE.Vector3 }[] = [];

function projectToScreen(absPos: THREE.Vector3, out: { x: number; y: number; behind: boolean }): void {
  const cs = ctx.cameraState;
  ctx.camera.getWorldDirection(_fwd);
  _v.copy(absPos).sub(cs.pos);
  const behind = _v.dot(_fwd) <= 0;
  if (behind) { out.x = -9999; out.y = -9999; out.behind = true; return; }
  _v.project(ctx.camera);
  out.x = (_v.x * 0.5 + 0.5) * window.innerWidth;
  out.y = (-_v.y * 0.5 + 0.5) * window.innerHeight;
  out.behind = _v.z > 1;
}
const _proj = { x: 0, y: 0, behind: false };

function updateLabels(): void {
  const cs = ctx.cameraState;
  const showBodies = ctx.app.labelsOn;
  const H = window.innerHeight;
  const W = window.innerWidth;
  const tanHalf = Math.tan((ctx.camera.fov * DEG) / 2);
  const camFwd = ctx.camera.getWorldDirection(_fwd);

  interface Disc { x: number; y: number; r: number }
  const discs: Disc[] = [];
  interface Cand { b: RuntimeBody; el: HTMLDivElement; x: number; y: number; rPx: number; distKm: number }
  const cands: Cand[] = [];

  for (const b of ctx.bodies) {
    const el = b.labelEl;
    if (!el) continue;
    _v.copy(b.absPos).sub(cs.pos);
    const dist = _v.length();
    if (_v.dot(camFwd) <= 0) { el.style.display = 'none'; continue; }
    // di mode permukaan, sembunyikan label benda di bawah cakrawala
    const sf = controller?.surface;
    if (sf?.active) {
      const dip = Math.acos(1 / (1 + sf.altFrac));
      _v3.copy(_v).normalize();
      if (Math.asin(clampf(_v3.dot(sf.zenith), -1, 1)) < -dip) { el.style.display = 'none'; continue; }
    }
    _v.project(ctx.camera);
    const x = (_v.x * 0.5 + 0.5) * W;
    const y = (-_v.y * 0.5 + 0.5) * H;
    const rPx = dist > 0 ? (b.radiusKm / dist) * (H / 2) / tanHalf : 0;
    if (_v.z <= 1 && rPx > 2) discs.push({ x, y, r: rPx });
    const surfD = dist - b.radiusKm;
    if (!showBodies || surfD < b.radiusKm * 7 || _v.z > 1 || x < -60 || x > W + 60 || y < -30 || y > H + 30) {
      el.style.display = 'none';
      continue;
    }
    cands.push({ b, el, x, y, rPx, distKm: dist * RAD_KM });
  }

  // prioritas: fokus > Matahari > cakram terbesar; label yang tumpang tindih disembunyikan
  const prio = (b: RuntimeBody) => (b === cs.target ? 0 : b.kind === 'sun' ? 1 : 2);
  cands.sort((a, c) => prio(a.b) - prio(c.b) || c.rPx - a.rPx);
  const accepted: { x: number; y: number }[] = [];
  for (const c of cands) {
    const overlap = accepted.some((q) => Math.abs(q.x - c.x) < 76 && Math.abs(q.y - c.y) < 24);
    if (overlap) { c.el.style.display = 'none'; continue; }
    accepted.push({ x: c.x, y: c.y });
    c.el.style.display = 'block';
    c.el.style.transform = `translate(${c.x.toFixed(0)}px,${c.y.toFixed(0)}px) translate(-50%,-170%)`;
    const txt = c.distKm < 5e8 ? `${c.b.name}<small>${fmtKm(c.distKm)}</small>` : c.b.name;
    if (c.el.innerHTML !== txt) c.el.innerHTML = txt;
  }

  const insideDisc = (x: number, y: number) => discs.some((d) => Math.hypot(x - d.x, y - d.y) < d.r * 1.05);
  const skyPoint = (dir: THREE.Vector3): { x: number; y: number; behind: boolean } => {
    const behind = dir.dot(camFwd) <= 0;
    _v2.copy(dir).multiplyScalar(830000).project(ctx.camera);
    return { x: (_v2.x * 0.5 + 0.5) * W, y: (-_v2.y * 0.5 + 0.5) * H, behind };
  };

  const showStars = ctx.app.starNamesOn && showBodies && !!sky;
  const daySkyHide = !!controller?.surface.active && controller.surface.sunAltDeg > 2;
  const belowHorizon = (dir: THREE.Vector3): boolean => {
    const sf = controller?.surface;
    if (!sf?.active) return false;
    const dip = Math.acos(1 / (1 + sf.altFrac));
    return Math.asin(clampf(dir.dot(sf.zenith), -1, 1)) < -dip;
  };
  for (const { el, star } of starLabelEls) {
    if (!showStars || daySkyHide) { el.style.display = 'none'; continue; }
    const pt = skyPoint(star.dir);
    if (pt.behind || belowHorizon(star.dir) || insideDisc(pt.x, pt.y)) { el.style.display = 'none'; continue; }
    el.style.display = 'block';
    el.style.transform = `translate(${pt.x.toFixed(0)}px,${pt.y.toFixed(0)}px) translate(10px,-50%)`;
  }
  const showConst = ctx.app.constellationsOn && showBodies && !!sky && !controller?.surface.active;
  for (const { el, dir } of constLabelEls) {
    if (!showConst || daySkyHide) { el.style.display = 'none'; continue; }
    const pt = skyPoint(dir);
    if (pt.behind || belowHorizon(dir) || insideDisc(pt.x, pt.y)) { el.style.display = 'none'; continue; }
    el.style.display = 'block';
    el.style.transform = `translate(${pt.x.toFixed(0)}px,${pt.y.toFixed(0)}px) translate(-50%,-50%)`;
  }
}

/* ============================== daftar benda & panel info ============================== */
function buildBodyList(): void {
  const list = $('bodyList');
  list.innerHTML = '';
  const mkItem = (b: RuntimeBody, num?: number, sub = false): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.className = 'body-item' + (sub ? ' sub' : '');
    btn.dataset['bodyId'] = b.id;
    const col = new THREE.Color(b.colorHex).getHexString();
    btn.innerHTML = `<span class="dot" style="background:#${col}"></span><span>${b.name}</span>${num ? `<span class="num">${num}</span>` : ''}`;
    btn.addEventListener('click', () => controller?.focusBody(b));
    list.appendChild(btn);
    return btn;
  };
  const mkGroup = (txt: string) => {
    const d = document.createElement('div');
    d.className = 'body-group';
    d.textContent = txt;
    list.appendChild(d);
  };
  const sun = ctx.findBody('sun');
  if (sun) { mkGroup('BINTANG'); mkItem(sun); }
  mkGroup('PLANET');
  PLANETS.forEach((p, i) => {
    const b = ctx.findBody(p.key);
    if (!b) return;
    mkItem(b, i + 1);
    const moons = ctx.bodies.filter((m) => m.kind === 'moon' && m.host === b);
    for (const m of moons) mkItem(m, undefined, true);
  });
  $('starCount').textContent = sky
    ? `${fmtIntID(sky.stars.length)} bintang HYG · ${sky.groups.length} rasi. Klik benda di langit juga berfungsi.`
    : '';
}

function updateBodyListActive(): void {
  const targetId = ctx.cameraState.target?.id ?? null;
  document.querySelectorAll('#bodyList .body-item').forEach((el) => {
    el.classList.toggle('active', (el as HTMLElement).dataset['bodyId'] === targetId);
  });
}

function showInfo(body: RuntimeBody): void {
  currentInfoBody = body;
  currentInfoStar = null;
  $('infoPanel').classList.remove('hidden-light');
  $('infoName').textContent = body.name;
  $('infoType').textContent = body.kind === 'sun' ? 'Bintang' : body.kind === 'moon' ? 'Satelit alami' : 'Planet';
  const table = $('infoTable');
  table.innerHTML = '';
  for (const [k, v] of body.info) {
    const tr = document.createElement('tr');
    const td1 = document.createElement('td');
    const td2 = document.createElement('td');
    td1.textContent = k;
    td2.textContent = v;
    tr.append(td1, td2);
    table.appendChild(tr);
  }
  ($('btnMoons') as HTMLButtonElement).style.display = body.kind === 'planet' ? '' : 'none';
  const btnSurface = $('btnSurface') as HTMLButtonElement;
  btnSurface.style.display = body.kind === 'sun' ? 'none' : '';
}
function hideInfo(): void {
  currentInfoBody = null;
  currentInfoStar = null;
  $('infoPanel').classList.add('hidden-light');
}
function showStarInfo(star: StarRecord): void {
  currentInfoStar = star;
  currentInfoBody = null;
  $('infoPanel').classList.remove('hidden-light');
  $('infoName').textContent = star.name || `Bintang ${conFull(star.con)}`;
  $('infoType').textContent = 'Bintang';
  const { raDeg, decDeg } = threeDirToRadec(star.dir);
  const rows: [string, string][] = [
    ['Magnitudo tampak', star.mag.toFixed(2).replace('.', ',')],
    ['Spektrum', star.spect || '-'],
    ['Rasi', star.con ? conFull(star.con) : '-'],
    ['Asensio rekta (J2000)', fmtRA(raDeg)],
    ['Deklinasi (J2000)', fmtDec(decDeg)],
  ];
  if (star.bayer) rows.splice(2, 0, ['Penunjukan Bayer', star.bayer]);
  if (star.distPc > 0) {
    const pcTxt = star.distPc.toLocaleString('id-ID', { maximumFractionDigits: star.distPc < 10 ? 2 : 0 });
    const lyTxt = (star.distPc * 3.26156).toLocaleString('id-ID', { maximumFractionDigits: star.distPc < 10 ? 1 : 0 });
    rows.push(['Jarak', `${pcTxt} parsec · ${lyTxt} tahun cahaya`]);
  }
  const table = $('infoTable');
  table.innerHTML = '';
  for (const [k, v] of rows) {
    const tr = document.createElement('tr');
    const td1 = document.createElement('td');
    const td2 = document.createElement('td');
    td1.textContent = k;
    td2.textContent = v;
    tr.append(td1, td2);
    table.appendChild(tr);
  }
  ($('btnMoons') as HTMLButtonElement).style.display = 'none';
  ($('btnSurface') as HTMLButtonElement).style.display = 'none';
}

/* ============================== HUD bawah ============================== */
let hudTick = 0;
function updateBottomHud(dt: number): void {
  hudTick += dt;
  if (hudTick < 0.25) return;
  hudTick = 0;
  const cs = ctx.cameraState;
  const jd = J2000_JD + ctx.app.days;
  const date = jdToDate(jd);
  const months = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const daysId = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  $('dateLabel').textContent = `${daysId[date.getUTCDay()]}, ${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()} · ${hh}:${mm} UTC`;
  const dateEl = $('dateInput') as HTMLInputElement;
  if (document.activeElement !== dateEl) {
    dateEl.value = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
  }

  // status kamera
  let mode = 'Terbang bebas';
  if (controller?.surface.active) mode = `Di permukaan ${controller.surface.body?.name ?? ''}`;
  else if (ctx.jet?.flying) mode = 'Mode jet JF-01';
  else if (cs.target) {
    const dKm = Math.max(0, (cs.followDist - cs.target.radiusKm) * RAD_KM);
    mode = `Mengikuti ${cs.target.name} · ketinggian ${fmtKm(dKm)}`;
  }
  updateSurfaceBar();
  $('hudInfo').textContent = `${mode} · ${Math.round(ctx.app.fps)} FPS`;

  // info langit: galaksi pada pusat pandangan + bintang terang terdekat + fase Bulan
  if (sky) {
    ctx.camera.getWorldDirection(_fwd);
    const gal = dirToGalactic(_fwd, sky.basis);
    let starTxt = '';
    let bestDot = Math.cos(9 * DEG);
    let bestStar: StarRecord | null = null;
    for (const s of sky.stars) {
      if (s.mag > 3 || !s.name || s.name === 'Sol') continue;
      const dot = s.dir.dot(_fwd);
      if (dot > bestDot) { bestDot = dot; bestStar = s; }
    }
    if (bestStar) starTxt = ` · Terang di pandangan: <b>${bestStar.name}</b> (mag ${bestStar.mag.toFixed(1).replace('.', ',')})`;
    const earth = ctx.findBody('earth');
    const moon = ctx.findBodyByName('Bulan');
    let phaseTxt = '';
    if (earth && moon) {
      _v.copy(earth.absPos).sub(moon.absPos).normalize();
      _v2.set(0, 0, 0).sub(moon.absPos).normalize();
      const illum = (1 + _v.dot(_v2)) / 2;
      const pct = Math.round(illum * 100);
      let name = 'Baru';
      if (pct > 97) name = 'Purnama';
      else if (pct > 3 && pct < 47) name = 'Sabit';
      else if (pct >= 47 && pct <= 53) name = 'Separuh';
      else if (pct > 53) name = 'Cembung';
      phaseTxt = ` · Bulan: ${name} ${pct}%`;
    }
    // gerhana pendekatan dari geometri model saat ini + rentang validitas JPL
    let eclipseTxt = '';
    if (earth && moon) {
      _v.copy(moon.absPos).sub(earth.absPos).normalize();
      _v2.copy(earth.absPos).multiplyScalar(-1).normalize();
      const sepDeg = (Math.acos(clampf(_v.dot(_v2), -1, 1)) * 180) / Math.PI;
      const moonLatDeg = (Math.asin(clampf(_v.y, -1, 1)) * 180) / Math.PI;
      if (sepDeg < 1.3 && Math.abs(moonLatDeg) < 1.3) eclipseTxt = ' · <b>Gerhana Matahari (sekitar hari ini)</b>';
      else if (sepDeg > 178.7 && Math.abs(moonLatDeg) < 1.3) eclipseTxt = ' · <b>Gerhana Bulan (sekitar hari ini)</b>';
    }
    const yrNow = date.getUTCFullYear();
    const rangeTxt = yrNow < 1800 || yrNow > 2050 ? ' · Di luar rentang JPL 1800–2050 (akurasi menurun)' : '';
    $('skyInfo').innerHTML = `Pandangan l=${gal.lDeg.toFixed(0)}° b=${gal.bDeg >= 0 ? '+' : ''}${gal.bDeg.toFixed(0)}° (galaksi)${starTxt}${phaseTxt}${eclipseTxt}${rangeTxt}`;
  }
}

/* ============================== pencarian ============================== */
function wireSearch(): void {
  const input = $<HTMLInputElement>('searchInput');
  const box = $('searchResults');
  const fmtStar = (s: StarRecord) => s.spect || conFull(s.con);
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    box.innerHTML = '';
    if (q.length < 2) { box.classList.add('hidden-light'); return; }
    const rows: { name: string; meta: string; act: () => void }[] = [];
    for (const b of ctx.bodies) {
      if (b.name.toLowerCase().includes(q)) {
        rows.push({
          name: b.name,
          meta: b.kind === 'planet' ? 'Planet' : b.kind === 'moon' ? 'Satelit' : 'Bintang',
          act: () => controller?.focusBody(b),
        });
      }
    }
    if (sky) {
      for (const s of sky.stars) {
        if (!s.name || s.mag > 5.5) continue;
        if (s.name.toLowerCase().includes(q)) {
          rows.push({
            name: s.name,
            meta: `Bintang · mag ${s.mag.toFixed(1).replace('.', ',')} · ${fmtStar(s)}`,
            act: () => focusStar(s),
          });
        }
        if (rows.length > 14) break;
      }
    }
    rows.slice(0, 12).forEach((r) => {
      const btn = document.createElement('button');
      btn.innerHTML = `<span class="sr-name"></span><span class="sr-meta"></span>`;
      btn.querySelector('.sr-name')!.textContent = r.name;
      btn.querySelector('.sr-meta')!.textContent = r.meta;
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        box.classList.add('hidden-light');
        input.value = '';
        r.act();
      });
      box.appendChild(btn);
    });
    box.classList.toggle('hidden-light', rows.length === 0);
  });
  input.addEventListener('blur', () => setTimeout(() => box.classList.add('hidden-light'), 160));
}

/* ---- marker seleksi bintang ---- */
let starMarker: THREE.Sprite | null = null;
let selectedStar: StarRecord | null = null;

function makeRingTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(255,215,106,0.95)';
  g.lineWidth = 7;
  g.shadowColor = 'rgba(255,190,60,0.9)';
  g.shadowBlur = 12;
  g.beginPath();
  g.arc(64, 64, 46, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = 'rgba(255,240,200,0.95)';
  g.beginPath();
  g.arc(64, 64, 5, 0, Math.PI * 2);
  g.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function initStarMarker(): void {
  starMarker = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeRingTexture(), transparent: true, depthWrite: false, toneMapped: false, opacity: 0.95,
  }));
  starMarker.visible = false;
  starMarker.renderOrder = 8;
  ctx.skyGroup.add(starMarker);
}

function selectStar(star: StarRecord): void {
  selectedStar = star;
  if (starMarker) {
    starMarker.position.copy(star.dir).multiplyScalar(830000);
    starMarker.visible = true;
  }
  showStarInfo(star);
}

function updateStarMarker(now: number): void {
  if (!starMarker || !starMarker.visible) return;
  const size = (2 * 830000 * Math.tan((ctx.camera.fov * DEG) / 2) * 34) / Math.max(1, window.innerHeight);
  starMarker.scale.set(size, size, 1);
  (starMarker.material as THREE.SpriteMaterial).opacity = 0.78 + 0.22 * Math.sin(now * 0.005);
}

function focusStar(star: StarRecord): void {
  if (ctx.jet?.flying) {
    showInfoStarOnly(star);
    return;
  }
  if (controller?.surface.active) controller.exitSurface(false);
  const cs = ctx.cameraState;
  const yaw = Math.atan2(star.dir.x, star.dir.z);
  const pitch = Math.asin(clampf(star.dir.y, -1, 1));
  cs.target = null;
  controller?.startTransition(cs.pos.clone(), yaw, pitch, 1.2);
  showStarInfo(star);
}
function showInfoStarOnly(star: StarRecord): void {
  showStarInfo(star);
}

/* ============================== UI & pintasan ============================== */
/* ============================== permukaan (POV) ============================== */
const SURFACE_PRESETS: Record<string, [string, number, number][]> = {
  earth: [
    ['Cianjur, Jawa Barat', -6.82, 107.14],
    ['Jakarta', -6.2, 106.85],
    ['Bandung', -6.92, 107.61],
    ['Surabaya', -7.25, 112.75],
    ['Medan', 3.59, 98.67],
    ['Makassar', -5.14, 119.4],
    ['Denpasar, Bali', -8.65, 115.21],
    ['Jayapura, Papua', -2.55, 140.7],
    ['Gunung Everest', 27.99, 86.93],
  ],
  'earth:Bulan': [
    ['Apollo 11 (Mare Tranquillitatis)', 0.67, 23.47],
    ['Apollo 17 (Taurus–Littrow)', 20.19, 30.77],
    ['Kawah Tycho', -43.3, -11.4],
  ],
  mars: [
    ['Kawah Gale (Curiosity)', -4.6, 137.4],
    ['Kawah Jezero (Perseverance)', 18.44, 77.45],
    ['Olympus Mons', 18.65, -133.8],
    ['Valles Marineris', -14, -59],
  ],
  mercury: [
    ['Caloris Planitia', 30.5, -170],
    ['Kawah Rachmaninoff', 27.7, 57.6],
  ],
  venus: [
    ['Maxwell Montes', 65.2, 3.3],
    ['Lada Terra', -50, 20],
  ],
  'jupiter:Io': [
    ['Loki Patera', 13.0, 308.8],
    ['Pele', -18.7, 255.3],
  ],
  'jupiter:Europa': [
    ['Conamara Chaos', 9.0, 274.0],
    ['Thera Macula', -47.0, 181.0],
  ],
  'jupiter:Ganymede': [
    ['Galileo Regio', 32.0, -150.0],
    ['Uruk Sulcus', 0.8, -160.0],
  ],
  'jupiter:Callisto': [
    ['Valhalla', 14.0, -56.0],
    ['Asgard', 30.0, -140.0],
  ],
  'saturn:Titan': [
    ['Lokasi pendaratan Huygens', -10.3, 167.3],
    ['Kraken Mare', 68.0, 40.0],
  ],
  'saturn:Iapetus': [
    ['Cassini Regio', 0.0, -90.0],
    ['Wilayah terang', 0.0, 90.0],
  ],
  'mars:Phobos': [
    ['Kawah Stickney', 1.0, 49.0],
  ],
  'neptune:Triton': [
    ['Cantaloupe Terrain', 30.0, 30.0],
  ],
};

function defaultSurfaceLatLon(body: RuntimeBody): [number, number] {
  const list = SURFACE_PRESETS[body.key];
  if (list && list.length) return [list[0]![1], list[0]![2]];
  return [0, 0];
}

const ALT_MIN = 1e-6;
const ALT_MAX = 0.5;
function altToSlider(frac: number): number {
  return Math.round(((Math.log(frac) - Math.log(ALT_MIN)) / (Math.log(ALT_MAX) - Math.log(ALT_MIN))) * 1000);
}
function sliderToAlt(v: number): number {
  return Math.exp(Math.log(ALT_MIN) + (v / 1000) * (Math.log(ALT_MAX) - Math.log(ALT_MIN)));
}

function setupSurfaceBarFor(body: RuntimeBody): void {
  $('sbBody').textContent = body.name.toUpperCase();
  const list = SURFACE_PRESETS[body.key] ?? [];
  const row = $('sbPresetRow') as HTMLElement;
  row.style.display = list.length ? '' : 'none';
  const sel = $<HTMLSelectElement>('sbPreset');
  sel.innerHTML = '';
  for (const [name, lat, lon] of list) {
    const opt = document.createElement('option');
    opt.textContent = name;
    opt.value = `${lat},${lon}`;
    sel.appendChild(opt);
  }
  const altEl = $<HTMLInputElement>('sbAlt');
  if (controller) altEl.value = String(altToSlider(controller.surface.altFrac));
  const latEl = $<HTMLInputElement>('sbLat');
  const lonEl = $<HTMLInputElement>('sbLon');
  if (controller) {
    latEl.value = String(controller.surface.lat);
    lonEl.value = String(controller.surface.lon);
  }
  // Slider waktu POV selalu relatif terhadap saat masuk permukaan.
  scrubAnchor = ctx.app.days;
  $<HTMLInputElement>('sbScrub').value = '0';
  $('sbScrubLabel').textContent = 'hari ini';
  // Isi label (ketinggian, lintang, bujur) segera, tanpa menunggu frame
  // render berikutnya.
  updateSurfaceBar();
}

function updateSurfaceBar(): void {
  if (!controller?.surface.active) return;
  const s = controller.surface;
  const latEl = $<HTMLInputElement>('sbLat');
  const lonEl = $<HTMLInputElement>('sbLon');
  if (document.activeElement !== latEl) latEl.value = String(s.lat);
  if (document.activeElement !== lonEl) lonEl.value = String(s.lon);
  const altEl = $<HTMLInputElement>('sbAlt');
  if (document.activeElement !== altEl) altEl.value = String(altToSlider(s.altFrac));
  const altKm = s.altFrac * (s.body?.radiusKm ?? 1) * RAD_KM;
  $('sbAltVal').textContent = altKm < 1 ? `${Math.max(1, Math.round(altKm * 1000))} m` : fmtKm(altKm);
  $('sbLatVal').textContent = `${Math.abs(s.lat).toFixed(1)}° ${s.lat >= 0 ? 'LU' : 'LS'}`;
  $('sbLonVal').textContent = `${Math.abs(s.lon).toFixed(1)}° ${s.lon >= 0 ? 'BT' : 'BB'}`;
  const azDeg = ((s.az * 180) / Math.PI % 360 + 360) % 360;
  const cardinals = ['Utara', 'Timur Laut', 'Timur', 'Tenggara', 'Selatan', 'Barat Daya', 'Barat', 'Barat Laut'];
  $('sbCompass').textContent = `${cardinals[Math.round(azDeg / 45) % 8]} ${azDeg.toFixed(0)}°`;
  const raObs = threeDirToRadec(s.zenith).raDeg;
  const raSun = threeDirToRadec(s.sunDir).raDeg;
  let dh = (raObs - raSun) % 360;
  if (dh < 0) dh += 360;
  const solarHour = (12 + dh / 15) % 24;
  const hh = Math.floor(solarHour);
  const mm = Math.floor((solarHour - hh) * 60);
  $('sbLocalTime').textContent = `Waktu matahari ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  $('sbSunAlt').textContent = s.sunAltDeg < 0
    ? `Matahari ${s.sunAltDeg.toFixed(0)}° · malam`
    : `Matahari ${s.sunAltDeg.toFixed(0)}°`;
  const srcEl = $('sbSource');
  if (s.loading) {
    srcEl.textContent = s.textureSource
      ? `Tekstur: ${s.textureSource} · menyempurnakan detail…`
      : 'Tekstur: memuat citra detail permukaan…';
  } else {
    srcEl.textContent = s.textureSource
      ? `Tekstur: ${s.textureSource}`
      : 'Tekstur: peta global NASA (detail tile tidak tersedia di lokasi ini)';
  }
}

function wireSurfaceBarOnce(): void {
  const presetSel = $<HTMLSelectElement>('sbPreset');
  presetSel.addEventListener('change', () => {
    if (!controller?.surface.active) return;
    const [latRaw, lonRaw] = presetSel.value.split(',').map(Number);
    if (!Number.isFinite(latRaw) || !Number.isFinite(lonRaw)) return;
    controller.surface.lat = clampf(latRaw, -85, 85);
    controller.surface.lon = ((lonRaw + 540) % 360) - 180;
  });
  $<HTMLInputElement>('sbLat').addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (controller?.surface.active && Number.isFinite(v)) controller.surface.lat = clampf(v, -85, 85);
  });
  $<HTMLInputElement>('sbLon').addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (controller?.surface.active && Number.isFinite(v)) controller.surface.lon = ((v + 540) % 360) - 180;
  });
  $<HTMLInputElement>('sbAlt').addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (controller?.surface.active && Number.isFinite(v)) controller.surface.altFrac = sliderToAlt(v);
  });
  $('sbExit').addEventListener('click', () => controller?.exitSurface(true));
  const sbScrub = $<HTMLInputElement>('sbScrub');
  sbScrub.addEventListener('input', () => {
    const v = Number(sbScrub.value) / 1000;
    const off = Math.sign(v) * (Math.exp(Math.abs(v) * Math.log(73001)) - 1);
    ctx.app.days = scrubAnchor + off;
    $('sbScrubLabel').textContent = scrubText(off);
  });
  sbScrub.addEventListener('pointerdown', () => { scrubbing = true; });
  window.addEventListener('pointerup', () => { scrubbing = false; });
  // Setelah slider/select dilepas, kembalikan fokus agar WASD bekerja.
  for (const id of ['sbPreset', 'sbLat', 'sbLon', 'sbAlt', 'sbScrub']) {
    $(id).addEventListener('change', (e) => (e.target as HTMLElement).blur());
  }
  $('btnSurface').addEventListener('click', () => {
    const b = currentInfoBody ?? ctx.cameraState.target;
    if (!b || !controller || b.kind === 'sun') return;
    const def = defaultSurfaceLatLon(b);
    controller.enterSurface(b, def[0], def[1]);
  });
}

function scrubText(off: number): string {
  const a = Math.abs(off);
  if (a < 0.05) return 'hari ini';
  if (a < 1) return `${(off * 24).toFixed(0).replace('-', '−')} jam`;
  if (a < 400) return `${off.toFixed(0).replace('-', '−')} hari`;
  return `${(off / 365.25).toFixed(1).replace('-', '−').replace('.', ',')} tahun`;
}

let scrubbing = false;
let scrubAnchor = daysNow();

function wireUI(): void {
  const app = ctx.app;
  const btnToggle = (id: string, initial: boolean, fn: (on: boolean) => void) => {
    const el = $(id);
    let on = initial;
    el.classList.toggle('on', on);
    el.addEventListener('click', () => { on = !on; el.classList.toggle('on', on); fn(on); });
    return () => on;
  };
  btnToggle('btnLabels', app.labelsOn, (on) => { app.labelsOn = on; });
  btnToggle('btnOrbits', app.orbitsOn, (on) => {
    app.orbitsOn = on;
    for (const b of ctx.bodies) if (b.orbitLine) b.orbitLine.visible = on;
  });
  btnToggle('btnConsts', app.constellationsOn, (on) => {
    app.constellationsOn = on;
    if (sky) sky.lines.visible = on;
  });
  btnToggle('btnMilkyway', app.milkywayOn, (on) => {
    app.milkywayOn = on;
    if (sky) sky.milkyway.visible = on;
  });
  btnToggle('btnStarNames', app.starNamesOn, (on) => { app.starNamesOn = on; });

  const qBtn = $<HTMLButtonElement>('btnQuality');
  let qualityBusy = false;
  qBtn.addEventListener('click', async () => {
    if (qualityBusy || !planetsBuild || !textures || !sky) return;
    qualityBusy = true;
    qBtn.disabled = true;
    const prev = app.qualityTier;
    const next = prev === 'hi' ? 'lo' : 'hi';
    qBtn.textContent = 'Memuat tekstur…';
    try {
      app.qualityTier = next;
      await planetsBuild.setQuality(next);
      controller?.refreshSurface();
      const mwFile = 'milkyway_eso.jpg';
      const tex = await textures.loadSprite(mwFile);
      tex.wrapS = THREE.RepeatWrapping;
      const mat = sky.milkyway.material as THREE.ShaderMaterial;
      mat.uniforms['uMap']!.value = tex;
      qBtn.textContent = next === 'hi' ? 'Kualitas: Tinggi' : 'Kualitas: Ringan';
      console.info(`[solarium] kualitas tekstur: ${next}`);
    } catch (err) {
      app.qualityTier = prev;
      qBtn.textContent = prev === 'hi' ? 'Kualitas: Tinggi' : 'Kualitas: Ringan';
      console.warn('[solarium] ganti kualitas gagal:', err);
    } finally {
      qualityBusy = false;
      qBtn.disabled = false;
    }
  });

  const tourBtn = $('btnTour');
  tourBtn.addEventListener('click', () => {
    if (!controller) return;
    if (controller.tour.active) controller.stopTour();
    else controller.startTour();
  });
  window.addEventListener('sol-tour', (e) => {
    tourBtn.classList.toggle('on', (e as CustomEvent<boolean>).detail);
  });

  $('btnHelp').addEventListener('click', () => $('helpPanel').classList.toggle('hidden-light'));
  $('btnHelpClose').addEventListener('click', () => $('helpPanel').classList.add('hidden-light'));
  const setUiHidden = (hidden: boolean) => {
    document.body.classList.toggle('ui-hidden', hidden);
    $('btnShowUI').classList.toggle('hidden-light', !hidden);
  };
  $('btnHideUI').addEventListener('click', () => setUiHidden(true));
  $('btnShowUI').addEventListener('click', () => setUiHidden(false));

  const panel = $('bodyPanel');
  const drawer = $('btnDrawer');
  const setPanel = (open: boolean) => {
    panel.style.display = open ? '' : 'none';
    drawer.classList.toggle('hidden-light', open);
  };
  $('btnBodyClose').addEventListener('click', () => setPanel(false));
  drawer.addEventListener('click', () => setPanel(true));
  if (window.innerWidth < 760) setPanel(false);

  $('btnInfoClose').addEventListener('click', () => hideInfo());
  $('btnFocus').addEventListener('click', () => {
    if (currentInfoBody) controller?.focusBody(currentInfoBody);
    else if (currentInfoStar) focusStar(currentInfoStar);
  });
  $('btnMoons').addEventListener('click', () => {
    if (currentInfoBody) controller?.viewMoonSystem(currentInfoBody);
  });
  $('btnFree').addEventListener('click', () => {
    controller?.focusBody(null);
    hideInfo();
  });

  // waktu
  const pauseBtn = $('btnPause');
  const setPaused = (p: boolean) => {
    app.paused = p;
    pauseBtn.textContent = p ? '▶' : '❚❚';
  };
  pauseBtn.addEventListener('click', () => setPaused(!app.paused));
  window.__togglePause = () => setPaused(!app.paused);
  const slider = $<HTMLInputElement>('speedSlider');
  const applySlider = () => {
    const v = Number(slider.value) / 1000;
    app.daysPerSecond = (1 / 86400) * Math.pow(4320000, v);
    const x = app.daysPerSecond * 86400;
    $('speedLabel').textContent = v < 0.01 ? 'waktu nyata'
      : x < 90 ? `${x.toFixed(1).replace('.', ',')}×`
      : x < 3600 ? `${(x / 60).toFixed(1).replace('.', ',')} mnt/dtk`
      : x < 86400 ? `${(x / 3600).toFixed(1).replace('.', ',')} jam/dtk`
      : `${(x / 86400).toFixed(1).replace('.', ',')} hari/dtk`;
  };
  slider.addEventListener('input', applySlider);
  slider.addEventListener('change', () => slider.blur());
  applySlider();
  const scrubEl = $<HTMLInputElement>('timeScrub');
  const scrubLabel = (offDays: number) => {
    const a = Math.abs(offDays);
    const txt = a < 0.05 ? 'hari ini'
      : a < 1 ? `${(offDays * 24).toFixed(0).replace('-', '−')} jam`
      : a < 400 ? `${offDays.toFixed(0).replace('-', '−')} hari`
      : `${(offDays / 365.25).toFixed(1).replace('-', '−').replace('.', ',')} tahun`;
    $('scrubLabel').textContent = offDays >= 0 ? `+${txt}` : txt;
  };
  const resetScrub = () => {
    scrubAnchor = daysNow();
    scrubEl.value = '0';
    scrubLabel(0);
  };
  scrubEl.addEventListener('input', () => {
    const v = Number(scrubEl.value) / 1000;
    const off = Math.sign(v) * (Math.exp(Math.abs(v) * Math.log(73001)) - 1);
    ctx.app.days = scrubAnchor + off;
    scrubLabel(off);
  });
  scrubEl.addEventListener('pointerdown', () => { scrubbing = true; });
  window.addEventListener('pointerup', () => { scrubbing = false; });
  scrubEl.addEventListener('change', () => { scrubbing = false; scrubEl.blur(); });
  $('btnNow').addEventListener('click', () => { ctx.app.days = daysNow(); resetScrub(); });
  const dateInput = $<HTMLInputElement>('dateInput');
  const nowDate = jdToDate(J2000_JD + daysNow());
  dateInput.value = nowDate.toISOString().slice(0, 10);
  dateInput.addEventListener('change', () => dateInput.blur());
  $('btnGoDate').addEventListener('click', () => {
    if (!dateInput.value) return;
    const jd = dateToJd(new Date(`${dateInput.value}T12:00:00Z`));
    if (!Number.isFinite(jd)) return;
    ctx.app.days = jd - J2000_JD;
    dateInput.blur();
  });

  wireSearch();
  wireSurfaceBarOnce();
  wireShortcuts(setPaused, setUiHidden);
}

function wireShortcuts(setPausedUi: (p: boolean) => void, setUiHidden: (h: boolean) => void): void {
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const app = ctx.app;
    if (e.code === 'KeyL') $('btnLabels').click();
    else if (e.code === 'KeyO') $('btnOrbits').click();
    else if (e.code === 'KeyH') setUiHidden(!document.body.classList.contains('ui-hidden'));
    else if (e.code === 'KeyP') setPausedUi(!app.paused);
    else if (e.code === 'Space') {
      if (ctx.jet?.flying) { /* Spasi = rem jet */ }
      else if (ctx.cameraState.target) controller?.focusBody(null);
      else setPausedUi(!app.paused);
    } else if (e.code === 'Digit0' || e.code === 'Numpad0') {
      const b = ctx.findBody('sun');
      if (b) controller?.focusBody(b);
    } else if (e.code === 'KeyM') {
      const b = ctx.cameraState.target ?? currentInfoBody;
      if (b && b.kind === 'planet') controller?.viewMoonSystem(b);
    } else if (e.code === 'KeyT') {
      const di = $<HTMLInputElement>('dateInput');
      di.focus();
      di.select();
    } else if (/^Digit[1-8]$/.test(e.code)) {
      const idx = parseInt(e.code.slice(5), 10) - 1;
      const p = PLANETS[idx];
      if (p) { const b = ctx.findBody(p.key); if (b) controller?.focusBody(b); }
    }
  });
}

declare global {
  interface Window {
    __togglePause?: () => void;
    __solarium?: { ctx: Ctx; controller: CameraController | null; jet: JetGame | null };
  }
}

/* ============================== boot ============================== */
async function boot(): Promise<void> {
  const canvas = $<HTMLCanvasElement>('scene');
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    logarithmicDepthBuffer: true,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, window.innerWidth / Math.max(1, window.innerHeight), 0.0005, 6000000);
  ctx.renderer = renderer;
  ctx.scene = scene;
  ctx.camera = camera;
  scene.add(ctx.worldGroup);
  scene.add(ctx.skyGroup);
  scene.background = new THREE.Color(0x010208);

  const ambient = new THREE.AmbientLight(0x8899bb, 0.85);
  ctx.worldGroup.add(ambient);
  const sunPoint = new THREE.PointLight(0xfff4e2, 2.4, 0, 0);
  ctx.worldGroup.add(sunPoint);

  const params = new URLSearchParams(location.search);
  ctx.app.qualityTier = params.get('quality') === 'lo' ? 'lo' : 'hi';
  if (ctx.app.qualityTier === 'lo') $('btnQuality').textContent = 'Kualitas: Ringan';

  textures = new TextureStore();
  textures.tier = ctx.app.qualityTier;
  textures.setAnisotropy(Math.min(8, renderer.capabilities.getMaxAnisotropy()));

  setLoading(8, 'Memuat inti Rust/WASM…');
  ctx.core = await loadCore();
  console.info(`[solarium] inti komputasi: ${ctx.core ? `Rust/WASM v${ctx.core.version}` : 'TypeScript (fallback)'}`);

  setLoading(18, 'Menyusun langit Bima Sakti & bintang HYG…');
  sky = await buildSky(ctx, textures);
  ctx.skyStars = sky.stars;
  ctx.skyFx = {
    milkyway: sky.milkyway.material as THREE.ShaderMaterial,
    starMat: sky.starMaterial,
  };
  initStarMarker();

  setLoading(30, 'Menata planet dengan tekstur NASA…');
  planetsBuild = await buildPlanets(ctx, textures, (done, total, label) => {
    setLoading(30 + (done / total) * 52, label);
  });

  ctx.app.days = daysNow();
  computePositions(ctx);
  for (const b of ctx.bodies) b.prevPos.copy(b.absPos);

  setLoading(86, 'Menyusun antarmuka…');
  buildLabels();
  buildBodyList();

  controller = new CameraController(ctx, canvas, {
    onFocus(body) {
      updateBodyListActive();
      if (body) {
        selectedStar = null;
        if (starMarker) starMarker.visible = false;
        showInfo(body);
      } else if (!currentInfoStar) hideInfo();
    },
    onStarPick(star) {
      selectStar(star);
    },
    onSurface(active, body) {
      $('surfaceBar').classList.toggle('hidden-light', !active);
      document.body.classList.toggle('surface-active', active);
      if (active && body) setupSurfaceBarFor(body);
      updateStarScale();
    },
    onTourChange(active) {
      window.dispatchEvent(new CustomEvent('sol-tour', { detail: active }));
    },
  });
  const jet = new JetGame(ctx, controller);
  ctx.jet = jet;
  wireUI();
  window.__solarium = { ctx, controller, jet };

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    updateStarScale();
  });

  setLoading(100, 'Siap!');
  ctx.app.ready = true;
  const loader = $('loader');
  loader.classList.add('done');
  setTimeout(() => { loader.style.display = 'none'; }, 700);

  updateStarScale();
  requestAnimationFrame(loop);
}

function updateStarScale(): void {
  if (!sky) return;
  const h = ctx.renderer.domElement.height || window.innerHeight;
  // di permukaan, bintang harus kecil seperti titik, bukan bola cahaya
  const surf = controller?.surface.active ? 0.55 : 1;
  sky.starMaterial.uniforms['uScale']!.value = (h / (2 * Math.tan((ctx.camera.fov * DEG) / 2))) * surf;
}

/* ============================== loop ============================== */
let last = performance.now();
let fpsFrames = 0;
let fpsAcc = 0;
let lastFov = 0;
let labelFrame = 0;

function loop(now: number): void {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
  last = now;
  fpsFrames++;
  fpsAcc += dt;
  if (fpsAcc > 0.5) { ctx.app.fps = fpsFrames / fpsAcc; fpsFrames = 0; fpsAcc = 0; }

  if (!ctx.app.paused && !scrubbing && controller) {
    ctx.app.days += dt * ctx.app.daysPerSecond * controller.effectiveTimeScale();
  }
  computePositions(ctx);
  controller?.update(dt);
  ctx.jet?.frame(dt);
  planetsBuild?.updateSunFx(dt);
  if (Math.abs(ctx.camera.fov - lastFov) > 0.001) {
    lastFov = ctx.camera.fov;
    updateStarScale();
  }
  if (sky) (sky.starMaterial.uniforms['uTime']!.value as number) += dt;
  // label memakai transform DOM; 30 Hz sudah mulus dan menghemat layout
  if ((labelFrame++ & 1) === 0) updateLabels();
  updateStarMarker(now);
  updateBottomHud(dt);
  ctx.renderer.render(ctx.scene, ctx.camera);
}

boot().catch(showError);

// jaga dirFromAngles terpakai dari modul state (dipakai controls & jet)
void dirFromAngles;
void AU_KM;
