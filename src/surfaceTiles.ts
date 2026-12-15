/**
 * Detail permukaan POV dari citra resmi — bukan karangan.
 *
 * Tiga jalur pemuatan:
 * 1. `merc` (tile Web Mercator): Esri World Imagery untuk Bumi. Tile cache
 *    CDN menjawab ~40 ms/tile, sedangkan endpoint `export` butuh 4-15 detik
 *    untuk satu gambar, jadi jalur ini wajib agar POV terasa instan.
 * 2. `export` (satu permintaan): ArcGIS ImageServer NASA Trek untuk
 *    Bulan/Mars. Server memotong mosaik pada bbox ekuirektangular, jadi
 *    resolusi mengikuti sumber asli (~1.3 detik untuk 2048 px).
 * 3. `wmts` (gabungan tile): peta global NASA Trek untuk Merkurius, Venus,
 *    Io, Europa, Ganymede, Rhea, Iapetus, Phobos, dan Titan. Jumlah tile
 *    dibatasi agar tidak membanjiri jaringan saat pengamat bergerak.
 *
 * Bila sumber tidak tersedia, pemanggil memakai peta global NASA
 * (material planet) yang sama; tidak ada tekstur karangan.
 *
 * Matriks tile Trek sudah diverifikasi dari WMTSCapabilities resmi:
 * semuanya 2:1 (lebar = 2^(z+1), tinggi = 2^z), kecuali layer lama yang
 * tidak dipakai lagi.
 */
import * as THREE from 'three';

interface ExportSource {
  kind: 'export';
  url: string;
  ext: 'jpg' | 'png';
  params?: string;
  label: string;
}

interface WmtsSource {
  kind: 'wmts';
  base: string;
  ext: 'jpg' | 'png';
  maxZoom: number;
  label: string;
}

/** Tile standar Web Mercator 256 px (x = bujur, y = Mercator). */
interface MercSource {
  kind: 'merc';
  base: string;
  ext: 'jpg' | 'png';
  maxZoom: number;
  /** Cek satu tile sebelum memuat semua: Esri mengembalikan tile abu-abu
   *  "Map data not yet available" (HTTP 200) di zoom yang belum tersedia,
   *  sehingga tanpa probe patch bisa tertutup placeholder. */
  probe?: boolean;
  label: string;
}

type TileSource = ExportSource | WmtsSource | MercSource;

const ESRI_TILES: MercSource = {
  kind: 'merc',
  base: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile',
  ext: 'jpg',
  maxZoom: 19,
  probe: true,
  label: 'Esri World Imagery (© Esri, Maxar, Earthstar Geographics)',
};

const ESRI_EARTH: ExportSource = {
  kind: 'export',
  url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export',
  ext: 'jpg',
  label: 'Esri World Imagery (© Esri, Maxar, Earthstar Geographics)',
};

const TREK_MOON_EXPORT: ExportSource = {
  kind: 'export',
  url: 'https://trek.nasa.gov/moon/trekarcgis/rest/services/LRO_WAC_Mosaic_Global_303ppd_v02/ImageServer/exportImage',
  ext: 'jpg',
  label: 'NASA LRO WAC 303 ppd (NASA/GSFC/Arizona State University)',
};

const TREK_MARS_EXPORT: ExportSource = {
  kind: 'export',
  url: 'https://trek.nasa.gov/mars/trekarcgis/rest/services/Mars_Viking_MDIM21_ClrMosaic_global_232m/ImageServer/exportImage',
  ext: 'jpg',
  label: 'NASA Mars Viking MDIM21 232 m (USGS/JPL)',
};

/** Tile global 2:1 (`w = 2^(z+1)`, `h = 2^z`), terverifikasi empiris. */
function trekTiles(body: string, layer: string, ext: 'jpg' | 'png', maxZoom: number, label: string): WmtsSource {
  return {
    kind: 'wmts',
    base: `https://trek.nasa.gov/tiles/${body}/EQ/${layer}/1.0.0/default/default028mm`,
    ext, maxZoom, label,
  };
}

