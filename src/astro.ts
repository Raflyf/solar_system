/**
 * Data & matematika astronomi Solarium v2.
 *
 * Sumber data (diverifikasi silang dengan proyek lama):
 * - Planet: elemen Kepler JPL "Approximate Positions of the Planets"
 *   Tabel 1 (Standish 1992), NASA/JPL — https://ssd.jpl.nasa.gov/planets/approx_pos.html
 * - Satelit: JPL Solar System Dynamics "satellite elements"
 *   https://ssd.jpl.nasa.gov/sats/elem/ (M0, simpul, periapsis, periode);
 *   Bulan memakai elemen ringkas Meeus.
 * - Tekstur & info benda: NASA/USGS (folder assets proyek lama).
 *
 * Fungsi `*Fallback` adalah implementasi TypeScript yang setara dengan
 * inti Rust/WASM (rust-core) — dipakai hanya bila WASM gagal dimuat.
 */
import * as THREE from 'three';

export const RAD_KM = 6371;
export const AU_KM = 149597870.7;
export const AU_UNITS = AU_KM / RAD_KM; // 1 SA dalam unit dunia (1000 km)
export const J2000_JD = 2451545.0;
export const DEG = Math.PI / 180;
export const OBLIQUITY = 23.4392811 * DEG;

/* ============================== definisi data ============================== */

export interface PlanetDef {
  key: string;
  name: string;
  radiusKm: number;
  rotationHours: number;
  periodDays: number;
  tiltDeg: number;
  /** azimuth arah kemiringan poros (derajat, kosmetik pada teleskop) */
  poleAzimuthDeg: number;
  flattening: number;
  color: number;
  tex: string;
  atmo: { color: number; strength: number; radiusFactor: number } | null;
  spec: number;
  ring?: { innerKm: number; outerKm: number; tex?: string; faint?: boolean };
  info: [string, string][];
}

export interface MoonDef {
  name: string;
  hostKey: string;
  radiusKm: number;
  aKm: number;
  periodDays: number;
  e: number;
  inclDeg: number;
  color: number;
  tex: string | null;
  tidallyLocked: boolean;
}

export const SUN_INFO: [string, string][] = [
  ['Diameter', '1.392.700 km'],
  ['Massa', '99,86% massa Tata Surya'],
  ['Suhu permukaan', '± 5.505 °C (5.778 K)'],
  ['Suhu inti', '± 15 juta °C'],
  ['Rotasi', '± 25,4 hari (khatulistiwa)'],
  ['Tipe', 'Bintang katai kuning G2V'],
];

