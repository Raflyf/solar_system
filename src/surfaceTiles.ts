/**
 * Pyramid tile permukaan POV dari citra resmi (bukan karangan).
 *
 * - `merc`: tile Web Mercator 256 px (Esri World Imagery untuk Bumi).
 *   `x = bujur`, `y = Mercator`, zoom 0..18; z19 di banyak daerah masih
 *   berupa tile placeholder abu-abu HTTP 200 sehingga ditolak `tileImageUsable`.
 * - `grid`: tile global NASA Trek 2:1 (`w = 2^(z+1)`, `h = 2^z`, baris 0 =
 *   kutub utara), untuk Bulan, Mars, Merkurius, Venus, dan satelit.
 *
 * Semua tile di-cache sebagai HTMLImageElement; tekstur GPU dibuat oleh
 * pemanggil lewat `loadTileTexture`.
 */
import * as THREE from 'three';

export interface TilePyramid {
  key: string;
  kind: 'merc' | 'grid';
  base: string;
  ext: 'jpg' | 'png';
  maxZoom: number;
  label: string;
  /** Tolak tile placeholder abu-abu seragam (Esri). */
  probe?: boolean;
}

function grid(body: string, layer: string, ext: 'jpg' | 'png', maxZoom: number, label: string): TilePyramid {
  return {
    key: body.toLowerCase(),
    kind: 'grid',
    base: `https://trek.nasa.gov/tiles/${body}/EQ/${layer}/1.0.0/default/default028mm`,
    ext, maxZoom, label,
  };
}

const PYR: Record<string, TilePyramid> = {
  earth: {
    key: 'earth', kind: 'merc',
    base: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile',
    ext: 'jpg', maxZoom: 18, probe: true,
    label: 'Esri World Imagery (© Esri, Maxar, Earthstar Geographics)',
  },
  moon: grid('Moon', 'LRO_WAC_Mosaic_Global_303ppd_v02', 'jpg', 8, 'NASA LRO WAC 303 ppd (NASA/GSFC/Arizona State University)'),
  mars: grid('Mars', 'Mars_Viking_MDIM21_ClrMosaic_global_232m', 'jpg', 7, 'NASA Mars Viking MDIM21 232 m (USGS/JPL)'),
  mercury: grid('Mercury', 'Mercury_MESSENGER_MDIS_Basemap_BDR_Mosaic_Global_166m', 'jpg', 7, 'NASA MESSENGER MDIS 166 m'),
  venus: grid('Venus', 'Venus_Magellan_C3-MDIR_Global_Mosaic_2025m', 'png', 5, 'NASA Magellan C3-MDIR 2 km'),
  io: grid('Io', 'Io_GalileoSSI_Voyager_Global_Mosaic_ClrMerge_1km', 'png', 4, 'NASA Galileo/Voyager Io 1 km'),
  europa: grid('Europa', '20150218_europa_global_map_20000x10000', 'png', 5, 'NASA Galileo Europa 1 km'),
  ganymede: grid('Ganymede', 'Ganymede_Voyager_GalileoSSI_global_mosaic_1km', 'png', 5, 'NASA Voyager/Galileo Ganymede 1 km'),
  rhea: grid('Rhea', 'RH_120803_DLR_basemap', 'jpg', 4, 'NASA Cassini/DLR Rhea 1 km'),
  iapetus: grid('Iapetus', 'Iapetus_Cassini_Voyager_mosaic_global_783m', 'jpg', 3, 'NASA Cassini/Voyager Iapetus 783 m'),
  phobos: grid('Phobos', 'Phobos_Viking_Mosaic_40ppd_DLRcontrol', 'jpg', 5, 'NASA Viking/DLR Phobos 1,4 km'),
  titan: grid('Titan', 'TitanISS2018June.proj.scale', 'jpg', 3, 'NASA Cassini ISS Titan (2018)'),
};

const NO_TILE: Record<string, string> = {
  bumi: 'earth', bulan: 'moon', merkurius: 'mercury',
};

export function surfaceSourceKey(bodyKey: string, bodyName: string): string | null {
  if (bodyKey === 'earth') return 'earth';
  if (bodyKey === 'mars') return 'mars';
  const lower = bodyName.toLowerCase();
  const key = NO_TILE[lower] ?? lower;
  return key in PYR ? key : null;
}