const CHAINS: Record<string, TileSource[]> = {
  earth: [ESRI_TILES, ESRI_EARTH],
  moon: [
    TREK_MOON_EXPORT,
    trekTiles('Moon', 'LRO_WAC_Mosaic_Global_303ppd_v02', 'jpg', 8, 'NASA LRO WAC (tile Trek)'),
  ],
  mars: [
    TREK_MARS_EXPORT,
    trekTiles('Mars', 'Mars_Viking_MDIM21_ClrMosaic_global_232m', 'jpg', 7, 'NASA Mars Viking (tile Trek)'),
  ],
  mercury: [trekTiles('Mercury', 'Mercury_MESSENGER_MDIS_Basemap_BDR_Mosaic_Global_166m', 'jpg', 7, 'NASA MESSENGER MDIS 166 m')],
  venus: [trekTiles('Venus', 'Venus_Magellan_C3-MDIR_Global_Mosaic_2025m', 'png', 5, 'NASA Magellan C3-MDIR 2 km')],
  io: [trekTiles('Io', 'Io_GalileoSSI_Voyager_Global_Mosaic_ClrMerge_1km', 'png', 4, 'NASA Galileo/Voyager Io 1 km')],
  europa: [trekTiles('Europa', '20150218_europa_global_map_20000x10000', 'png', 5, 'NASA Galileo Europa 1 km')],
  ganymede: [trekTiles('Ganymede', 'Ganymede_Voyager_GalileoSSI_global_mosaic_1km', 'png', 5, 'NASA Voyager/Galileo Ganymede 1 km')],
  rhea: [trekTiles('Rhea', 'RH_120803_DLR_basemap', 'jpg', 4, 'NASA Cassini/DLR Rhea 1 km')],
  iapetus: [trekTiles('Iapetus', 'Iapetus_Cassini_Voyager_mosaic_global_783m', 'jpg', 3, 'NASA Cassini/Voyager Iapetus 783 m')],
  phobos: [trekTiles('Phobos', 'Phobos_Viking_Mosaic_40ppd_DLRcontrol', 'jpg', 5, 'NASA Viking/DLR Phobos 1,4 km')],
  titan: [trekTiles('Titan', 'TitanISS2018June.proj.scale', 'jpg', 3, 'NASA Cassini ISS Titan (2018)')],
};

export function surfaceSourceKey(bodyKey: string, bodyName: string): string | null {
  if (bodyKey === 'earth') return 'earth';
  if (bodyKey === 'mars') return 'mars';
  const byName: Record<string, string> = {
    bumi: 'earth',
    bulan: 'moon',
    merkurius: 'mercury',
  };
  const lower = bodyName.toLowerCase();
  const key = byName[lower] ?? lower;
  return key in CHAINS ? key : null;
}

export interface PatchRequest {
  bodyKey: string;
  bodyName: string;
  radiusKm: number;
  lat: number;
  lon: number;
  /** derajat, total (bukan setengah) */
  spanLat: number;
  spanLon: number;
  size: number;
  anisotropy?: number;
}

export interface PatchResult {
  texture: THREE.CanvasTexture;
  source: string;
}

function matrixOf(z: number): { w: number; h: number } {
  return { w: 2 ** (z + 1), h: 2 ** z };
}

function rowForLat(z: number, lat: number): number {
  const { h } = matrixOf(z);
  return Math.floor(((90 - lat) / 180) * h);
}

function latTopOfRow(z: number, row: number): number {
  const { h } = matrixOf(z);
  return 90 - (row / h) * 180;
}

function tileUrl(src: WmtsSource, z: number, row: number, col: number): string {
  return `${src.base}/${z}/${row}/${col}.${src.ext}`;
}