export const PLANETS: PlanetDef[] = [
  {
    key: 'mercury', name: 'Merkurius', radiusKm: 2440, rotationHours: 1407.6, periodDays: 87.969,
    tiltDeg: 0.034, poleAzimuthDeg: 70, flattening: 0, color: 0x9c968c, tex: 'mercury.jpg',
    atmo: null, spec: 0.01,
    info: [['Diameter', '4.880 km'], ['Jarak dari Matahari', '57,9 juta km (0,39 SA)'], ['Periode orbit', '88 hari Bumi'], ['Rotasi', '58,6 hari Bumi'], ['Suhu permukaan', '−173 °C hingga 427 °C'], ['Satelit', 'Tidak ada']],
  },
  {
    key: 'venus', name: 'Venus', radiusKm: 6052, rotationHours: -5832.5, periodDays: 224.701,
    tiltDeg: 177.36, poleAzimuthDeg: 282, flattening: 0, color: 0xe8d5a8, tex: 'venus.jpg',
    atmo: { color: 0xf0dcae, strength: 0.5, radiusFactor: 1.07 }, spec: 0.05,
    info: [['Diameter', '12.104 km'], ['Jarak dari Matahari', '108,2 juta km (0,72 SA)'], ['Periode orbit', '224,7 hari Bumi'], ['Rotasi', '243 hari Bumi (retrograde)'], ['Suhu permukaan', '± 464 °C (terpanas)'], ['Satelit', 'Tidak ada']],
  },
  {
    key: 'earth', name: 'Bumi', radiusKm: 6371, rotationHours: 23.9345, periodDays: 365.256,
    tiltDeg: 23.44, poleAzimuthDeg: 35, flattening: 0.00335, color: 0x2a5a9e, tex: 'earth_day.jpg',
    atmo: { color: 0x4d9fff, strength: 0.9, radiusFactor: 1.025 }, spec: 0.85,
    info: [['Diameter', '12.742 km'], ['Jarak dari Matahari', '149,6 juta km (1 SA)'], ['Periode orbit', '365,25 hari Bumi'], ['Rotasi', '23 jam 56 menit'], ['Suhu rata-rata', '± 15 °C (NASA: 288 K)'], ['Satelit', '1 — Bulan']],
  },
  {
    key: 'mars', name: 'Mars', radiusKm: 3390, rotationHours: 24.6229, periodDays: 686.98,
    tiltDeg: 25.19, poleAzimuthDeg: 325, flattening: 0.0059, color: 0xc1603a, tex: 'mars.jpg',
    atmo: { color: 0xd98a5e, strength: 0.3, radiusFactor: 1.04 }, spec: 0.02,
    info: [['Diameter', '6.779 km'], ['Jarak dari Matahari', '227,9 juta km (1,52 SA)'], ['Periode orbit', '687 hari Bumi'], ['Rotasi', '24 jam 37 menit'], ['Suhu permukaan', '−153 °C hingga 20 °C'], ['Satelit', '2 — Phobos & Deimos']],
  },
  {
    key: 'jupiter', name: 'Jupiter', radiusKm: 71492, rotationHours: 9.925, periodDays: 4332.589,
    tiltDeg: 3.13, poleAzimuthDeg: 201, flattening: 0.0649, color: 0xd8b88a, tex: 'jupiter.jpg',
    atmo: { color: 0xe8d0a8, strength: 0.18, radiusFactor: 1.02 }, spec: 0.08,
    info: [['Diameter', '142.984 km'], ['Jarak dari Matahari', '778,6 juta km (5,21 SA)'], ['Periode orbit', '11,86 tahun Bumi'], ['Rotasi', '9 jam 56 menit'], ['Suhu awan', '± −108 °C'], ['Satelit', '95 yang terkonfirmasi (NASA, 2024)']],
  },
  {
    key: 'saturn', name: 'Saturnus', radiusKm: 60268, rotationHours: 10.656, periodDays: 10759.22,
    tiltDeg: 26.73, poleAzimuthDeg: 40, flattening: 0.098, color: 0xe8d8b0, tex: 'saturn.jpg',
    atmo: { color: 0xf0e2bc, strength: 0.25, radiusFactor: 1.028 }, spec: 0.08,
    ring: { innerKm: 74500, outerKm: 140220, tex: 'saturn_ring.png' },
    info: [['Diameter', '120.536 km'], ['Jarak dari Matahari', '1,43 miliar km (9,58 SA)'], ['Periode orbit', '29,45 tahun Bumi'], ['Rotasi', '10 jam 39 menit'], ['Suhu awan', '± −178 °C'], ['Satelit', '274 yang terkonfirmasi (NASA, 2026)']],
  },
  {
    key: 'uranus', name: 'Uranus', radiusKm: 25559, rotationHours: -17.24, periodDays: 30685.4,
    tiltDeg: 97.77, poleAzimuthDeg: 140, flattening: 0.0229, color: 0xa8e0e4, tex: 'uranus.jpg',
    atmo: { color: 0xbcecf0, strength: 0.5, radiusFactor: 1.06 }, spec: 0.12,
    ring: { innerKm: 41800, outerKm: 51150, faint: true },
    info: [['Diameter', '51.118 km'], ['Jarak dari Matahari', '2,87 miliar km (19,2 SA)'], ['Periode orbit', '84 tahun Bumi'], ['Rotasi', '17 jam 14 menit (menggelinding)'], ['Kemiringan poros', '97,8° — nyaris rebah'], ['Satelit', '29 yang diketahui (NASA, 2026)']],
  },
  {
    key: 'neptune', name: 'Neptunus', radiusKm: 24764, rotationHours: 16.11, periodDays: 60189.0,
    tiltDeg: 28.32, poleAzimuthDeg: 260, flattening: 0.0171, color: 0x4a7ad8, tex: 'neptune.jpg',
    atmo: { color: 0x7fa8ff, strength: 0.55, radiusFactor: 1.055 }, spec: 0.12,
    ring: { innerKm: 41837, outerKm: 62930, faint: true },
    info: [['Diameter', '49.528 km'], ['Jarak dari Matahari', '4,50 miliar km (30,1 SA)'], ['Periode orbit', '164,8 tahun Bumi'], ['Rotasi', '16 jam 7 menit'], ['Suhu awan', '± −214 °C'], ['Satelit', '16 yang diketahui (NASA, 2024)']],
  },
];

