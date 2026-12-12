/**
 * Detail permukaan POV dari tileorbit resmi NASA: bukan karangan.
 *
 * Sumber (diprobe satu per satu pada proyek lama, lihat riwayat
 * tools/probe_trek.py):
 * - Bumi  : NASA GIBS WMTS `BlueMarble_ShadedRelief_Bathymetry` (~250 m/px)
 * - Mars  : NASA Trek `Mars_Viking_MDIM21_ClrMosaic_global_232m` (~232 m/px)
 * - Bulan : NASA Trek `LRO_LOLA_ClrShade_Global_128ppd_v04` (~237 m/px)
 * - Io    : NASA Trek `Io_GalileoSSI_Voyager_Global_Mosaic_1km` (~1 km/px)
 *
 * NASA hanya menyediakan layer bertile publik untuk keempat benda itu.
 * Untuk benda lain, patch POV memakai peta global NASA yang sama dengan
 * permukaan planetnya (data asli, resolusi global): tidak ada tekstur
 * prosedural di permukaan mana pun.
 *
 * Struktur matriks tile diambil dari Capabilities WMTS resmi + uji HTTP
 * empiris per level (bukan asumsi pangkat dua).
 */
import * as THREE from 'three';

interface TileSource {
  kind: 'gibs' | 'trek';
  body?: string;
  baseUrl?: string;
  layer: string;
  tms: string;
  ext: string;
  tileSize: number;
  matrix: { w: number; h: number }[];
  maxZoom: number;
  useZoom?: number;
}

const SOURCES: Record<string, TileSource> = {
  earth: {
    kind: 'gibs',
    baseUrl: 'https://gibs.earthdata.nasa.gov/wmts/epsg4326/best',
    layer: 'BlueMarble_ShadedRelief_Bathymetry',
    tms: '500m', ext: 'jpg', tileSize: 256,
    matrix: [
      { w: 2, h: 1 }, { w: 3, h: 2 }, { w: 5, h: 3 }, { w: 10, h: 5 },
      { w: 20, h: 10 }, { w: 40, h: 20 }, { w: 80, h: 40 }, { w: 160, h: 80 },
    ],
    maxZoom: 7,
  },
  mars: {
    kind: 'trek', body: 'Mars',
    layer: 'Mars_Viking_MDIM21_ClrMosaic_global_232m',
    tms: 'default028mm', ext: 'jpg', tileSize: 256,
    matrix: [
      { w: 3, h: 2 }, { w: 5, h: 3 }, { w: 10, h: 5 }, { w: 20, h: 10 },
      { w: 20, h: 10 }, { w: 40, h: 20 }, { w: 80, h: 40 }, { w: 160, h: 80 },
    ],
    maxZoom: 7, useZoom: 5,
  },
  moon: {
    kind: 'trek', body: 'Moon',
    layer: 'LRO_LOLA_ClrShade_Global_128ppd_v04',
    tms: 'default028mm', ext: 'png', tileSize: 256,
    // Terverifikasi empiris (probe HTTP per kolom): z2=5, z3=10, z4=20,
    // z5=40 kolom; z6+ TIDAK ADA di layanan (semua 404).
    matrix: [
      { w: 2, h: 1 }, { w: 3, h: 2 }, { w: 5, h: 3 }, { w: 10, h: 5 },
      { w: 20, h: 10 }, { w: 40, h: 20 },
    ],
    maxZoom: 5,
  },
  io: {
    kind: 'trek', body: 'Io',
    layer: 'Io_GalileoSSI_Voyager_Global_Mosaic_1km',
    tms: 'default028mm', ext: 'png', tileSize: 256,
    // Terverifikasi empiris: z4=20 kolom, z5 tidak ada (semua 404).
    matrix: [
      { w: 2, h: 1 }, { w: 3, h: 2 }, { w: 5, h: 3 }, { w: 10, h: 5 },
      { w: 20, h: 10 },
    ],
    maxZoom: 4,
  },
};

export function surfaceSourceKey(bodyKey: string, bodyName: string): string | null {
  if (bodyKey === 'earth') return 'earth';
  if (bodyKey === 'mars') return 'mars';
  if (bodyName === 'Bulan') return 'moon';
  if (bodyName === 'Io') return 'io';
  return null;
}

function tileUrl(src: TileSource, z: number, row: number, col: number): string {
  if (src.kind === 'gibs') {
    return `${src.baseUrl}/${src.layer}/default/${src.tms}/${z}/${row}/${col}.${src.ext}`;
  }
  return `https://trek.nasa.gov/tiles/${src.body}/EQ/${src.layer}/1.0.0/default/${src.tms}/${z}/${row}/${col}.${src.ext}`;
}

const imgCache = new Map<string, Promise<HTMLImageElement | null>>();

function loadTile(url: string): Promise<HTMLImageElement | null> {
  const hit = imgCache.get(url);
  if (hit) return hit;
  const p = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  if (imgCache.size > 400) imgCache.clear();
  imgCache.set(url, p);
  return p;
}

function metersPerPixel(src: TileSource, z: number, circumferenceM: number): number {
  const m = src.matrix[Math.max(0, Math.min(src.maxZoom, z))];
  return circumferenceM / (m.w * src.tileSize);
}

