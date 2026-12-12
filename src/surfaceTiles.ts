/**
 * Detail permukaan POV dari tileorbit RESMI — bukan karangan.
 *
 * Sumber per benda (dirantai: dicoba berurutan sampai berhasil):
 * - Bumi  : Esri World Imagery (XYZ WebMercator, CORS publik, detail
 *           udara/satelit setara peta daring) lalu NASA GIBS
 *           BlueMarble_ShadedRelief_Bathymetry (~250 m/px).
 *           Atribusi wajib: "Imagery © Esri, Maxar, Earthstar Geographics".
 * - Mars  : NASA Trek `Mars_Viking_MDIM21_ClrMosaic_global_232m`
 * - Bulan : NASA Trek `LRO_LOLA_ClrShade_Global_128ppd_v04`
 *           (hillshade elevasi asli; ditampilkan grayscale)
 * - Io    : NASA Trek `Io_GalileoSSI_Voyager_Global_Mosaic_1km`
 *
 * Struktur matriks tile Trek/GIBS diambil dari Capabilities WMTS resmi
 * DAN probe HTTP empiris per level (Trek Moon berhenti di zoom 5,
 * Io di zoom 4 — zoom lebih tinggi semua 404).
 * Benda lain memakai peta global NASA yang sama dengan permukaan
 * planetnya. Tidak ada tekstur prosedural di permukaan mana pun.
 */
import * as THREE from 'three';

interface TileSource {
  kind: 'gibs' | 'trek' | 'xyz';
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

const GIBS_EARTH: TileSource = {
  kind: 'gibs',
  baseUrl: 'https://gibs.earthdata.nasa.gov/wmts/epsg4326/best',
  layer: 'BlueMarble_ShadedRelief_Bathymetry',
  tms: '500m', ext: 'jpg', tileSize: 256,
  matrix: [
    { w: 2, h: 1 }, { w: 3, h: 2 }, { w: 5, h: 3 }, { w: 10, h: 5 },
    { w: 20, h: 10 }, { w: 40, h: 20 }, { w: 80, h: 40 }, { w: 160, h: 80 },
  ],
  maxZoom: 7,
};

const ESRI_EARTH: TileSource = {
  kind: 'xyz',
  baseUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile',
  layer: '', tms: '', ext: 'jpg', tileSize: 256,
  matrix: [],
  maxZoom: 18,
};

const CHAINS: Record<string, TileSource[]> = {
  earth: [ESRI_EARTH, GIBS_EARTH],
  mars: [{
    kind: 'trek', body: 'Mars',
    layer: 'Mars_Viking_MDIM21_ClrMosaic_global_232m',
    tms: 'default028mm', ext: 'jpg', tileSize: 256,
    // Terverifikasi empiris: z3=20, z4=20 (plat!), z5=40, z6=80, z7=160 kolom
    matrix: [
      { w: 3, h: 2 }, { w: 5, h: 3 }, { w: 10, h: 5 }, { w: 20, h: 10 },
      { w: 20, h: 10 }, { w: 40, h: 20 }, { w: 80, h: 40 }, { w: 160, h: 80 },
    ],
    maxZoom: 7, useZoom: 5,
  }],
  moon: [{
    kind: 'trek', body: 'Moon',
    layer: 'LRO_LOLA_ClrShade_Global_128ppd_v04',
    tms: 'default028mm', ext: 'png', tileSize: 256,
    // Terverifikasi empiris: z2=5, z3=10, z4=20, z5=40 kolom; z6+ tidak ada
    matrix: [
      { w: 2, h: 1 }, { w: 3, h: 2 }, { w: 5, h: 3 }, { w: 10, h: 5 },
      { w: 20, h: 10 }, { w: 40, h: 20 },
    ],
    maxZoom: 5,
  }],
  io: [{
    kind: 'trek', body: 'Io',
    layer: 'Io_GalileoSSI_Voyager_Global_Mosaic_1km',
    tms: 'default028mm', ext: 'png', tileSize: 256,
    // Terverifikasi empiris: z4=20 kolom, z5 tidak ada
    matrix: [
      { w: 2, h: 1 }, { w: 3, h: 2 }, { w: 5, h: 3 }, { w: 10, h: 5 },
      { w: 20, h: 10 },
    ],
    maxZoom: 4,
  }],
};

export function surfaceSourceKey(bodyKey: string, bodyName: string): string | null {
  if (bodyKey === 'earth') return 'earth';
  if (bodyKey === 'mars') return 'mars';
  if (bodyName === 'Bulan') return 'moon';
  if (bodyName === 'Io') return 'io';
  return null;
}

function gridDims(src: TileSource, z: number): { w: number; h: number } {
  if (src.kind === 'xyz') {
    const n = 2 ** z;
    return { w: n, h: n };
  }
  return src.matrix[Math.max(0, Math.min(src.maxZoom, z))];
}

function tileUrl(src: TileSource, z: number, row: number, col: number): string {
  if (src.kind === 'xyz') return `${src.baseUrl}/${z}/${row}/${col}.${src.ext}`;
  if (src.kind === 'gibs') {
    return `${src.baseUrl}/${src.layer}/default/${src.tms}/${z}/${row}/${col}.${src.ext}`;
  }
  return `https://trek.nasa.gov/tiles/${src.body}/EQ/${src.layer}/1.0.0/default/${src.tms}/${z}/${row}/${col}.${src.ext}`;
}

function metersPerPixel(src: TileSource, z: number, circumferenceM: number, latDeg: number): number {
  if (src.kind === 'xyz') {
    return (156543.03392804097 * Math.cos((latDeg * Math.PI) / 180)) / 2 ** z;
  }
  const m = gridDims(src, z);
  return circumferenceM / (m.w * src.tileSize);
}

function bestZoom(src: TileSource, circumferenceM: number, wantedMPerPx: number, latDeg: number): number {
  if (src.useZoom !== undefined) return src.useZoom;
  let best = 0;
  let bestErr = Infinity;
  for (let z = 0; z <= src.maxZoom; z++) {
    const err = Math.abs(Math.log(metersPerPixel(src, z, circumferenceM, latDeg) / Math.max(0.05, wantedMPerPx)));
    if (err < bestErr) { bestErr = err; best = z; }
  }
  return best;
}

function latTopOfRow(src: TileSource, z: number, row: number): number {
  if (src.kind === 'xyz') {
    const n = 2 ** z;
    return (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / n))) * 180) / Math.PI;
  }
  const m = gridDims(src, z);
  return 90 - (row / m.h) * 180;
}