/** Arah kutub utara planet (RA, Dec derajat J2000) — IAU WGCCRE
 * (Archinal et al. 2018), sama dengan data terverifikasi proyek lama. */
export const PLANET_POLES: Record<string, [number, number]> = {
  mercury: [281.0103, 61.4155],
  venus: [272.76, 67.16],
  earth: [0.0, 90.0],
  mars: [317.269202, 54.432516],
  jupiter: [268.056595, 64.495303],
  saturn: [40.589, 83.537],
  uranus: [257.311, -15.175],
  neptune: [299.36, 43.46],
  sun: [286.13, 63.87],
};

/** Urutan WAJIB sama dengan MOON_ELEMENTS di rust-core. */
export const MOONS: MoonDef[] = [
  { name: 'Bulan', hostKey: 'earth', radiusKm: 1737.4, aKm: 384400, periodDays: 27.321661, e: 0.0549, inclDeg: 5.145, color: 0xb0aca6, tex: 'moon.jpg', tidallyLocked: true },
  { name: 'Phobos', hostKey: 'mars', radiusKm: 11.3, aKm: 9375, periodDays: 0.3189102, e: 0.015, inclDeg: 1.08, color: 0x8a8078, tex: 'phobos.jpg', tidallyLocked: true },
  { name: 'Deimos', hostKey: 'mars', radiusKm: 6.2, aKm: 23457, periodDays: 1.2625, e: 0, inclDeg: 1.79, color: 0x9a9088, tex: 'deimos.jpg', tidallyLocked: true },
  { name: 'Io', hostKey: 'jupiter', radiusKm: 1821.6, aKm: 421800, periodDays: 1.769138, e: 0.004, inclDeg: 0.05, color: 0xd8c47a, tex: 'io.jpg', tidallyLocked: true },
  { name: 'Europa', hostKey: 'jupiter', radiusKm: 1560.8, aKm: 671100, periodDays: 3.551181, e: 0.009, inclDeg: 0.47, color: 0xcbb59a, tex: 'europa.jpg', tidallyLocked: true },
  { name: 'Ganymede', hostKey: 'jupiter', radiusKm: 2634.1, aKm: 1070400, periodDays: 7.155588, e: 0.001, inclDeg: 0.2, color: 0x9a8d7d, tex: 'ganymede.jpg', tidallyLocked: true },
  { name: 'Callisto', hostKey: 'jupiter', radiusKm: 2410.3, aKm: 1882700, periodDays: 16.69044, e: 0.007, inclDeg: 0.51, color: 0x8a7a68, tex: 'callisto.jpg', tidallyLocked: true },
  { name: 'Titan', hostKey: 'saturn', radiusKm: 2574.7, aKm: 1221900, periodDays: 15.945448, e: 0.029, inclDeg: 0.35, color: 0xd89a4a, tex: 'titan.jpg', tidallyLocked: true },
  { name: 'Rhea', hostKey: 'saturn', radiusKm: 763.8, aKm: 527200, periodDays: 4.517503, e: 0.001, inclDeg: 0.34, color: 0xc8c4bc, tex: 'rhea.jpg', tidallyLocked: true },
  { name: 'Iapetus', hostKey: 'saturn', radiusKm: 734.5, aKm: 3561700, periodDays: 79.331002, e: 0.028, inclDeg: 15.47, color: 0xa89c88, tex: 'iapetus.jpg', tidallyLocked: true },
  { name: 'Titania', hostKey: 'uranus', radiusKm: 788.9, aKm: 436298, periodDays: 8.705869, e: 0.002, inclDeg: 0.34, color: 0xb8b0a8, tex: 'titania.jpg', tidallyLocked: true },
  { name: 'Oberon', hostKey: 'uranus', radiusKm: 761.4, aKm: 583520, periodDays: 13.4632, e: 0.001, inclDeg: 0.1, color: 0xa8a098, tex: null, tidallyLocked: true },
  { name: 'Umbriel', hostKey: 'uranus', radiusKm: 584.7, aKm: 265970, periodDays: 4.1442, e: 0.004, inclDeg: 0.36, color: 0x989088, tex: null, tidallyLocked: true },
  { name: 'Ariel', hostKey: 'uranus', radiusKm: 578.9, aKm: 190930, periodDays: 2.5204, e: 0.003, inclDeg: 0.31, color: 0xb0a8a0, tex: null, tidallyLocked: true },
  { name: 'Miranda', hostKey: 'uranus', radiusKm: 235.8, aKm: 129390, periodDays: 1.4135, e: 0.0027, inclDeg: 4.34, color: 0xc8c0b8, tex: null, tidallyLocked: true },
  { name: 'Triton', hostKey: 'neptune', radiusKm: 1353.4, aKm: 354800, periodDays: 5.876994, e: 0, inclDeg: 23.4, color: 0xc9b8a8, tex: 'triton.jpg', tidallyLocked: true },
];