const RAD = Math.PI / 180;

/** Web Mercator: y global ternormalisasi 0..1 (0 = kutub utara). */
function mercY(lat: number): number {
  const s = Math.sin(Math.max(-85.0, Math.min(85.0, lat)) * RAD);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}

function mercLat(y: number): number {
  return (2 * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - Math.PI / 2) / RAD;
}

function mercTileUrl(src: MercSource, z: number, row: number, col: number): string {
  return `${src.base}/${z}/${row}/${col}`;
}

const imgCache = new Map<string, Promise<HTMLImageElement | null>>();

function loadImage(url: string): Promise<HTMLImageElement | null> {
  const hit = imgCache.get(url);
  if (hit) return hit;
  const p = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  if (imgCache.size > 400) imgCache.clear();
  imgCache.set(url, p);

  return p;
}

/** Placeholder Esri: bidang abu-abu terang hampir seragam (teks kecil).
 *  Citra asli hampir selalu punya variasi warna yang jauh lebih besar.
 *  Salju/awan putih juga terang, jadi batas atas mean ikut diperiksa. */
let probeCanvas: HTMLCanvasElement | null = null;
function tileUsable(img: HTMLImageElement): boolean {
  if (!probeCanvas) {
    probeCanvas = document.createElement('canvas');
    probeCanvas.width = 16;
    probeCanvas.height = 16;
  }
  const g = probeCanvas.getContext('2d', { willReadFrequently: true });
  if (!g) return true;
  try { g.drawImage(img, 0, 0, 16, 16); } catch { return true; }
  let data: ImageData;
  try { data = g.getImageData(0, 0, 16, 16); } catch { return true; }
  const d = data.data;
  let sum = 0;
  const lums = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const l = d[i * 4]! * 0.299 + d[i * 4 + 1]! * 0.587 + d[i * 4 + 2]! * 0.114;
    lums[i] = l;
    sum += l;
  }
  const mean = sum / 256;
  let varSum = 0;
  for (let i = 0; i < 256; i++) varSum += (lums[i]! - mean) ** 2;
  const sd = Math.sqrt(varSum / 256);
  return !(mean > 188 && mean < 222 && sd < 9);
}

interface LonSegment { a: number; b: number; f0: number; f1: number }

/** Pecah rentang bujur (bisa melewati ±180°) menjadi bbox valid. */
function lonSegments(lonMin: number, lonMax: number): LonSegment[] {
  const span = lonMax - lonMin;
  if (span >= 359.999) return [{ a: -180, b: 180, f0: 0, f1: 1 }];
  const shift = Math.floor((lonMin + 180) / 360) * 360;
  const a = lonMin - shift;
  const b = lonMax - shift;
  if (b <= 180) return [{ a, b, f0: 0, f1: 1 }];
  const cut = (180 - a) / span;
  return [
    { a, b: 180, f0: 0, f1: cut },
    { a: -180, b: b - 360, f0: cut, f1: 1 },
  ];
}

function exportUrl(src: ExportSource, lonA: number, lonB: number, latMin: number, latMax: number, w: number, h: number): string {
  const bbox = `${lonA},${latMin},${lonB},${latMax}`;
  if (src.url.includes('ImageServer')) {
    return `${src.url}/exportImage?bbox=${bbox}&bboxSR=4326&imageSR=4326`
      + `&size=${w},${h}&format=${src.ext}&f=image&interpolation=RSP_BilinearInterpolation`;
  }
  return `${src.url}?bbox=${bbox}&bboxSR=4326&imageSR=4326`
    + `&size=${w},${h}&format=${src.ext}&f=image&interpolation=RSP_BilinearInterpolation`;
}

function finishTexture(canvas: HTMLCanvasElement, anisotropy: number): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = anisotropy;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Gabungkan tile Web Mercator menjadi satu citra ekuirektangular untuk patch.
 * Baris tile dipetakan ulang ke garis lintang linear (Mercator tidak linear
 * terhadap lintang), sehingga tidak ada peregangan vertikal di lintang tinggi.
 */
