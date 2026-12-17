/**
 * Pemuatan tekstur NASA/USGS dari folder assets proyek lama.
 * - `hi` memakai berkas asli 8k (assets/hi); `lo` memakai versi ringan
 *   (assets/lo) lewat alias `lo_` di vite.config.ts.
 * - Peta normal (relief asli NASA) dimuat terpisah tanpa color space.
 * - Bila berkas gagal dimuat, dipakai tekstur prosedural kanvas
 *   (pita warna sesuai planet): aplikasi tidak pernah gagal total.
 */
import * as THREE from 'three';
import type { TierName } from './state';

export class TextureStore {
  tier: TierName = 'hi';
  private cache = new Map<string, THREE.Texture>();
  private loader = new THREE.TextureLoader();
  private anisotropy = 4;

  setAnisotropy(n: number): void {
    this.anisotropy = Math.max(1, Math.min(16, n));
  }

  urlFor(file: string): string {
    return this.tier === 'lo' ? `assets/lo_${file}` : `assets/${file}`;
  }

  /** Muat satu tekstur permukaan (wrap-U mengulang untuk jahitan bola). */
  async loadSurface(file: string, fallbackColor = 0x888888): Promise<THREE.Texture> {
    const key = `${this.tier}:${file}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    try {
      const tex = await this.loader.loadAsync(this.urlFor(file));
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.anisotropy = this.anisotropy;
      this.cache.set(key, tex);
      return tex;
    } catch (err) {
      console.warn(`[solarium] tekstur ${file} gagal dimuat, memakai prosedural:`, err);
      const tex = proceduralTexture(fallbackColor);
      tex.anisotropy = this.anisotropy;
      this.cache.set(key, tex);
      return tex;
    }
  }

  /**
   * Peta normal NASA (OpenGL-style, equirectangular). Tidak memakai SRGB
   * karena isinya vektor, bukan warna. Null bila tidak tersedia.
   */
  async loadNormal(file: string): Promise<THREE.Texture | null> {
    const key = `${this.tier}:${file}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    try {
      const tex = await this.loader.loadAsync(this.urlFor(file));
      tex.colorSpace = THREE.NoColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.anisotropy = this.anisotropy;
      this.cache.set(key, tex);
      return tex;
    } catch (err) {
      console.warn(`[solarium] peta normal ${file} tidak tersedia:`, err);
      return null;
    }
  }

  /** Muat tekstur sprite (glow/driver), tanpa wrap khusus. */
  async loadSprite(file: string): Promise<THREE.Texture> {
    const key = `spr:${file}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    try {
      const tex = await this.loader.loadAsync(`assets/${file}`);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.cache.set(key, tex);
      return tex;
    } catch (err) {
      console.warn(`[solarium] sprite ${file} gagal dimuat:`, err);
      const tex = makeGlowTexture('rgba(255,255,255,0.9)', 'rgba(255,255,255,0.25)');
      this.cache.set(key, tex);
      return tex;
    }
  }

  async preload(files: string[], onProgress?: (done: number, total: number, file: string) => void): Promise<void> {
    let done = 0;
    for (const f of files) {
      await this.loadSurface(f);
      done++;
      onProgress?.(done, files.length, f);
    }
  }

  clearTierCache(): void {
    this.cache.clear();
  }
}

/** Tekstur kanvas prosedural: gradasi pita + bintik agar planet tetap kaya warna. */
export function proceduralTexture(colorHex: number, seed = 7): THREE.Texture {
  const w = 512, h = 256;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  const base = new THREE.Color(colorHex);
  const grad = g.createLinearGradient(0, 0, 0, h);
  const cTop = base.clone().multiplyScalar(0.72);
  const cMid = base.clone();
  const cBot = base.clone().multiplyScalar(0.85);
  grad.addColorStop(0, `#${cTop.getHexString()}`);
  grad.addColorStop(0.5, `#${cMid.getHexString()}`);
  grad.addColorStop(1, `#${cBot.getHexString()}`);
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  let s = seed * 2654435761 >>> 0;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < 2600; i++) {
    const x = rnd() * w, y = rnd() * h;
    const r = 1 + rnd() * 9;
    const l = 0.75 + rnd() * 0.5;
    const cc = base.clone().multiplyScalar(l);
    g.fillStyle = `rgba(${(cc.r * 255) | 0},${(cc.g * 255) | 0},${(cc.b * 255) | 0},0.20)`;
    g.beginPath();
    g.ellipse(x, y, r * (1 + rnd() * 2.2), r, rnd() * 0.4 - 0.2, 0, Math.PI * 2);
    g.fill();
  }
  // pita horizontal samar khas raksasa gas
  for (let i = 0; i < 22; i++) {
    const y = rnd() * h;
    const cc = base.clone().multiplyScalar(0.85 + rnd() * 0.35);
    g.fillStyle = `rgba(${(cc.r * 255) | 0},${(cc.g * 255) | 0},${(cc.b * 255) | 0},0.10)`;
    g.fillRect(0, y, w, 2 + rnd() * 7);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

/** Cakram radial lembut untuk glow/partikel. */
export function makeGlowTexture(inner: string, outer: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 2, 64, 64, 64);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.35, outer);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Strip radial bergaris untuk cincin samar (Uranus/Neptunus). */
export function makeRingStripesTexture(): THREE.Texture {
  const w = 512, h = 16;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  let s = 987654321 >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let x = 0; x < w; x++) {
    const edge = Math.min(x / (w * 0.12), (w - x) / (w * 0.12), 1);
    const band = 0.35 + 0.65 * Math.abs(Math.sin(x * 0.11 + Math.sin(x * 0.013) * 2.5 + rnd() * 0.35));
    const a = Math.max(0, Math.min(1, edge)) * band * 0.75;
    g.fillStyle = `rgba(205,225,235,${a.toFixed(3)})`;
    g.fillRect(x, 0, 1, h);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  return tex;
}