export const BELT = { count: 2400, minAU: 2.12, maxAU: 3.30, seed: 2024 };

/* ===================== ephemeris cadangan (TypeScript) ===================== */

const JPL_ELEMENTS: readonly (readonly number[])[] = [
  [0.38709927, 0.00000037, 0.20563593, 0.00001906, 7.00497902, -0.00594749, 252.25032350, 149472.67411175, 77.45779628, 0.16047689, 48.33076593, -0.12534081],
  [0.72333566, 0.00000390, 0.00677672, -0.00004107, 3.39467605, -0.00078890, 181.97909950, 58517.81538729, 131.60246718, 0.00268329, 76.67984255, -0.27769418],
  [1.00000261, 0.00000562, 0.01671123, -0.00004392, -0.00001531, -0.01294668, 100.46457166, 35999.37244981, 102.93768193, 0.32327364, 0.0, 0.0],
  [1.52371034, 0.00001847, 0.09339410, 0.00007882, 1.84969142, -0.00813131, -4.55343205, 19140.30268499, -23.94362959, 0.44441088, 49.55953891, -0.29257343],
  [5.20288700, -0.00011607, 0.04838624, -0.00013253, 1.30439695, -0.00183714, 34.39644051, 3034.74612775, 14.72847983, 0.21252668, 100.47390909, 0.20469106],
  [9.53667594, -0.00125060, 0.05386179, -0.00050991, 2.48599187, 0.00193609, 49.95424423, 1222.49362201, 92.59887831, -0.41897216, 113.66242448, -0.28867794],
  [19.18916464, -0.00196176, 0.04725744, -0.00004397, 0.77263783, -0.00242939, 313.23810451, 428.48202785, 170.95427630, 0.40805281, 74.01692503, 0.04240589],
  [30.06992276, 0.00026291, 0.00859048, 0.00005105, 1.77004347, 0.00035372, -55.12002969, 218.45945325, 44.96476227, -0.32241464, 131.78422574, -0.00508664],
];