async function loadMercator(
  src: MercSource,
  lonMin: number, lonMax: number, latMin: number, latMax: number,
  w: number, h: number, anisotropy: number,
): Promise<PatchResult | null> {
  const segs = lonSegments(lonMin, lonMax);
  const spanLat = latMax - latMin;
  const spanLon = lonMax - lonMin;
  if (spanLat <= 0 || spanLon <= 0) return null;
  const laMin = Math.max(-85, latMin);
  const laMax = Math.min(85, latMax);
  if (laMax - laMin < 1e-5) return null;

  let z = src.maxZoom;
  for (; z > 0; z--) {
    let tiles = 0;
    for (const seg of segs) {
      const n = 2 ** z;
      const c0 = Math.floor(((seg.a + 180) / 360) * n);
      const c1 = Math.floor(((seg.b + 180) / 360) * n);
      const r0 = Math.floor(mercY(laMax) * n);
      const r1 = Math.floor(mercY(laMin) * n);
      tiles += (c1 - c0 + 1) * (r1 - r0 + 1);
    }
    const sourcePx = (spanLon / 360) * 2 ** z * 256;
    // batas 48 tile/tingkat: cukup untuk ketajaman sumber, tetapi tidak
    // membanjiri antrean 6 koneksi browser saat lima tingkat dimuat.
    if (tiles <= 48 && sourcePx <= w * 1.8) break;
  }
  if (z <= 0) return null;

  // Esri menjawab zoom yang belum tersedia dengan tile placeholder abu-abu
  // (HTTP 200), bukan 404. Turunkan zoom sampai satu tile tengah benar-benar
  // berisi citra; probe memakai cache yang sama dengan pemuatan sesudahnya.
  if (src.probe && z > 12) {
    for (let tries = 0; tries < 6 && z > 10; tries++) {
      const pn = 2 ** z;
      const lonC = (lonMin + lonMax) / 2;
      const col = ((Math.floor(((lonC + 180) / 360) * pn) % pn) + pn) % pn;
      const row = Math.min(pn - 1, Math.max(0, Math.floor(mercY((latMin + latMax) / 2) * pn)));
      const img = await loadImage(mercTileUrl(src, z, row, col));
      if (img && tileUsable(img)) break;
      z--;
      if (z <= 10) return null;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d');
  if (!g) return null;
  g.fillStyle = '#14161a';
  g.fillRect(0, 0, w, h);

  const n = 2 ** z;
  const mid = (lonMin + lonMax) / 2;
  const jobs: { promise: Promise<HTMLImageElement | null>; dx: number; dy: number; dw: number; dh: number }[] = [];
  for (const seg of segs) {
    const c0 = Math.floor(((seg.a + 180) / 360) * n);
    const c1 = Math.floor(((seg.b + 180) / 360) * n);
    const r0 = Math.floor(mercY(laMax) * n);
    const r1 = Math.floor(mercY(laMin) * n);
    for (let row = r0; row <= r1; row++) {
      if (row < 0 || row >= n) continue;
      const latTop = mercLat(row / n);
      const latBot = mercLat((row + 1) / n);
      const dy = ((latMax - latTop) / spanLat) * h;
      const dh = ((latTop - latBot) / spanLat) * h;
      for (let col = c0; col <= c1; col++) {
        let lonLeft = (col / n) * 360 - 180;
        lonLeft += 360 * Math.round((mid - lonLeft) / 360);
        const dx = ((lonLeft - lonMin) / spanLon) * w;
        const dw = (360 / n / spanLon) * w;
        if (dx >= w || dx + dw <= 0) continue;
        const wrapped = ((col % n) + n) % n;
        jobs.push({ promise: loadImage(mercTileUrl(src, z, row, wrapped)), dx, dy, dw, dh });
      }
    }
  }
  if (!jobs.length) return null;
  const results = await Promise.all(jobs.map(async (j) => {
    const img = await j.promise;
    return { img, ok: !!img && tileUsable(img), ...j };
  }));
  let loaded = 0;
  for (const r of results) if (r.ok) loaded++;
  if (loaded < Math.max(1, Math.floor(jobs.length * 0.75))) return null;
  for (const r of results) {
    if (!r.ok || !r.img) continue;
    let dx = r.dx, dy = r.dy, dw = r.dw, dh = r.dh;
    let sx = 0, sy = 0, sw = r.img.width, sh = r.img.height;
    if (dx < 0) { sx = (-dx / dw) * sw; sw -= sx; dw += dx; dx = 0; }
    if (dy < 0) { sy = (-dy / dh) * sh; sh -= sy; dh += dy; dy = 0; }
    if (dx + dw > w) dw = w - dx;
    if (dy + dh > h) dh = h - dy;
    if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) continue;
    // lebihkan 1 px agar celah subpiksel antar-tile tidak tampak sebagai garis
    try { g.drawImage(r.img, sx, sy, sw, sh, dx - 1, dy - 1, dw + 2, dh + 2); } catch { /* tile rusak dilewati */ }
  }
  return { texture: finishTexture(canvas, anisotropy), source: src.label };
}

/**
 * Ambil satu citra patch ekuirektangular (lat/lon) berukuran `size`²
 * dari sumber pertama yang berhasil. Null bila semuanya gagal.
 */
export async function loadPatchTexture(req: PatchRequest): Promise<PatchResult | null> {
  const key = surfaceSourceKey(req.bodyKey, req.bodyName);
  if (!key) return null;
  const chain = CHAINS[key];
  if (!chain) return null;

  const size = Math.max(256, Math.round(req.size));
  const anisotropy = req.anisotropy ?? 8;
  const latMin = Math.max(-89.9, req.lat - req.spanLat / 2);
  const latMax = Math.min(89.9, req.lat + req.spanLat / 2);
  if (latMax - latMin < 1e-5) return null;
  const lonMin = req.lon - req.spanLon / 2;
  const lonMax = req.lon + req.spanLon / 2;
  const spanLat = latMax - latMin;
  const spanLon = lonMax - lonMin;
  // tinggi mengikuti aspek sudut patch agar tidak ada peregangan horizontal
  const w = size;
  const h = Math.max(256, Math.min(2048, Math.round(size * (spanLat / Math.max(1e-6, spanLon)))));

  for (const src of chain) {
    if (src.kind === 'merc') {
      const res = await loadMercator(src, lonMin, lonMax, latMin, latMax, w, h, anisotropy);
      if (res) return res;
      continue;
    }

    if (src.kind === 'export') {
      const segments = lonSegments(lonMin, lonMax);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext('2d');
      if (!g) continue;
      g.fillStyle = '#14161a';
      g.fillRect(0, 0, w, h);
      let drawn = 0;
      for (const seg of segments) {
        const segW = Math.max(2, Math.round(w * (seg.f1 - seg.f0)));
        if (seg.f1 - seg.f0 < 0.002) continue;
        const img = await loadImage(exportUrl(src, seg.a, seg.b, latMin, latMax, segW, h));
        if (!img) continue;
        try {
          g.drawImage(img, Math.round(seg.f0 * w) - 1, -1, segW + 2, h + 2);
          drawn++;
        } catch { /* segmen ini dilewati */ }
      }
      if (drawn > 0) return { texture: finishTexture(canvas, anisotropy), source: src.label };
      continue;
    }

    // --- WMTS: gabungkan tile pada zoom tertinggi yang hemat permintaan ---
    const segments = lonSegments(lonMin, lonMax);
    const fullSpanDeg = spanLon;
    let z = src.maxZoom;
    for (; z > 0; z--) {
      const m = matrixOf(z);
      const tileDeg = 360 / m.w;
      const cols = Math.ceil(fullSpanDeg / tileDeg) + 2;
      const rows = Math.ceil(spanLat / (180 / m.h)) + 2;
      if (cols * rows <= 64) break;
    }
    const m = matrixOf(z);
    const cols = Math.ceil(fullSpanDeg / (360 / m.w)) + 2;
    const rows = Math.ceil(spanLat / (180 / m.h)) + 2;
    if (cols * rows > 120) continue;

    const canvas = document.createElement('canvas');
    // jangan perbesar citra di atas 2x resolusi asli tile (hemat memori/GPU);
    // batas 1,15x membuat patch Mercury hanya ~600 px padahal sumbernya
    // masih mampu ~1000 px, sehingga permukaan tampak lebih kabur dari aslinya.
    const srcPxW = (spanLon / (360 / m.w)) * 256;
    const cw = Math.max(256, Math.min(w, Math.round(srcPxW * 2)));
    const ch = Math.max(256, Math.round(cw * (h / w)));
    canvas.width = cw;
    canvas.height = ch;
    const g = canvas.getContext('2d');
    if (!g) continue;
    g.fillStyle = '#14161a';
    g.fillRect(0, 0, cw, ch);
    const target = lonMin + 180;
    const jobs: { promise: Promise<HTMLImageElement | null>; dx: number; dy: number; dw: number; dh: number }[] = [];
    const rowStart = rowForLat(z, latMax);
    const rowEnd = rowForLat(z, latMin);
    for (let row = rowStart; row <= rowEnd; row++) {
      if (row < 0 || row >= m.h) continue;
      const top = latTopOfRow(z, row);
      const bottom = latTopOfRow(z, row + 1);
      const dy = ((latMax - top) / spanLat) * ch;
      const dh = ((top - bottom) / spanLat) * ch;
      for (const seg of segments) {
        const segLonDeg = (seg.b - seg.a);
        if (segLonDeg <= 0) continue;
        const colStart = Math.floor(((seg.a + 180) / 360) * m.w);
        const colEnd = Math.floor(((seg.b + 180) / 360) * m.w);
        for (let col = colStart; col <= colEnd; col++) {
          const wrapped = ((col % m.w) + m.w) % m.w;
          const tileLon360 = (col / m.w) * 360;
          let t0 = tileLon360;
          t0 += 360 * Math.round((target - t0) / 360);
          const dx = ((t0 - target) / spanLon) * cw;
          const dw = (360 / m.w / spanLon) * cw;
          jobs.push({ promise: loadImage(tileUrl(src, z, row, wrapped)), dx, dy, dw, dh });
        }
      }
    }
    if (!jobs.length) continue;
    const results = await Promise.all(jobs.map(async (j) => ({ img: await j.promise, ...j })));
    let loaded = 0;
    for (const r of results) if (r.img) loaded++;
    if (loaded < Math.max(1, Math.floor(jobs.length * 0.6))) continue;
    for (const r of results) {
      if (!r.img) continue;
      let sx = 0, sy = 0, sw = r.img.width, sh = r.img.height;
      let dx = r.dx, dy = r.dy, dw = r.dw, dh = r.dh;
      if (dx < 0) { sx = (-dx / dw) * sw; sw -= sx; dw += dx; dx = 0; }
      if (dy < 0) { sy = (-dy / dh) * sh; sh -= sy; dh += dy; dy = 0; }
      if (dx + dw > cw) dw = cw - dx;
      if (dy + dh > ch) dh = ch - dy;
      if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) continue;
      try { g.drawImage(r.img, sx, sy, sw, sh, dx - 1, dy - 1, dw + 2, dh + 2); } catch { /* abaikan tile ini */ }
    }
    return { texture: finishTexture(canvas, anisotropy), source: src.label };
  }
  return null;
}