export function surfacePyramid(bodyKey: string, bodyName: string): TilePyramid | null {
  const key = surfaceSourceKey(bodyKey, bodyName);
  return key ? PYR[key] ?? null : null;
}

export interface LonLatBox {
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
}

const RAD = Math.PI / 180;

function mercY(lat: number): number {
  const s = Math.sin(Math.max(-85.0511, Math.min(85.0511, lat)) * RAD);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}

function mercLat(y: number): number {
  return (2 * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - Math.PI / 2) / RAD;
}

export function tileCols(p: TilePyramid, z: number): number {
  return p.kind === 'merc' ? 2 ** z : 2 ** (z + 1);
}

export function tileRows(p: TilePyramid, z: number): number {
  return 2 ** z;
}

/** Daftar tile akar (z0) yang menutupi seluruh bola. */
export function rootTiles(p: TilePyramid): { x: number; y: number }[] {
  return p.kind === 'merc' ? [{ x: 0, y: 0 }] : [{ x: 0, y: 0 }, { x: 1, y: 0 }];
}

export function tileBounds(p: TilePyramid, z: number, x: number, y: number): LonLatBox | null {
  if (x < 0 || y < 0 || x >= tileCols(p, z) || y >= tileRows(p, z)) return null;
  if (p.kind === 'merc') {
    const n = 2 ** z;
    return {
      lonMin: (x / n) * 360 - 180,
      lonMax: ((x + 1) / n) * 360 - 180,
      latMin: Math.max(-85.0511, mercLat((y + 1) / n)),
      latMax: Math.min(85.0511, mercLat(y / n)),
    };
  }
  const cols = 2 ** (z + 1);
  const rows = 2 ** z;
  const latMax = 90 - (y / rows) * 180;
  return {
    lonMin: (x / cols) * 360 - 180,
    lonMax: ((x + 1) / cols) * 360 - 180,
    latMin: latMax - 180 / rows,
    latMax,
  };
}

export function tileUrl(p: TilePyramid, z: number, x: number, y: number): string {
  return p.kind === 'merc'
    ? `${p.base}/${z}/${y}/${x}`
    : `${p.base}/${z}/${y}/${x}.${p.ext}`;
}

const imgCache = new Map<string, Promise<HTMLImageElement | null>>();

function loadImage(url: string): Promise<HTMLImageElement | null> {
  const hit = imgCache.get(url);
  if (hit) {
    // segarkan urutan LRU
    imgCache.delete(url);
    imgCache.set(url, hit);
    return hit;
  }
  const p = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    let settled = false;
    const done = (v: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => {
      img.src = '';
      imgCache.delete(url);
      done(null);
    }, 15000);
    img.onload = () => done(img);
    img.onerror = () => { imgCache.delete(url); done(null); };
    img.src = url;
  });
  if (imgCache.size > 700) {
    const oldest = imgCache.keys().next().value;
    if (oldest !== undefined) {
      const pending = imgCache.get(oldest);
      void pending;
      imgCache.delete(oldest);
    }
  }
  imgCache.set(url, p);
  return p;
}

/** Tile placeholder Esri: bidang abu-abu terang hampir seragam. */
let probeCanvas: HTMLCanvasElement | null = null;
export function tileImageUsable(img: HTMLImageElement): boolean {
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

/** Muat gambar tile (cache global). Null bila 404/jaringan gagal. */
export function loadTileImage(p: TilePyramid, z: number, x: number, y: number): Promise<HTMLImageElement | null> {
  return loadImage(tileUrl(p, z, x, y));
}

/** Muat tile sebagai THREE.Texture; `tex` null bila gagal atau placeholder. */
export async function loadTileTexture(
  p: TilePyramid, z: number, x: number, y: number, anisotropy: number,
): Promise<{ tex: THREE.Texture | null; placeholder: boolean }> {
  const img = await loadTileImage(p, z, x, y);
  if (!img) return { tex: null, placeholder: false };
  if (p.probe && !tileImageUsable(img)) return { tex: null, placeholder: true };
  const tex = new THREE.Texture(img);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = anisotropy;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return { tex, placeholder: false };
}

/** Ekspor mercator helpers untuk pemetaan geometri tile Mercator. */
export function mercatorY(lat: number): number { return mercY(lat); }
export function mercatorLat(y: number): number { return mercLat(y); }