const MOON_ELEMENTS_TS: readonly (readonly number[])[] = [
  // Bulan: aKm, e, incl, node, omega, M0, periode sideris, P_apsis(thn), P_node(thn)
  // (Bulan memakai laju Meeus khusus di moonsIntoFallback)
  [384400.0, 0.0549, 5.145, 125.045, 83.353, 134.963, 27.321661, 0.0, 0.0],
  [9375.0, 0.015, 1.1, 169.2, 216.3, 189.7, 0.3189102, 1.1, 2.3],
  [23457.0, 0.0, 1.8, 54.3, 0.0, 205.0, 1.2625, 0.0, 56.2],
  [421800.0, 0.004, 0.0, 0.0, 49.1, 330.9, 1.769138, 1.333, 0.0],
  [671100.0, 0.009, 0.5, 184.0, 45.0, 345.4, 3.551181, 1.394, 30.202],
  [1070400.0, 0.001, 0.2, 58.5, 198.3, 324.8, 7.155588, 68.301, 137.812],
  [1882700.0, 0.007, 0.3, 309.1, 43.8, 87.4, 16.69044, 277.921, 577.264],
  [1221900.0, 0.029, 0.3, 78.6, 78.3, 11.7, 15.945448, 346.68, 687.37],
  [527200.0, 0.001, 0.3, 133.7, 44.3, 31.5, 4.517503, 33.939, 35.775],
  [3561700.0, 0.028, 7.6, 86.5, 254.5, 74.8, 79.331002, 1662.9, 3130.302],
  [436298.0, 0.002, 0.1, 29.5, 184.0, 68.1, 8.705869, 579.928, 1644.649],
  [583520.0, 0.001, 0.1, 80.0, 90.0, 140.0, 13.4632, 0.0, 0.0],
  [265970.0, 0.004, 0.36, 200.0, 60.0, 300.0, 4.1442, 0.0, 0.0],
  [190930.0, 0.003, 0.31, 120.0, 30.0, 20.0, 2.5204, 0.0, 0.0],
  [129390.0, 0.0027, 4.34, 250.0, 150.0, 210.0, 1.4135, 0.0, 0.0],
  [354800.0, 0.0, 157.3, 178.1, 0.0, 63.0, 5.876994, 0.0, 340.379],
];

export const COMET = {
  aAU: 9.6, e: 0.88, inclDeg: 12, nodeDeg: 58, periArgDeg: 111,
  periodDays: 29 * 365.25,
};