function rowForLat(src: TileSource, z: number, lat: number): number {
  if (src.kind === 'xyz') {
    const n = 2 ** z;
    const latRad = (lat * Math.PI) / 180;
    const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
    return Math.floor(y);
  }
  const m = gridDims(src, z);
  return Math.floor(((90 - lat) / 180) * m.h);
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
  if (imgCache.size > 600) imgCache.clear();
  imgCache.set(url, p);
  return p;
}

const SIZE = 2048;

/**
 * Susun tekstur kanvas (ekuirektangular) untuk patch permukaan dari tile
 * asli di sekitar (lat, lon). Mencoba tiap sumber dalam rantai dan turun
 * zoom bila semua tile gagal. Null bila tidak ada yang berhasil.
 * Tekstur memakai repeat/offset agar cocok dengan UV bola penuh patch.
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
  const circumferenceM = 2 * Math.PI * radiusKm * 1000;
  const spanKm = (spanDeg * Math.PI / 180) * radiusKm * 1000;
  const lonMin = lon - spanDeg / 2;
  const lonMax = lon + spanDeg / 2;
  const latMax = Math.min(89.9, lat + spanDeg / 2);
  const latMin = Math.max(-89.9, lat - spanDeg / 2);
  const latSpanEff = Math.max(0.01, latMax - latMin);

  for (const src of CHAINS[key]) {
    const zStart = bestZoom(src, circumferenceM, spanKm / SIZE, lat);
    for (let z = zStart; z >= Math.max(0, zStart - 2); z--) {
      const m = gridDims(src, z);
      const colStart = Math.floor(((lonMin + 180) / 360) * m.w);
      const colEnd = Math.floor(((lonMax + 180) / 360) * m.w);
      const rowStart = rowForLat(src, z, latMax);
      const rowEnd = rowForLat(src, z, latMin);
      const jobs: { promise: Promise<HTMLImageElement | null>; dx: number; dy: number; dw: number; dh: number }[] = [];
      for (let row = rowStart; row <= rowEnd; row++) {
        if (row < 0 || row >= m.h) continue;
        const tileLatTop = latTopOfRow(src, z, row);
        const tileLatBot = latTopOfRow(src, z, row + 1);
        const dy = ((latMax - tileLatTop) / latSpanEff) * SIZE;
        const dh = ((tileLatTop - tileLatBot) / latSpanEff) * SIZE;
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
      // LRO_LOLA_ClrShade adalah hillshade bercolormap teal; relief-nya
      // data asli, tetapi untuk permukaan ditampilkan grayscale.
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
      const tex = new THREE.CanvasTexture(attempt);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.anisotropy = 8;
      // UV patch bersifat lokal 0..1 terhadap span patch, jadi kanvas
      // dipakai apa adanya tanpa repeat/offset.
      tex.needsUpdate = true;
      return tex;
    }
  }
  console.warn(`[solarium] tile asli untuk ${bodyName} gagal dimuat (patch memakai peta global)`);
  return null;
}