function bestZoom(src: TileSource, circumferenceM: number, wantedMPerPx: number): number {
  if (src.useZoom !== undefined) return src.useZoom;
  let best = 0;
  let bestErr = Infinity;
  for (let z = 0; z <= src.maxZoom; z++) {
    const err = Math.abs(Math.log(metersPerPixel(src, z, circumferenceM) / Math.max(1, wantedMPerPx)));
    if (err < bestErr) { bestErr = err; best = z; }
  }
  return best;
}

/**
 * Susun tekstur kanvas (ekuirektangular) untuk patch permukaan dari tile
 * NASA asli di sekitar (lat, lon). Null bila sumber tidak punya tile
 * atau semua tile gagal: pemanggil lalu memakai peta global.
 * Tekstur hasil memakai repeat/offset agar cocok dengan UV bola penuh
 * yang ditulis ulang pada geometri patch.
 */
export async function loadPatchTexture(
  bodyKey: string,
  bodyName: string,
  radiusKm: number,
  lat: number,
  lon: number,
  spanDeg: number,
): Promise<THREE.CanvasTexture | null> {
  const key = surfaceSourceKey(bodyKey, bodyName);
  if (!key) return null;
  const src = SOURCES[key];
  const circumferenceM = 2 * Math.PI * radiusKm * 1000;
  const spanKm = (spanDeg * Math.PI / 180) * radiusKm * 1000;
  const SIZE = 1024;
  const zStart = bestZoom(src, circumferenceM, spanKm / SIZE);

  const lonMin = lon - spanDeg / 2;
  const lonMax = lon + spanDeg / 2;
  const latMax = Math.min(89.9, lat + spanDeg / 2);
  const latMin = Math.max(-89.9, lat - spanDeg / 2);
  const latSpanEff = Math.max(0.1, latMax - latMin);

  let canvas: HTMLCanvasElement | null = null;
  // coba zoom terbaik, lalu turun satu level bila semua tile gagal
  // (matriks layanan publik bisa tidak sedalam tabel kemampuannya)
  for (let z = zStart; z >= Math.max(0, zStart - 2); z--) {
    const m = src.matrix[Math.max(0, Math.min(src.maxZoom, z))];
    const colStart = Math.floor(((lonMin + 180) / 360) * m.w);
    const colEnd = Math.floor(((lonMax + 180) / 360) * m.w);
    const rowStart = Math.floor(((90 - latMax) / 180) * m.h);
    const rowEnd = Math.floor(((90 - latMin) / 180) * m.h);
    const jobs: { promise: Promise<HTMLImageElement | null>; dx: number; dy: number; dw: number; dh: number }[] = [];
    for (let row = rowStart; row <= rowEnd; row++) {
      if (row < 0 || row >= m.h) continue;
      const tileLatTop = 90 - (row / m.h) * 180;
      const tileLatH = 180 / m.h;
      const dy = ((latMax - tileLatTop) / latSpanEff) * SIZE;
      const dh = (tileLatH / latSpanEff) * SIZE;
      for (let col = colStart; col <= colEnd; col++) {
        const wrappedCol = ((col % m.w) + m.w) % m.w;
        const tileLon360 = (col / m.w) * 360;
        const dx = ((tileLon360 - (lonMin + 180)) / spanDeg) * SIZE;
        const dw = (360 / m.w / spanDeg) * SIZE;
        jobs.push({ promise: loadTile(tileUrl(src, z, row, wrappedCol)), dx, dy, dw, dh });
      }
    }
    if (!jobs.length) continue;
    const attempt = document.createElement('canvas');
    attempt.width = SIZE;
    attempt.height = SIZE;
    const g = attempt.getContext('2d')!;
    g.fillStyle = '#101216';
    g.fillRect(0, 0, SIZE, SIZE);
    let loaded = 0;
    const results = await Promise.all(jobs.map(async (j) => {
      const img = await j.promise;
      if (img) loaded++;
      return { img, ...j };
    }));
    if (!loaded) continue;
    // LRO_LOLA_ClrShade adalah hillshade dengan colormap teal; relief-nya
    // data asli, tetapi untuk permukaan ditampilkan grayscale agar Bulan
    // terlihat sebagaimana adanya (abu-abu).
    if (key === 'moon') g.filter = 'grayscale(1)';
    for (const r of results) {
      if (!r.img) continue;
      let sx = 0, sy = 0, sw = r.img.width, sh = r.img.height;
      let dx = r.dx, dy = r.dy, dw = r.dw, dh = r.dh;
      if (dx < 0) { sx = (-dx / dw) * sw; sw -= sx; dw += dx; dx = 0; }
      if (dy < 0) { sy = (-dy / dh) * sh; sh -= sy; dh += dy; dy = 0; }
      if (dx + dw > SIZE) dw = SIZE - dx;
      if (dy + dh > SIZE) dh = SIZE - dy;
      if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) continue;
      try { g.drawImage(r.img, sx, sy, sw, sh, dx, dy, dw, dh); } catch { /* abaikan tile ini */ }
    }
    g.filter = 'none';
    canvas = attempt;
    break;
  }
  if (!canvas) {
    console.warn(`[solarium] tile NASA untuk ${bodyName} gagal dimuat (patch memakai peta global)`);
    return null;
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.repeat.set(spanDeg / 360, latSpanEff / 180);
  tex.offset.set((lonMin + 180) / 360, (latMin + 90) / 180);
  tex.needsUpdate = true;
  return tex;
}
