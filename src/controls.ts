/**
 * Kontrol kamera: terbang bebas, fokus-mengorbit benda, transisi mulus,
 * tur terpandu, dan sentuh. Kamera selalu di posisi render (0,0,0);
 * dunia (worldGroup) digeser sebesar −cameraState.pos (floating origin)
 * agar presisi float32 tetap terjaga pada skala 1:1.
 *
 * Mode jet (jet.ts) menyisip di sini: cabang terbang-bebas digantikan
 * applyFlight() saat jet aktif, seret mouse membelokkan jet, roda mouse
 * menjadi throttle, dan focusBody() dialihkan menjadi tujuan warp.
 */
import * as THREE from 'three';
import { AU_KM, RAD_KM, DEG } from './astro';
import { clampf, dirFromAngles, type Ctx, type RuntimeBody } from './state';
import type { StarRecord } from './sky';
import { PLANET_FRAG, PLANET_VERT } from './planets';
import { loadPatchTexture } from './surfaceTiles';

const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _tmp = new THREE.Vector3();
const _tmp2 = new THREE.Vector3();
const _tmp3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3();
const _v6 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _m4 = new THREE.Matrix4();
const _cNight = new THREE.Color(0x010208);
const _cTwilight = new THREE.Color(0x46587a);
const _cDay = new THREE.Color(0x7fb2e5);
const _cHaze = new THREE.Color(0x000000);
const _cSunset = new THREE.Color(0xe8905a);

/** Warna langit siang per benda; null = vakum (selalu hitam). */
function _daySkyColor(body: RuntimeBody): THREE.Color | null {
  switch (body.key) {
    case 'earth': return _cDay;
    case 'venus': return new THREE.Color(0xc8a86a);
    case 'mars': return new THREE.Color(0xc98a5a);
    default: return body.name === 'Titan' ? new THREE.Color(0xc9a227) : null;
  }
}

export interface ControlsCallbacks {
  onFocus(body: RuntimeBody | null): void;
  onTourChange(active: boolean): void;
  onStarPick(star: StarRecord): void;
  onSurface(active: boolean, body: RuntimeBody | null): void;
}

export interface SurfaceState {
  active: boolean;
  body: RuntimeBody | null;
  lat: number;
  lon: number;
  az: number;
  el: number;
  fov: number;
  altFrac: number;
  patch: THREE.Mesh | null;
  patchLat: number;
  patchLon: number;
  patchBody: RuntimeBody | null;
  patchGen: number;
  patchSpan: number;
  sunAltDeg: number;
  zenith: THREE.Vector3;
  sunDir: THREE.Vector3;
}

const TOUR_KEYS = ['system', 'earth', 'mars', 'belt', 'jupiter', 'saturn', 'neptune', 'sun'];

export class CameraController {
  tour = { active: false, index: -1, timer: 0, dwell: 14 };
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private moved = 0;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;
  private lastTapT = 0;
  private downT = 0;
  /** pointer-lock mouse steering (mode jet): gerakkan mouse tanpa klik tahan */
  mouseSteerOn = false;
  surface: SurfaceState = {
    active: false, body: null, lat: 0, lon: 0, az: 0, el: 0.06, fov: 55, altFrac: 0.02,
    patch: null, patchLat: 999, patchLon: 999, patchBody: null, patchGen: 0, patchSpan: 34,
    sunAltDeg: 0, zenith: new THREE.Vector3(0, 1, 0), sunDir: new THREE.Vector3(1, 0, 0),
  };
  private lastMousePos: { x: number; y: number } | null = null;
  private lastHoverT = 0;
  private hoverTip: HTMLDivElement | null = null;

  constructor(private ctx: Ctx, private canvas: HTMLCanvasElement, private cb: ControlsCallbacks) {
    this.bindKeyboard();
    this.bindPointer();
  }

  /* ---------------- input ---------------- */
  private isTyping(e: KeyboardEvent): boolean {
    const t = e.target as HTMLElement | null;
    return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }

  private bindKeyboard(): void {
    const ctx = this.ctx;
    window.addEventListener('keydown', (e) => {
      if (this.isTyping(e)) return;
      ctx.keys[e.code] = true;
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') ctx.cameraState.boosting = true;
      const handled = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'];
      if (handled.indexOf(e.code) >= 0) e.preventDefault();
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.code) >= 0) {
        this.stopTour();
      }
      if (e.code === 'Escape') {
        if (this.surface.active) this.exitSurface(true);
        else if (!ctx.jet?.flying) this.focusBody(null);
      }
    });
    window.addEventListener('keyup', (e) => {
      if (this.isTyping(e)) return;
      ctx.keys[e.code] = false;
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') ctx.cameraState.boosting = false;
    });
    window.addEventListener('blur', () => {
      for (const k in ctx.keys) ctx.keys[k] = false;
      ctx.cameraState.boosting = false;
    });
  }

  private bindPointer(): void {
    const ctx = this.ctx;
    const cs = ctx.cameraState;
    const cv = this.canvas;

    cv.addEventListener('pointerdown', (e) => {
      if (ctx.jet?.flying && this.mouseSteerOn && document.pointerLockElement !== cv) {
        this.requestLock();
      }
      try { cv.setPointerCapture(e.pointerId); } catch { /* pointer sintetis */ }
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 1) {
        this.dragging = true;
        this.lastX = e.clientX; this.lastY = e.clientY;
        this.moved = 0; this.downT = performance.now();
      } else if (this.pointers.size === 2) {
        const pts = [...this.pointers.values()];
        this.pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        this.moved = 999; // cegah tap setelah pinch
      }
    });
    cv.addEventListener('pointermove', (e) => {
      // mouse steering mode jet: pointer lock bila tersedia, fallback
      // gerak mouse bebas (tanpa tombol) bila browser menolak lock
      if (ctx.jet?.flying && this.mouseSteerOn && e.pointerType === 'mouse') {
        if (document.pointerLockElement === cv) {
          ctx.jet.drag(e.movementX * 0.75, e.movementY * 0.75);
          this.moved += Math.abs(e.movementX) + Math.abs(e.movementY);
          return;
        }
        if (!e.buttons) {
          if (this.lastMousePos) {
            const dx = e.clientX - this.lastMousePos.x;
            const dy = e.clientY - this.lastMousePos.y;
            if (dx !== 0 || dy !== 0) ctx.jet.drag(dx * 0.6, dy * 0.6);
          }
          this.lastMousePos = { x: e.clientX, y: e.clientY };
          return;
        }
      }
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 2) {
        const pts = [...this.pointers.values()];
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (this.pinchDist > 0 && d > 0) this.applyWheel(this.pinchDist / d);
        this.pinchDist = d;
        this.moved = 999;
        return;
      }
      if (!this.dragging || this.pointers.size !== 1) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX; this.lastY = e.clientY;
      this.moved += Math.abs(dx) + Math.abs(dy);
      if (this.moved > 4) this.stopTour();
      if (this.surface.active) {
        const sens = 0.0032 * clampf(this.surface.fov / 50, 0.02, 1);
        this.surface.az -= dx * sens;
        this.surface.el = clampf(this.surface.el + dy * sens, -1.45, 1.45);
      } else if (ctx.jet?.flying) {
        ctx.jet.drag(dx, dy);
      } else if (cs.target) {
        cs.followYaw -= dx * 0.004;
        cs.followPitch = clampf(cs.followPitch + dy * 0.004, -1.45, 1.45);
      } else {
        cs.yaw -= dx * 0.003;
        cs.pitch = clampf(cs.pitch - dy * 0.003, -1.45, 1.45);
      }
    });
    const endPointer = (e: PointerEvent) => {
      const wasTap = this.pointers.size === 1 && this.moved <= 6 && performance.now() - this.downT < 450;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size === 0) this.dragging = false;
      if (wasTap) {
        const now = performance.now();
        if (now - this.lastTapT < 320 && cs.target && !ctx.jet?.flying) {
          this.focusBody(null); // ketuk dua kali: lepas fokus
          this.lastTapT = 0;
        } else {
          this.lastTapT = now;
          this.pickAt(e.clientX, e.clientY);
        }
      }
    };
    cv.addEventListener('pointerup', endPointer);
    cv.addEventListener('pointercancel', endPointer);

    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      // faktor <1 saat roda digulung ke depan (deltaY negatif) = mendekat
      this.applyWheel(Math.exp(e.deltaY * 0.0013));
    }, { passive: false });

    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === cv;
      document.getElementById('jetBtnMouse')?.classList.toggle('on', locked);
      if (!locked) {
        this.mouseSteerOn = false;
        this.lastMousePos = null;
        this.hideHover();
      }
    });

    // tooltip bintang saat hover (mouse bebas, throttle 90ms)
    cv.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || this.pointers.size > 0 || document.pointerLockElement === cv) return;
      if (ctx.jet?.flying) return;
      const now = performance.now();
      if (now - this.lastHoverT < 90) return;
      this.lastHoverT = now;
      const star = this.starAt(e.clientX, e.clientY);
      this.showHover(star, e.clientX, e.clientY);
    });
    cv.addEventListener('pointerleave', () => this.hideHover());
  }

  private requestLock(): void {
    try {
      const p = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (p && typeof p.catch === 'function') p.catch(() => { /* ditolak browser */ });
    } catch { /* abaikan */ }
  }

  toggleMouseSteer(): void {
    this.mouseSteerOn = !this.mouseSteerOn;
    this.lastMousePos = null;
    if (this.mouseSteerOn) {
      this.requestLock();
    } else if (document.pointerLockElement === this.canvas) {
      document.exitPointerLock();
    }
    document.getElementById('jetBtnMouse')?.classList.toggle('on', this.mouseSteerOn);
  }

  private showHover(star: StarRecord | null, x: number, y: number): void {
    if (!star) { this.hideHover(); return; }
    if (!this.hoverTip) {
      this.hoverTip = document.createElement('div');
      this.hoverTip.className = 'star-tip';
      document.body.appendChild(this.hoverTip);
    }
    const label = star.name || (star.con ? `Bintang ${star.con}` : 'Bintang');
    this.hoverTip.textContent = `${label} · mag ${star.mag.toFixed(1).replace('.', ',')}`;
    this.hoverTip.style.display = 'block';
    this.hoverTip.style.left = `${x + 14}px`;
    this.hoverTip.style.top = `${y + 12}px`;
  }
  private hideHover(): void {
    if (this.hoverTip) this.hoverTip.style.display = 'none';
  }

  private applyWheel(k: number): void {
    const ctx = this.ctx;
    const cs = ctx.cameraState;
    if (this.surface.active) {
      this.surface.fov = clampf(this.surface.fov * k, 0.05, 70);
      return;
    }
    if (ctx.jet?.flying) {
      ctx.jet.wheel(1 / k);
      return;
    }
    if (cs.target) {
      cs.followAutoFit = false;
      const body = cs.target;
      const minD = body.radiusKm * 1.008;
      let maxD = Math.max(body.radiusKm * 4000, (body.def?.radiusKm ?? body.radiusKm) * 60);
      for (const m of ctx.bodies) {
        if (m.kind === 'moon' && m.host === body) {
          maxD = Math.max(maxD, ((m.moonDef?.aKm ?? 0) / RAD_KM) * 3);
        }
      }
      cs.followDist = clampf(cs.followDist * k, minD, maxD);
      cs.userZoomed = true;
    } else {
      cs.baseSpeed = clampf(cs.baseSpeed / k, 0.02, 3000000);
    }
  }

  private pickAt(clientX: number, clientY: number): void {
    const ctx = this.ctx;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    ctx.camera.updateMatrixWorld();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, ctx.camera);
    const hits = ray.intersectObjects(ctx.pickables, false);
    if (hits.length > 0) {
      const id = hits[0].object.userData['bodyId'] as string;
      const b = ctx.bodies.find((x) => x.id === id);
      if (b) { this.focusBody(b); return; }
    }
    // benda jauh hanya tampil sebagai penanda beberapa piksel: cari dari arah klik
    const arahKlik = new THREE.Vector3(ndc.x, ndc.y, 0.5).unproject(ctx.camera).sub(ctx.camera.position).normalize();
    const tolDeg = clampf((22 * (ctx.camera.fov || 55)) / Math.max(1, window.innerHeight), 0.03, 6);
    let best: RuntimeBody | null = null;
    let bestAngle = tolDeg * DEG;
    for (const b of ctx.bodies) {
      if (b.kind === 'sun') continue;
      _tmp.copy(b.absPos).sub(ctx.cameraState.pos);
      const d = _tmp.length();
      if (d < 1e-9) continue;
      const ang = Math.acos(clampf(_tmp.normalize().dot(arahKlik), -1, 1));
      // toleransi dilonggarkan sebesar radius sudut benda yang terlihat
      const bodyTol = Math.atan2(b.radiusKm, d) + 0.002;
      const eff = bestAngle + bodyTol;
      if (ang < eff && ang < bestAngle + tolDeg * DEG + bodyTol) {
        if (!best || ang - bodyTol < bestAngle) { best = b; bestAngle = ang; }
      }
    }
    if (best) { this.focusBody(best); return; }
    // tidak ada benda langit yang kena: cari bintang terdekat dari arah klik
    const star = this.starAt(clientX, clientY);
    if (star) this.cb.onStarPick(star);
  }

  /** Bintang katalog terdekat dengan piksel klik (semua 21 ribu bintang). */
  starAt(clientX: number, clientY: number): StarRecord | null {
    const ctx = this.ctx;
    const stars = ctx.skyStars;
    if (!stars || !stars.length) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0) return null;
    ctx.camera.updateMatrixWorld();
    const camFwd = ctx.camera.getWorldDirection(new THREE.Vector3());
    const v = new THREE.Vector3();
    let bestStar: StarRecord | null = null;
    let bestScore = Infinity;
    for (const s of stars) {
      if (s.dir.dot(camFwd) < 0.72) continue; // di luar ~44° dari pusat pandangan
      v.copy(s.dir).multiplyScalar(830000).project(ctx.camera);
      if (v.z > 1) continue;
      const px = ((v.x + 1) / 2) * rect.width + rect.left;
      const py = ((1 - v.y) / 2) * rect.height + rect.top;
      const distPx = Math.hypot(px - clientX, py - clientY);
      const tol = 12 + clampf(2 - s.mag, 0, 3.5) * 3;
      if (distPx > tol) continue;
      const score = distPx - (2.5 - s.mag) * 1.2;
      if (score < bestScore) { bestScore = score; bestStar = s; }
    }
    return bestStar;
  }

  /* ---------------- fokus & transisi ---------------- */
  focusBody(body: RuntimeBody | null): void {
    const ctx = this.ctx;
    const cs = ctx.cameraState;
    if (body && ctx.jet?.flying) {
      ctx.jet.setDestination(body);
      return;
    }
    if (this.surface.active) {
      if (body && body === this.surface.body) return; // klik tanah sendiri: abaikan
      this.exitSurface(false);
    }
    if (!body) {
      cs.target = null;
      cs.followAutoFit = false;
      if (cs.vel.length() < 1) {
        cs.vel.copy(dirFromAngles(cs.yaw, cs.pitch, _tmp)).multiplyScalar(cs.baseSpeed * 0.4);
      }
      this.cb.onFocus(null);
      return;
    }
    cs.target = body;
    let initial = body.radiusKm * 3.2;
    if (body.kind === 'planet') {
      let farthest = 0;
      for (const m of ctx.bodies) {
        if (m.kind === 'moon' && m.host === body) {
          farthest = Math.max(farthest, (m.moonDef?.aKm ?? 0) / RAD_KM);
        }
      }
      if (farthest > 0) initial = Math.max(initial, farthest * 1.45);
    }
    cs.followDist = Math.max(initial, body.radiusKm * 1.05);
    cs.userZoomed = false;
    cs.followAutoFit = true;
    cs.transition = {
      t: 0, dur: 1.6, fromPos: cs.pos.clone(),
      toYaw: cs.followYaw, toPitch: cs.followPitch,
    };
    this.cb.onFocus(body);
  }

  viewMoonSystem(body: RuntimeBody): void {
    const cs = this.ctx.cameraState;
    this.focusBody(body);
    if (cs.target === body) {
      let farthest = 0;
      for (const m of this.ctx.bodies) {
        if (m.kind === 'moon' && m.host === body) {
          farthest = Math.max(farthest, (m.moonDef?.aKm ?? 0) / RAD_KM);
        }
      }
      if (farthest > 0) {
        cs.followDist = Math.max(body.radiusKm * 1.6, farthest * 1.6);
        cs.followPitch = 0.32;
      }
    }
  }

  startTransition(toPos: THREE.Vector3, yaw: number, pitch: number, dur: number): void {
    const cs = this.ctx.cameraState;
    cs.target = null;
    cs.transition = { t: 0, dur, fromPos: cs.pos.clone(), toYaw: yaw, toPitch: pitch };
    this._pendingTo = toPos.clone();
  }
  private _pendingTo: THREE.Vector3 | null = null;

  anyTransitionActive(): boolean {
    return !!this.ctx.cameraState.transition;
  }

  /* ---------------- tur terpandu ---------------- */
  startTour(): void {
    if (this.ctx.jet?.flying) this.ctx.jet.toggle(false);
    this.tour.active = true;
    this.tour.index = -1;
    this.tour.timer = 0;
    this.nextTourStop();
    this.cb.onTourChange(true);
  }
  stopTour(): void {
    if (!this.tour.active) return;
    this.tour.active = false;
    this.cb.onTourChange(false);
  }
  private nextTourStop(): void {
    const ctx = this.ctx;
    this.tour.index = (this.tour.index + 1) % TOUR_KEYS.length;
    this.tour.timer = 0;
    const key = TOUR_KEYS[this.tour.index];
    if (key === 'system') {
      this.startTransition(new THREE.Vector3(0, 5200, 13500), Math.PI, -0.34, 2.6);
      ctx.cameraState.baseSpeed = 3000;
      return;
    }
    if (key === 'belt') {
      const r = (2.7 * AU_KM) / RAD_KM;
      this.startTransition(new THREE.Vector3(r * 1.3, r * 0.24, r * 0.55), Math.PI * 1.22, -0.12, 2.8);
      ctx.cameraState.baseSpeed = 900;
      return;
    }
    const b = ctx.findBody(key);
    if (b) {
      this.focusBody(b);
      if (key === 'earth') this.viewMoonSystem(b);
    }
  }
  private updateTour(dt: number): void {
    if (!this.tour.active) return;
    this.tour.timer += dt;
    if (this.tour.timer > this.tour.dwell) this.nextTourStop();
  }

  /* ---------------- mode permukaan (POV) ---------------- */
  enterSurface(body: RuntimeBody, lat = 0, lon = 0): void {
    const ctx = this.ctx;
    if (!body || ctx.jet?.flying) return;
    if (this.surface.active) this.exitSurface(false);
    this.stopTour();
    const cs = ctx.cameraState;
    cs.target = null;
    cs.transition = null;
    cs.vel.set(0, 0, 0);
    const s = this.surface;
    s.active = true;
    s.body = body;
    s.lat = clampf(lat, -85, 85);
    s.lon = ((lon + 540) % 360) - 180;
    s.az = 0;
    s.el = 0.06;
    s.fov = 55;
    s.altFrac = 0.0004; // ~2,5 km di Bumi: menapak, bukan melayang jauh
    s.patchLat = 999;
    s.patchLon = 999;
    if (body.atmoMesh) body.atmoMesh.visible = false;
    this.rebuildPatch();
    this.cb.onSurface(true, body);
    this.updateSurface(0);
  }

  exitSurface(restoreFocus = true): void {
    const ctx = this.ctx;
    const s = this.surface;
    if (!s.active) return;
    const body = s.body;
    s.active = false;
    if (s.patch) {
      s.patch.parent?.remove(s.patch);
      s.patch.geometry.dispose();
      (s.patch.userData['fallbackDay'] as THREE.Texture | undefined)?.dispose();
      (s.patch.userData['fallbackNight'] as THREE.Texture | undefined)?.dispose();
      (s.patch.material as THREE.Material).dispose();
      s.patch = null;
    }
    if (body?.atmoMesh) body.atmoMesh.visible = true;
    if (ctx.skyFx) {
      ctx.skyFx.milkyway.uniforms['uOpacity']!.value = 1;
      ctx.skyFx.starMat.uniforms['uOpacity']!.value = 1;
    }
    (ctx.scene.background as THREE.Color)?.set(0x010208);
    if (body?.material?.uniforms['uHazeStrength']) {
      body.material.uniforms['uHazeStrength']!.value = 0;
    }
    if (ctx.camera.fov !== 55 || ctx.camera.near !== 0.0005) {
      ctx.camera.fov = 55;
      ctx.camera.near = 0.0005;
      ctx.camera.updateProjectionMatrix();
    }
    this.cb.onSurface(false, null);
    if (restoreFocus && body) this.focusBody(body);
  }

  /** Span sudut patch yang dibutuhkan pandangan saat ini (derajat).
   * Bergantung ketinggian dan zoom lensa, dengan histeresis 1,8x saat
   * rebuild agar tekstur tidak berganti hanya karena pitch berubah. */
  private patchSpanDeg(): number {
    const s = this.surface;
    const horizonDeg = (Math.acos(1 / (1 + s.altFrac)) * 180) / Math.PI;
    const footDeg = ((2 * s.altFrac * Math.tan((s.fov * DEG) / 2)) / Math.max(0.25, Math.cos(s.el))) * (180 / Math.PI);
    const needHorizon = s.el > -0.35;
    return clampf(Math.max(footDeg * 2.5, needHorizon ? horizonDeg * 1.1 : 0), 0.008, 34);
  }

  private rebuildPatch(): void {
    const ctx = this.ctx;
    const s = this.surface;
    const body = s.body;
    if (!body) return;
    if (s.patch) {
      s.patch.parent?.remove(s.patch);
      s.patch.geometry.dispose();
      (s.patch.userData['fallbackDay'] as THREE.Texture | undefined)?.dispose();
      (s.patch.userData['fallbackNight'] as THREE.Texture | undefined)?.dispose();
      (s.patch.material as THREE.Material).dispose();
      s.patch = null;
    }
    s.patchLat = s.lat;
    s.patchLon = s.lon;
    s.patchBody = body;
    s.patchGen++;
    const gen = s.patchGen;
    // span adaptif mengikuti ketinggian & arah pandang: canvas 2048px
    // selalu menutupi tanah yang terlihat dengan detail tile penuh
    const spanDeg = this.patchSpanDeg();
    s.patchSpan = spanDeg;
    const span = spanDeg * DEG;
    // patch selalu DI BAWAH mata pengamat (fraksi ketinggian 30% dari altFrac)
    const R = body.radiusKm * (1 + s.altFrac * 0.3);
    const phiC = Math.PI + s.lon * DEG;
    const thetaC = (90 - s.lat) * DEG;
    const thetaStart = Math.max(0.015, thetaC - span / 2);
    const thetaLen = Math.min(span, Math.PI - 0.03 - thetaStart);
    const geo = new THREE.SphereGeometry(R, 150, 110, phiC - span / 2, span, thetaStart, thetaLen);
    // UV lokal 0..1 terhadap span patch (lon0 di +X, membesar ke -Z);
    // tekstur global difallback lewat klon dengan repeat/offset yang benar.
    const lonMin = s.lon - spanDeg / 2;
    const latMinEff = Math.max(-90, s.lat - spanDeg / 2);
    const latSpanEff = Math.max(0.01, Math.min(90, s.lat + spanDeg / 2) - latMinEff);
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
    const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i);
      const latDeg = (Math.asin(clampf(v.y / R, -1, 1)) * 180) / Math.PI;
      let phi = Math.atan2(v.z, -v.x);
      if (phi < 0) phi += Math.PI * 2;
      const lonDeg = (phi * 180) / Math.PI - 180;
      const dLon = (((lonDeg - lonMin) % 360) + 360) % 360;
      uvAttr.setXY(i, dLon / spanDeg, (latDeg - latMinEff) / latSpanEff);
    }
    uvAttr.needsUpdate = true;
    const dayTexRaw = body.material?.uniforms['uDay']?.value as THREE.Texture | undefined;
    const nightTexRaw = body.material?.uniforms['uNight']?.value as THREE.Texture | undefined;
    const clonePatchTex = (srcTex: THREE.Texture | undefined): THREE.Texture | null => {
      if (!srcTex) return null;
      const c = srcTex.clone();
      c.repeat.set(spanDeg / 360, latSpanEff / 180);
      c.offset.set((lonMin + 180) / 360, (latMinEff + 90) / 180);
      c.needsUpdate = true;
      return c;
    };
    const fallbackDay = clonePatchTex(dayTexRaw);
    const fallbackNight = body.isEarth ? clonePatchTex(nightTexRaw) : fallbackDay;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uDay: { value: fallbackDay ?? dayTexRaw ?? null },
        uNight: { value: fallbackNight ?? fallbackDay ?? dayTexRaw ?? null },
        uSunPos: { value: ctx.sunRenderPos },
        uAtmoColor: { value: new THREE.Color(0x000000) },
        uAtmoStrength: { value: 0 },
        uSpec: { value: body.def?.spec ?? 0.01 },
        uNightStrength: { value: body.isEarth ? 1 : 0 },
        uCloudOnly: { value: 0 },
        uHazeColor: { value: new THREE.Color(0x000000) },
        uHazeStrength: { value: 0 },
      },
      vertexShader: PLANET_VERT,
      fragmentShader: PLANET_FRAG,
    });
    const patch = new THREE.Mesh(geo, mat);
    patch.renderOrder = 1;
    patch.userData['fallbackDay'] = fallbackDay ?? undefined;
    patch.userData['fallbackNight'] = fallbackNight && fallbackNight !== fallbackDay ? fallbackNight : undefined;
    body.spin.add(patch);
    s.patch = patch;
    // tekstur detail dari tile NASA asli (async; gagal -> tetap peta global)
    loadPatchTexture(body.key, body.name, body.realRadiusKm, s.lat, s.lon, spanDeg)
      .then((tex) => {
        if (tex && s.active && s.patchGen === gen && s.patch === patch) {
          (patch.material as THREE.ShaderMaterial).uniforms['uDay']!.value = tex;
          (patch.material as THREE.ShaderMaterial).uniforms['uDay']!.value.needsUpdate = true;
        }
      })
      .catch(() => { /* tetap peta global */ });
  }

  private updateSurface(dt: number): void {
    const ctx = this.ctx;
    const cs = ctx.cameraState;
    const s = this.surface;
    const body = s.body!;
    const keys = ctx.keys;

    // WASD berpindah tempat di permukaan; panah kiri/kanan memutar pandangan
    if (dt > 0) {
      const rate = (0.5 + s.altFrac * 40) * (keys['ShiftLeft'] || keys['ShiftRight'] ? 4 : 1);
      let dLat = 0, dLon = 0;
      if (keys['KeyW'] || keys['ArrowUp']) dLat += 1;
      if (keys['KeyS'] || keys['ArrowDown']) dLat -= 1;
      if (keys['KeyD']) dLon += 1;
      if (keys['KeyA']) dLon -= 1;
      if (keys['ArrowLeft']) s.az -= dt * 1.4;
      if (keys['ArrowRight']) s.az += dt * 1.4;
      const len = Math.hypot(dLat, dLon);
      if (len > 0) {
        s.lat = clampf(s.lat + (dLat / len) * rate * dt, -85, 85);
        s.lon = ((s.lon + (dLon / len) * rate * dt + 540) % 360) - 180;
      }
    }

    body.spin.getWorldQuaternion(_q1);
    const phi = Math.PI + s.lon * DEG;
    const latR = s.lat * DEG;
    // arah lokal titik pengamat dalam kerangka spin (lon0 di +X)
    _v4.set(-Math.cos(phi) * Math.cos(latR), Math.sin(latR), Math.sin(phi) * Math.cos(latR));
    const zenith = _v5.copy(_v4).applyQuaternion(_q1);
    s.zenith.copy(zenith);
    const east = _v6.set(Math.sin(phi), 0, Math.cos(phi)).applyQuaternion(_q1);
    const north = _tmp.crossVectors(zenith, east).normalize();

    cs.pos.copy(body.absPos).addScaledVector(zenith, body.radiusKm * (1 + s.altFrac));
    cs.vel.set(0, 0, 0);

    // arah pandang dari azimuth/elevasi dalam kerangka pengamat
    const fwd = _tmp3.copy(zenith).multiplyScalar(Math.sin(s.el))
      .addScaledVector(north, Math.cos(s.el) * Math.cos(s.az))
      .addScaledVector(east, Math.cos(s.el) * Math.sin(s.az))
      .normalize();
    const right = _right.crossVectors(fwd, zenith);
    if (right.lengthSq() < 1e-9) right.copy(east);
    right.normalize();
    const upCam = _tmp2.crossVectors(right, fwd).normalize();
    _m4.makeBasis(right, upCam, _v4.copy(fwd).multiplyScalar(-1));
    ctx.camera.position.set(0, 0, 0);
    ctx.camera.quaternion.setFromRotationMatrix(_m4);
    ctx.camera.up.copy(upCam);
    ctx.worldGroup.position.copy(cs.pos).multiplyScalar(-1);

    if (ctx.camera.fov !== s.fov) {
      ctx.camera.fov = s.fov;
      ctx.camera.updateProjectionMatrix();
    }

    const dLatC = Math.abs(s.lat - s.patchLat);
    let dLonC = Math.abs(s.lon - s.patchLon);
    if (dLonC > 180) dLonC = 360 - dLonC;
    const wantedSpan = this.patchSpanDeg();
    const spanRatio = wantedSpan / Math.max(s.patchSpan, 1e-6);
    if (!s.patch || s.patchBody !== body || dLatC > wantedSpan * 0.35 || dLonC > wantedSpan * 0.35
      || spanRatio > 1.8 || spanRatio < 0.55) this.rebuildPatch();

    // near plane mengikuti ketinggian agar tanah di bawah tidak terpotong
    const nearWanted = Math.max(1e-6, s.altFrac * body.radiusKm * 0.05);
    if (Math.abs(ctx.camera.near - nearWanted) > nearWanted * 0.5) {
      ctx.camera.near = nearWanted;
      ctx.camera.updateProjectionMatrix();
    }

    // langit siang/senja/malam dari ketinggian Matahari di pengamat
    const sunDir = _v4.set(0, 0, 0).sub(body.absPos).normalize();
    s.sunDir.copy(sunDir);
    const sunAlt = (Math.asin(clampf(zenith.dot(sunDir), -1, 1)) * 180) / Math.PI;
    s.sunAltDeg = sunAlt;
    const smooth = (a: number, b: number, x: number) => {
      const t = clampf((x - a) / (b - a), 0, 1);
      return t * t * (3 - 2 * t);
    };
    // Langit siang hanya untuk benda beratmosfer; Bulan/benda udara tipis
    // tetap hitam dengan bintang terlihat bahkan di siang hari.
    const daySky = _daySkyColor(body);
    const dayF = daySky ? smooth(-4, 2, sunAlt) : 0;
    if (ctx.skyFx) {
      ctx.skyFx.milkyway.uniforms['uOpacity']!.value = 1 - dayF;
      ctx.skyFx.starMat.uniforms['uOpacity']!.value = 1 - dayF;
    }
    const bg = ctx.scene.background as THREE.Color;
    if (bg) {
      if (!daySky) bg.copy(_cNight);
      else if (sunAlt < 0) bg.lerpColors(_cNight, _cTwilight, clampf((sunAlt + 7) / 7, 0, 1));
      else bg.lerpColors(_cTwilight, daySky, clampf(sunAlt / 10, 0, 1));
    }

    // haze atmosfer di permukaan (jarak pandang memudar ke warna langit)
    const hazeK = daySky
      ? Math.min(400, (0.04 / Math.max(1e-6, s.altFrac * body.radiusKm))
        * (body.key === 'venus' ? 2.2 : body.key === 'mars' ? 0.3 : body.name === 'Titan' ? 1.6 : 1)
        * (0.15 + 0.85 * clampf((sunAlt + 4) / 10, 0, 1)))
      : 0;
    _cHaze.copy(daySky ?? _cNight);
    if (daySky) {
      const sunsetAmt = Math.exp(-((sunAlt / 4) * (sunAlt / 4)));
      _cHaze.lerp(_cSunset, sunsetAmt * 0.8);
      if (sunAlt < 0) _cHaze.multiplyScalar(clampf(1 + sunAlt / 8, 0.12, 1));
    }
    for (const mat of [body.material, s.patch?.material as THREE.ShaderMaterial | undefined]) {
      if (mat?.uniforms['uHazeStrength']) {
        mat.uniforms['uHazeStrength']!.value = hazeK;
        (mat.uniforms['uHazeColor']!.value as THREE.Color).copy(_cHaze);
      }
    }
  }

  /* ---------------- kecepatan otomatis ---------------- */
  private nearestSurfaceDist(pos: THREE.Vector3): number {
    let min = Infinity;
    for (const b of this.ctx.bodies) {
      const d = pos.distanceTo(b.absPos) - b.radiusKm;
      if (d < min) min = d;
    }
    return min;
  }

  /* ---------------- update utama ---------------- */
  effectiveTimeScale(): number {
    const cs = this.ctx.cameraState;
    if (!cs.target) return 1;
    const b = cs.target;
    const alt = cs.followDist - b.radiusKm;
    if (alt < b.radiusKm * 0.35) return 0.004;
    if (alt < b.radiusKm * 1.5) return 0.05;
    return 1;
  }

  update(dt: number): void {
    const ctx = this.ctx;
    const cs = ctx.cameraState;
    if (this.surface.active) {
      this.updateSurface(dt);
      return;
    }
    this.updateTour(dt);

    if (cs.target) {
      const body = cs.target;
      const bp = body.absPos;
      // auto-fit: jaga satelit tetap dalam layar selama pengguna belum zoom manual
      if (cs.followAutoFit && !cs.userZoomed && body.kind === 'planet' && cs.followDist > body.radiusKm * 1.2) {
        const tanHalf = Math.tan((ctx.camera.fov * DEG) / 2);
        const aspect = window.innerWidth / Math.max(1, window.innerHeight);
        let need = 0;
        for (const m of ctx.bodies) {
          if (m.kind !== 'moon' || m.host !== body) continue;
          const distAlong = m.absPos.distanceTo(bp);
          need = Math.max(need, distAlong / (tanHalf * 0.92), distAlong / (tanHalf * aspect * 0.92));
        }
        if (need > cs.followDist) {
          cs.followDist += (need - cs.followDist) * Math.min(1, dt * 1.2);
        }
      }
      const off = dirFromAngles(cs.followYaw, cs.followPitch, _tmp).multiplyScalar(cs.followDist);
      const desired = _tmp2.copy(bp).add(off);
      if (cs.transition) {
        cs.transition.t += dt;
        const k = clampf(cs.transition.t / cs.transition.dur, 0, 1);
        const s = k * k * (3 - 2 * k);
        cs.pos.lerpVectors(cs.transition.fromPos, desired, s);
        if (k >= 1) cs.transition = null;
      } else {
        cs.pos.copy(desired);
      }
      ctx.worldGroup.position.copy(cs.pos).multiplyScalar(-1);
      ctx.camera.position.set(0, 0, 0);
      _tmp3.copy(off).multiplyScalar(-1);
      ctx.camera.up.set(0, 1, 0);
      ctx.camera.lookAt(_tmp3);
      cs.yaw = Math.atan2(off.x, off.z);
      cs.pitch = -Math.asin(clampf(off.y / Math.max(off.length(), 1e-6), -1, 1));
      return;
    }

    /* terbang bebas / mode jet */
    if (cs.transition) {
      cs.transition.t += dt;
      const k = clampf(cs.transition.t / cs.transition.dur, 0, 1);
      const s = k * k * (3 - 2 * k);
      if (this._pendingTo) cs.pos.lerpVectors(cs.transition.fromPos, this._pendingTo, s);
      if (k >= 1) {
        cs.yaw = cs.transition.toYaw;
        cs.pitch = cs.transition.toPitch;
        cs.transition = null;
        this._pendingTo = null;
      }
    } else if (ctx.jet?.flying) {
      ctx.jet.applyFlight(dt);
    } else {
      const fwd = dirFromAngles(cs.yaw, cs.pitch, _fwd);
      _right.crossVectors(fwd, _up).normalize();
      const upLocal = _tmp.crossVectors(_right, fwd).normalize();
      const surfD = Math.max(0.001, this.nearestSurfaceDist(cs.pos));
      const auto = clampf(surfD * 0.25, 0.005, 400000);
      if (cs.baseSpeed < auto * 0.5 || cs.baseSpeed > auto * 2) {
        cs.baseSpeed += (auto - cs.baseSpeed) * Math.min(1, dt * 0.7);
      }
      const speed = cs.baseSpeed * (cs.boosting ? 6 : 1);
      const keys = ctx.keys;
      let ax = 0, ay = 0, az = 0;
      if (keys['KeyW'] || keys['ArrowUp']) az += 1;
      if (keys['KeyS'] || keys['ArrowDown']) az -= 1;
      if (keys['KeyD'] || keys['ArrowRight']) ax += 1;
      if (keys['KeyA'] || keys['ArrowLeft']) ax -= 1;
      if (keys['KeyE']) ay += 1;
      if (keys['KeyQ']) ay -= 1;
      const accel = _tmp2.set(0, 0, 0)
        .addScaledVector(fwd, az)
        .addScaledVector(_right, ax)
        .addScaledVector(upLocal, ay);
      const hasAccel = accel.lengthSq() > 0;
      if (hasAccel) accel.normalize().multiplyScalar(speed * 8);
      cs.vel.addScaledVector(accel, dt);
      cs.vel.multiplyScalar(Math.exp(-dt * (hasAccel ? 5 : 12)));
      const vmax = speed * 10;
      if (cs.vel.length() > vmax) cs.vel.setLength(vmax);
      cs.pos.addScaledVector(cs.vel, dt);
    }

    ctx.worldGroup.position.copy(cs.pos).multiplyScalar(-1);
    ctx.camera.position.set(0, 0, 0);
    const fwd2 = dirFromAngles(cs.yaw, cs.pitch, _tmp);
    ctx.camera.up.set(0, 1, 0);
    ctx.camera.lookAt(fwd2);
  }
}