function wrapPi(a: number): number {
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function solveKepler(m: number, e: number): number {
  const mm = wrapPi(m);
  let ecc = mm + e * Math.sin(mm);
  for (let i = 0; i < 24; i++) {
    const de = (ecc - e * Math.sin(ecc) - mm) / (1 - e * Math.cos(ecc));
    ecc -= de;
    if (Math.abs(de) < 1e-12) break;
  }
  return ecc;
}

function rotateToEcliptic(xp: number, yp: number, incl: number, omega: number, node: number, out: number[]): void {
  const cw = Math.cos(omega), sw = Math.sin(omega);
  const x1 = xp * cw - yp * sw;
  const y1 = xp * sw + yp * cw;
  const ci = Math.cos(incl), si = Math.sin(incl);
  const y2 = y1 * ci, z2 = y1 * si;
  const cn = Math.cos(node), sn = Math.sin(node);
  out[0] = x1 * cn - y2 * sn;
  out[1] = x1 * sn + y2 * cn;
  out[2] = z2;
}

/** Cadangan TS: 24 nilai AU ekliptika (Merkurius..Neptunus). */
export function planetsIntoFallback(days: number, out: Float64Array): void {
  const t = days / 36525;
  const tmp = [0, 0, 0];
  for (let i = 0; i < 8; i++) {
    const el = JPL_ELEMENTS[i];
    const a = el[0] + el[1] * t;
    const e = el[2] + el[3] * t;
    const incl = (el[4] + el[5] * t) * DEG;
    const long = (el[6] + el[7] * t) * DEG;
    const wbar = (el[8] + el[9] * t) * DEG;
    const node = (el[10] + el[11] * t) * DEG;
    const ecc = solveKepler(long - wbar, e);
    const xp = a * (Math.cos(ecc) - e);
    const yp = a * Math.sqrt(1 - e * e) * Math.sin(ecc);
    rotateToEcliptic(xp, yp, incl, wbar - node, node, tmp);
    out[i * 3] = tmp[0]; out[i * 3 + 1] = tmp[1]; out[i * 3 + 2] = tmp[2];
  }
}

/** Cadangan TS: 48 nilai f32 posisi lokal satelit (unit Three.js). */
export function moonsIntoFallback(days: number, out: Float32Array): void {
  const tmp = [0, 0, 0];
  for (let i = 0; i < MOON_ELEMENTS_TS.length; i++) {
    const el = MOON_ELEMENTS_TS[i];
    const [aKm, e, inclDeg] = el;
    let nodeDeg: number;
    let omegaDeg: number;
    let meanRad: number;
    if (i === 0) {
      // Bulan — laju fundamental Meeus (derajat per abad Julian)
      const T = days / 36525;
      nodeDeg = 125.045 - 1934.1362 * T;
      omegaDeg = -41.692 + 6003.15 * T; // argumen perigee = ϖ − Ω (J2000: 83,353−125,045)
      meanRad = (134.963 + 477198.868 * T) * DEG;
    } else {
      nodeDeg = el[3];
      omegaDeg = el[4];
      if (el[7] > 0) omegaDeg += (360 * days) / (el[7] * 365.25);
      if (el[8] > 0) nodeDeg += (360 * days) / (el[8] * 365.25);
      meanRad = el[5] * DEG + (2 * Math.PI * days) / el[6];
    }
    const ecc = solveKepler(meanRad, e);
    const xp = aKm * (Math.cos(ecc) - e);
    const yp = aKm * Math.sqrt(1 - e * e) * Math.sin(ecc);
    rotateToEcliptic(xp, yp, inclDeg * DEG, omegaDeg * DEG, nodeDeg * DEG, tmp);
    out[i * 3] = tmp[0] / RAD_KM;
    out[i * 3 + 1] = tmp[2] / RAD_KM;
    out[i * 3 + 2] = -tmp[1] / RAD_KM;
  }
}

/** Cadangan TS: posisi komet GF-1 (AU, koordinat Three.js). */
export function cometIntoFallback(days: number, periDays: number, out: Float64Array): void {
  const mean = (2 * Math.PI * (days - periDays)) / COMET.periodDays;
  const ecc = solveKepler(mean, COMET.e);
  const xp = COMET.aAU * (Math.cos(ecc) - COMET.e);
  const yp = COMET.aAU * Math.sqrt(1 - COMET.e * COMET.e) * Math.sin(ecc);
  const tmp = [0, 0, 0];
  rotateToEcliptic(xp, yp, COMET.inclDeg * DEG, COMET.periArgDeg * DEG, COMET.nodeDeg * DEG, tmp);
  out[0] = tmp[0]; out[1] = tmp[2]; out[2] = -tmp[1];
}

/* ============================== konversi arah ============================== */

/** RA/Dec (derajat, J2000) -> vektor satuan Three.js. */
export function radecToThreeDir(raDeg: number, decDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const ra = raDeg * DEG, dec = decDeg * DEG;
  const sinb = Math.sin(dec) * Math.cos(OBLIQUITY) - Math.cos(dec) * Math.sin(OBLIQUITY) * Math.sin(ra);
  const beta = Math.asin(Math.max(-1, Math.min(1, sinb)));
  const lam = Math.atan2(
    Math.sin(ra) * Math.cos(OBLIQUITY) + Math.tan(dec) * Math.sin(OBLIQUITY),
    Math.cos(ra),
  );
  const ex = Math.cos(beta) * Math.cos(lam);
  const ey = Math.cos(beta) * Math.sin(lam);
  const ez = Math.sin(beta);
  return out.set(ex, ez, -ey);
}

/** Vektor satuan Three.js -> RA/Dec (derajat). Invers dari radecToThreeDir. */
export function threeDirToRadec(dir: THREE.Vector3): { raDeg: number; decDeg: number } {
  const ex = dir.x, ey = -dir.z, ez = dir.y;
  const yeq = ey * Math.cos(OBLIQUITY) - ez * Math.sin(OBLIQUITY);
  const zeq = ey * Math.sin(OBLIQUITY) + ez * Math.cos(OBLIQUITY);
  let ra = Math.atan2(yeq, ex) / DEG;
  if (ra < 0) ra += 360;
  return { raDeg: ra, decDeg: Math.asin(Math.max(-1, Math.min(1, zeq))) / DEG };
}

export interface GalacticBasis { gc: THREE.Vector3; ngp: THREE.Vector3; lonDir: THREE.Vector3 }

/**
 * Basis galaksi dalam koordinat Three.js.
 * GC = pusat galaksi (RA 17j45m, Dec −28,9°), NGP = kutub utara galaksi
 * (RA 12j51m, Dec +27,13°), lonDir = arah lonsitudo galaksi menaik
 * (= NGP × GC, terverifikasi: Cygnus jatuh di l≈84°, b≈2°).
 */
export function galacticBasis(): GalacticBasis {
  const gc = radecToThreeDir(266.405, -28.936, new THREE.Vector3());
  const ngp = radecToThreeDir(192.859508, 27.128336, new THREE.Vector3());
  const lonDir = new THREE.Vector3().crossVectors(ngp, gc).normalize();
  return { gc, ngp, lonDir };
}

export function dirToGalactic(dir: THREE.Vector3, basis: GalacticBasis): { lDeg: number; bDeg: number } {
  const b = Math.asin(Math.max(-1, Math.min(1, dir.dot(basis.ngp))));
  let l = Math.atan2(dir.dot(basis.lonDir), dir.dot(basis.gc)) / DEG;
  if (l < 0) l += 360;
  return { lDeg: l, bDeg: b / DEG };
}

/* ============================== waktu & JD ============================== */

export function dateToJd(d: Date): number {
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const frac = (d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600) / 24;
  if (m <= 2) { y -= 1; m += 12; }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + frac + B - 1524.5;
}

export function jdToDate(jd: number): Date {
  const z = Math.floor(jd + 0.5);
  const f = jd + 0.5 - z;
  let a = z;
  if (z >= 2299161) {
    const alpha = Math.floor((z - 1867216.25) / 36524.25);
    a = z + 1 + alpha - Math.floor(alpha / 4);
  }
  const B = a + 1524;
  const C = Math.floor((B - 122.1) / 365.25);
  const D = Math.floor(365.25 * C);
  const E = Math.floor((B - D) / 30.6001);
  const day = B - D - Math.floor(30.6001 * E) + f;
  const month = E < 14 ? E - 1 : E - 13;
  const year = month > 2 ? C - 4716 : C - 4715;
  const dayInt = Math.floor(day);
  const ms = Math.round((day - dayInt) * 86400000);
  return new Date(Date.UTC(year, month - 1, dayInt) + ms);
}

export function daysNow(): number {
  return (Date.now() - Date.UTC(2000, 0, 1, 12)) / 86400000;
}

/* ============================== format ============================== */

export function fmtIntID(n: number): string {
  const neg = n < 0;
  let s = String(Math.round(Math.abs(n)));
  let out = '';
  while (s.length > 3) { out = '.' + s.slice(-3) + out; s = s.slice(0, -3); }
  return (neg ? '-' : '') + s + out;
}

export function fmtKm(km: number): string {
  if (km >= 1e9) return (km / 1e9).toFixed(2).replace('.', ',') + ' M km';
  if (km >= 1e6) return (km / 1e6).toFixed(2).replace('.', ',') + ' jt km';
  return fmtIntID(km) + ' km';
}

export function fmtRA(raDeg: number): string {
  const h = raDeg / 15;
  const hh = Math.floor(h);
  const mm = Math.floor((h - hh) * 60);
  const ss = ((h - hh) * 60 - mm) * 60;
  return `${String(hh).padStart(2, '0')}j ${String(mm).padStart(2, '0')}m ${ss.toFixed(1).replace('.', ',')}d`;
}

export function fmtDec(decDeg: number): string {
  const sign = decDeg < 0 ? '−' : '+';
  const a = Math.abs(decDeg);
  const dd = Math.floor(a);
  const mm = Math.floor((a - dd) * 60);
  const ss = ((a - dd) * 60 - mm) * 60;
  return `${sign}${dd}° ${String(mm).padStart(2, '0')}′ ${ss.toFixed(1).replace('.', ',')}″`;
}
