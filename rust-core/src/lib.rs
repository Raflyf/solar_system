//! Solarium Core — komputasi berat untuk web (dijadikan WebAssembly).
//!
//! Isi:
//! - `planets_into`  : posisi 8 planet dari elemen Kepler JPL
//!   "Approximate Positions of the Planets" (Standish), Tabel 1 (1800–2050),
//!   sama dengan yang dipakai proyek web lama & diverifikasi terhadap JPL.
//! - `moons_into`    : posisi lokal 16 satelit terhadap planet induknya
//!   (anomali rata-rata M0, simpul, dan argumen periapsis dari JPL Solar
//!   System Dynamics "satellite elements"; Bulan memakai elemen ringkas
//!   Meeus: M0 = 134,963°, simpul = 125,045°).
//! - `comet_into`    : posisi Komet GF-1 (komet periodik untuk simulasi).
//! - `belt_into`     : generasi sabuk asteroid utama (seed tetap, deterministik).
//!
//! Konvensi koordinat:
//! - `planets_into` menulis AU dalam kerangka ekliptika J2000 `[x, y, z]`
//!   (z = kutub utara ekliptika), urutan Merkurius..Neptunus.
//! - `moons_into` menulis SATUAN DUNIA (1 unit = 1 jari-jari Bumi = 6371 km)
//!   dalam koordinat
//!   Three.js `[x, z_ekl, -y_ekl]` relatif terhadap planet induk.
//! - `comet_into` menulis AU dalam koordinat Three.js `[x, z_ekl, -y_ekl]`.
//!
//! ABI WASM dibuat manual tanpa wasm-bindgen agar dependensi nol:
//! JS memanggil `sol_alloc` untuk meminta buffer di memori linear WASM yang
//! sama, lalu membaca hasilnya lewat `Float64Array`/`Float32Array` atas
//! memori yang diekspor. Lihat `src/wasm.ts` di aplikasi web.

const RAD_KM: f64 = 6371.0;
const AU_KM: f64 = 149_597_870.7;
const DEG: f64 = std::f64::consts::PI / 180.0;

/// Elemen Kepler JPL Tabel 1: [a, ȧ, e, ė, I, İ, L, L̇, ϖ, ϖ̇, Ω, Ω̇]
/// a dalam AU, sudut derajat, laju per abad.
pub const PLANET_ELEMENTS: [[f64; 12]; 8] = [
    // Merkurius
    [0.38709927, 0.00000037, 0.20563593, 0.00001906, 7.00497902, -0.00594749,
     252.25032350, 149472.67411175, 77.45779628, 0.16047689, 48.33076593, -0.12534081],
    // Venus
    [0.72333566, 0.00000390, 0.00677672, -0.00004107, 3.39467605, -0.00078890,
     181.97909950, 58517.81538729, 131.60246718, 0.00268329, 76.67984255, -0.27769418],
    // Bumi
    [1.00000261, 0.00000562, 0.01671123, -0.00004392, -0.00001531, -0.01294668,
     100.46457166, 35999.37244981, 102.93768193, 0.32327364, 0.0, 0.0],
    // Mars
    [1.52371034, 0.00001847, 0.09339410, 0.00007882, 1.84969142, -0.00813131,
     -4.55343205, 19140.30268499, -23.94362959, 0.44441088, 49.55953891, -0.29257343],
    // Jupiter
    [5.20288700, -0.00011607, 0.04838624, -0.00013253, 1.30439695, -0.00183714,
     34.39644051, 3034.74612775, 14.72847983, 0.21252668, 100.47390909, 0.20469106],
    // Saturnus
    [9.53667594, -0.00125060, 0.05386179, -0.00050991, 2.48599187, 0.00193609,
     49.95424423, 1222.49362201, 92.59887831, -0.41897216, 113.66242448, -0.28867794],
    // Uranus
    [19.18916464, -0.00196176, 0.04725744, -0.00004397, 0.77263783, -0.00242939,
     313.23810451, 428.48202785, 170.95427630, 0.40805281, 74.01692503, 0.04240589],
    // Neptunus
    [30.06992276, 0.00026291, 0.00859048, 0.00005105, 1.77004347, 0.00035372,
     -55.12002969, 218.45945325, 44.96476227, -0.32241464, 131.78422574, -0.00508664],
];

pub const MOON_COUNT: usize = 16;

/// Elemen satelit: aKm, e, incl° (bidang Laplace bila tersedia), node°,
/// omega° (argumen periapsis), M0° (epoch J2000), periode hari (sideris),
/// periode presesi apsis (tahun, 0 = tidak diketahui), periode presesi simpul (tahun).
/// Urutan: Bulan, Phobos, Deimos, Io, Europa, Ganymede, Callisto,
/// Titan, Rhea, Iapetus, Titania, Oberon, Umbriel, Ariel, Miranda, Triton.
/// Oberon/Umbriel/Ariel/Miranda tidak ada di tabel JPL yang dipakai proyek
/// lama, jadi fasenya memakai konstanta pendekatan (tetap stabil & konsisten).
pub const MOON_ELEMENTS: [[f64; 9]; MOON_COUNT] = [
    // Bulan (elemen ringkas Meeus; laju presesi khusus di moon_local_units)
    [384400.0, 0.0549, 5.145, 125.045, 83.353, 134.963, 27.321661, 0.0, 0.0],
    // Phobos
    [9375.0, 0.015, 1.1, 169.2, 216.3, 189.7, 0.3189102, 1.1, 2.3],
    // Deimos
    [23457.0, 0.0, 1.8, 54.3, 0.0, 205.0, 1.2625, 0.0, 56.2],
    // Io
    [421800.0, 0.004, 0.0, 0.0, 49.1, 330.9, 1.769138, 1.333, 0.0],
    // Europa
    [671100.0, 0.009, 0.5, 184.0, 45.0, 345.4, 3.551181, 1.394, 30.202],
    // Ganymede
    [1070400.0, 0.001, 0.2, 58.5, 198.3, 324.8, 7.155588, 68.301, 137.812],
    // Callisto
    [1882700.0, 0.007, 0.3, 309.1, 43.8, 87.4, 16.69044, 277.921, 577.264],
    // Titan
    [1221900.0, 0.029, 0.3, 78.6, 78.3, 11.7, 15.945448, 346.68, 687.37],
    // Rhea
    [527200.0, 0.001, 0.3, 133.7, 44.3, 31.5, 4.517503, 33.939, 35.775],
    // Iapetus
    [3561700.0, 0.028, 7.6, 86.5, 254.5, 74.8, 79.331002, 1662.9, 3130.302],
    // Titania
    [436298.0, 0.002, 0.1, 29.5, 184.0, 68.1, 8.705869, 579.928, 1644.649],
    // Oberon (pendekatan; JPL tidak menyediakan di tabel lama)
    [583520.0, 0.001, 0.1, 80.0, 90.0, 140.0, 13.4632, 0.0, 0.0],
    // Umbriel (pendekatan)
    [265970.0, 0.004, 0.36, 200.0, 60.0, 300.0, 4.1442, 0.0, 0.0],
    // Ariel (pendekatan)
    [190930.0, 0.003, 0.31, 120.0, 30.0, 20.0, 2.5204, 0.0, 0.0],
    // Miranda (pendekatan)
    [129390.0, 0.0027, 4.34, 250.0, 150.0, 210.0, 1.4135, 0.0, 0.0],
    // Triton (retrograde: inklinasi Laplace 157,3°)
    [354800.0, 0.0, 157.3, 178.1, 0.0, 63.0, 5.876994, 0.0, 340.379],
];

fn wrap_pi(mut a: f64) -> f64 {
    while a > std::f64::consts::PI {
        a -= 2.0 * std::f64::consts::PI;
    }
    while a < -std::f64::consts::PI {
        a += 2.0 * std::f64::consts::PI;
    }
    a
}

fn solve_kepler(m: f64, e: f64) -> f64 {
    let m = wrap_pi(m);
    let mut ecc = m + e * m.sin();
    for _ in 0..24 {
        let de = (ecc - e * ecc.sin() - m) / (1.0 - e * ecc.cos());
        ecc -= de;
        if de.abs() < 1e-12 {
            break;
        }
    }
    ecc
}

/// Rotasi Rz(Ω)·Rx(I)·Rz(ω) atas vektor bidang orbit (xp, yp, 0).
fn rotate_to_ecliptic(xp: f64, yp: f64, incl_rad: f64, omega_rad: f64, node_rad: f64) -> [f64; 3] {
    let cw = omega_rad.cos();
    let sw = omega_rad.sin();
    let x1 = xp * cw - yp * sw;
    let y1 = xp * sw + yp * cw;
    let ci = incl_rad.cos();
    let si = incl_rad.sin();
    let y2 = y1 * ci;
    let z2 = y1 * si;
    let cn = node_rad.cos();
    let sn = node_rad.sin();
    [x1 * cn - y2 * sn, x1 * sn + y2 * cn, z2]
}

/// Posisi heliosentris satu planet (AU, ekliptika J2000).
pub fn planet_ecliptic_au(idx: usize, days_since_j2000: f64, out: &mut [f64; 3]) {
    let el = &PLANET_ELEMENTS[idx];
    let t = days_since_j2000 / 36525.0;
    let a = el[0] + el[1] * t;
    let e = el[2] + el[3] * t;
    let incl = (el[4] + el[5] * t) * DEG;
    let long = (el[6] + el[7] * t) * DEG;
    let wbar = (el[8] + el[9] * t) * DEG;
    let node = (el[10] + el[11] * t) * DEG;
    let omega = wbar - node;
    let mean = long - wbar;
    let ecc_anom = solve_kepler(mean, e);
    let xp = a * (ecc_anom.cos() - e);
    let yp = a * (1.0 - e * e).sqrt() * ecc_anom.sin();
    *out = rotate_to_ecliptic(xp, yp, incl, omega, node);
}

/// Semua planet sekaligus: 24 nilai AU ekliptika (Merkurius..Neptunus).
pub fn planets_into(days_since_j2000: f64, out: &mut [f64]) {
    debug_assert!(out.len() >= 24);
    for i in 0..8 {
        let mut v = [0.0; 3];
        planet_ecliptic_au(i, days_since_j2000, &mut v);
        out[i * 3] = v[0];
        out[i * 3 + 1] = v[1];
        out[i * 3 + 2] = v[2];
    }
}

/// Posisi lokal satelit (unit dunia Three.js, relatif planet induk).
pub fn moon_local_units(idx: usize, days_since_j2000: f64, out: &mut [f32; 3]) {
    let el = &MOON_ELEMENTS[idx];
    let (a_km, e, incl_deg) = (el[0], el[1], el[2]);
    let (mut node_deg, mut omega_deg, mean_rad);
    if idx == 0 {
        // Bulan — laju fundamental Meeus (derajat per abad Julian):
        // L' 481267,8813 · M' 477198,8676 · F 483202,0175
        // Ω  = 125,045 − 1934,1362·T   (simpul regresi, periode 18,6 thn)
        // ϖ  = 83,353 + 4069,0137·T    (perigee, periode 8,85 thn)
        // ω  = ϖ − Ω  → laju 6003,150°/abad
        // M memakai periode anomalistik (477198,868°/abad), BUKAN sideris.
        let t = days_since_j2000 / 36525.0;
        node_deg = 125.045 - 1934.1362 * t;
        // Argumen perigee ω = ϖ − Ω; di J2000: 83,353 − 125,045 = −41,692°.
        omega_deg = -41.692 + 6003.150 * t;
        mean_rad = (134.963 + 477198.868 * t) * DEG;
    } else {
        node_deg = el[3];
        omega_deg = el[4];
        // presesi apsis & simpul JPL (periode tahun; 0 = tidak diketahui)
        if el[7] > 0.0 {
            omega_deg += 360.0 * days_since_j2000 / (el[7] * 365.25);
        }
        if el[8] > 0.0 {
            node_deg += 360.0 * days_since_j2000 / (el[8] * 365.25);
        }
        mean_rad = el[5] * DEG + 2.0 * std::f64::consts::PI * days_since_j2000 / el[6];
    }
    let ecc_anom = solve_kepler(mean_rad, e);
    let xp = a_km * (ecc_anom.cos() - e);
    let yp = a_km * (1.0 - e * e).sqrt() * ecc_anom.sin();
    let v = rotate_to_ecliptic(xp, yp, incl_deg * DEG, omega_deg * DEG, node_deg * DEG);
    // ekliptika (x, y, z-utara) -> Three (x, z, -y), satuan jari-jari Bumi
    out[0] = (v[0] / RAD_KM) as f32;
    out[1] = (v[2] / RAD_KM) as f32;
    out[2] = (-v[1] / RAD_KM) as f32;
}

/// Semua satelit sekaligus: 48 nilai f32 (unit dunia Three.js).
pub fn moons_into(days_since_j2000: f64, out: &mut [f32]) {
    debug_assert!(out.len() >= MOON_COUNT * 3);
    for i in 0..MOON_COUNT {
        let mut v = [0.0f32; 3];
        moon_local_units(i, days_since_j2000, &mut v);
        out[i * 3] = v[0];
        out[i * 3 + 1] = v[1];
        out[i * 3 + 2] = v[2];
    }
}

/// Elemen Komet GF-1 (komet periodik fiktif untuk simulasi game).
pub const COMET_A_AU: f64 = 9.6;
pub const COMET_E: f64 = 0.88;
pub const COMET_INCL_DEG: f64 = 12.0;
pub const COMET_NODE_DEG: f64 = 58.0;
pub const COMET_PERIARG_DEG: f64 = 111.0;
pub const COMET_PERIOD_DAYS: f64 = 29.0 * 365.25;

/// Posisi komet (AU) dalam koordinat Three.js `[x, z_ekl, -y_ekl]`.
pub fn comet_into(days_since_j2000: f64, perihelion_days_since_j2000: f64, out: &mut [f64; 3]) {
    let mean = 2.0 * std::f64::consts::PI * (days_since_j2000 - perihelion_days_since_j2000)
        / COMET_PERIOD_DAYS;
    let ecc_anom = solve_kepler(mean, COMET_E);
    let xp = COMET_A_AU * (ecc_anom.cos() - COMET_E);
    let yp = COMET_A_AU * (1.0 - COMET_E * COMET_E).sqrt() * ecc_anom.sin();
    let v = rotate_to_ecliptic(
        xp,
        yp,
        COMET_INCL_DEG * DEG,
        COMET_PERIARG_DEG * DEG,
        COMET_NODE_DEG * DEG,
    );
    out[0] = v[0];
    out[1] = v[2];
    out[2] = -v[1];
}

/// RNG deterministik (splitmix64) untuk sabuk asteroid.
struct SplitMix(u64);
impl SplitMix {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
    fn gauss(&mut self) -> f64 {
        // aproksimasi normal dari 4 seragam
        (self.next_f64() + self.next_f64() + self.next_f64() + self.next_f64() - 2.0) * 0.5
    }
}

/// Sabuk asteroid utama: per batuan 5 f32 `[x, y, z, skala, rotY]`
/// dalam unit dunia Three.js. Sabuk nyata 2,12–3,30 SA, inklinasi ±14°.
pub fn belt_into(seed: u64, count: u32, out: &mut [f32]) {
    debug_assert!(out.len() >= (count as usize) * 5);
    let mut rng = SplitMix(seed ^ 0x5A17_2024);
    let au_units = AU_KM / RAD_KM;
    for i in 0..count as usize {
        let au = 2.12 + rng.next_f64() * (3.30 - 2.12);
        let th = rng.next_f64() * 2.0 * std::f64::consts::PI;
        let r = au * au_units;
        let incl = rng.gauss() * 14.0 * DEG;
        let y = r * incl.sin();
        let horizontal = r * incl.cos();
        let base = i * 5;
        out[base] = (horizontal * th.cos()) as f32;
        out[base + 1] = y as f32;
        out[base + 2] = (horizontal * th.sin()) as f32;
        // skala batuan nyata: 25–127 km (0,004–0,02 jari-jari Bumi);
        // debu sabuk yang terlihat dari jauh digambar sebagai Points di TS.
        out[base + 3] = (0.004 + rng.next_f64() * 0.016) as f32;
        out[base + 4] = (rng.next_f64() * 2.0 * std::f64::consts::PI) as f32;
    }
}

/* =======================================================================
   Lapisan C ABI untuk WebAssembly (tanpa wasm-bindgen).
   SAFETY: pemanggil (JavaScript) wajib menyediakan buffer poin valid
   berisi nilai yang cukup untuk jumlah yang diminta, persis seperti
   kontrak slicing di bawah ini.
   ======================================================================= */

/// Versi ABI (naikkan bila layout berubah).
#[no_mangle]
pub extern "C" fn sol_version() -> u32 {
    1
}

/// Alokasikan `n` byte di memori linear WASM. Pemilik: pemanggil,
/// wajib dibebaskan dengan `sol_dealloc(ptr, n)`.
#[no_mangle]
pub extern "C" fn sol_alloc(n: u32) -> *mut u8 {
    let mut v = vec![0u8; n as usize];
    let ptr = v.as_mut_ptr();
    std::mem::forget(v);
    ptr
}

/// Bebaskan buffer dari `sol_alloc`.
#[no_mangle]
pub extern "C" fn sol_dealloc(ptr: *mut u8, n: u32) {
    if ptr.is_null() || n == 0 {
        return;
    }
    // SAFETY: ptr berasal dari sol_alloc dengan panjang n yang sama.
    unsafe {
        drop(Vec::from_raw_parts(ptr, n as usize, n as usize));
    }
}

/// Tulis 24 f64 posisi planet (AU ekliptika) ke `out`.
#[no_mangle]
pub extern "C" fn sol_planets(days_since_j2000: f64, out: *mut f64) {
    // SAFETY: JS menyediakan buffer >= 24 f64 (lihat wasm.ts).
    let slice = unsafe { std::slice::from_raw_parts_mut(out, 24) };
    planets_into(days_since_j2000, slice);
}

/// Tulis 48 f32 posisi lokal satelit (unit dunia) ke `out`.
#[no_mangle]
pub extern "C" fn sol_moons(days_since_j2000: f64, out: *mut f32) {
    // SAFETY: JS menyediakan buffer >= 48 f32 (lihat wasm.ts).
    let slice = unsafe { std::slice::from_raw_parts_mut(out, MOON_COUNT * 3) };
    moons_into(days_since_j2000, slice);
}

/// Tulis 3 f64 posisi komet (AU Three.js) ke `out`.
#[no_mangle]
pub extern "C" fn sol_comet(days_since_j2000: f64, peri_days: f64, out: *mut f64) {
    // SAFETY: JS menyediakan buffer >= 3 f64 (lihat wasm.ts).
    let slice = unsafe { std::slice::from_raw_parts_mut(out, 3) };
    let mut v = [0.0; 3];
    comet_into(days_since_j2000, peri_days, &mut v);
    slice.copy_from_slice(&v);
}

/// Tulis data sabuk asteroid (count*5 f32) ke `out`.
#[no_mangle]
pub extern "C" fn sol_belt(seed: u64, count: u32, out: *mut f32) {
    // SAFETY: JS menyediakan buffer >= count*5 f32 (lihat wasm.ts).
    let slice = unsafe { std::slice::from_raw_parts_mut(out, (count as usize) * 5) };
    belt_into(seed, count, slice);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dist3(a: &[f64], b: &[f64]) -> f64 {
        ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
    }

    #[test]
    fn earth_distance_about_1au_at_j2000() {
        let mut v = [0.0; 3];
        planet_ecliptic_au(2, 0.0, &mut v);
        let r = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        assert!((r - 1.0).abs() < 0.02, "jarak Bumi dari Matahari = {r} AU");
    }

    #[test]
    fn mercury_period_about_88_days() {
        let mut a = [0.0; 3];
        let mut b = [0.0; 3];
        planet_ecliptic_au(0, 0.0, &mut a);
        planet_ecliptic_au(0, 87.969, &mut b);
        assert!(dist3(&a, &b) < 0.05, "Merkurius harus kembali setelah 88 hari");
    }

    #[test]
    fn moon_distance_stays_near_real() {
        let mut v = [0.0f32; 3];
        moon_local_units(0, 5000.0, &mut v);
        let km = ((v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt() as f64) * RAD_KM;
        assert!((km - 384400.0).abs() < 25000.0, "jarak Bulan = {km} km");
    }

    #[test]
    fn comet_within_aphelion() {
        let mut v = [0.0; 3];
        comet_into(800.0, 0.0, &mut v);
        let r = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        assert!(r > 0.5 && r < COMET_A_AU * (1.0 + COMET_E) + 0.01);
    }

    #[test]
    fn belt_radii_in_annulus() {
        let mut out = vec![0f32; 5 * 200];
        belt_into(42, 200, &mut out);
        let au_units = (AU_KM / RAD_KM) as f32;
        for chunk in out.chunks(5) {
            let r = (chunk[0] * chunk[0] + chunk[1] * chunk[1] + chunk[2] * chunk[2]).sqrt() / au_units;
            assert!(r > 2.0 && r < 3.45, "radius sabuk {r} AU di luar anulus");
        }
    }

    #[test]
    fn moon_eclipse_2024_alignment() {
        // Gerhana Matahari total 8 Apr 2024 ~18:17 UTC: Bulan harus
        // hampir tepat di antara Bumi dan Matahari (pemisahan < 2°).
        let days = 8864.262; // hari sejak J2000 untuk 2024-04-08 18:17 UTC
        let mut earth = [0.0; 3];
        planet_ecliptic_au(2, days, &mut earth);
        let mut m = [0.0f32; 3];
        moon_local_units(0, days, &mut m);
        // Three (x,z,-y) -> ekliptika (x,-z,y), dalam km
        let moon_ecl = [m[0] as f64 * RAD_KM, -(m[2] as f64) * RAD_KM, m[1] as f64 * RAD_KM];
        let to_sun = [-earth[0] * AU_KM, -earth[1] * AU_KM, -earth[2] * AU_KM];
        let dot = (moon_ecl[0] * to_sun[0] + moon_ecl[1] * to_sun[1] + moon_ecl[2] * to_sun[2])
            / ((moon_ecl[0].powi(2) + moon_ecl[1].powi(2) + moon_ecl[2].powi(2)).sqrt()
                * (to_sun[0].powi(2) + to_sun[1].powi(2) + to_sun[2].powi(2)).sqrt());
        let sep_deg = dot.clamp(-1.0, 1.0).acos() / DEG;
        assert!(sep_deg < 2.0, "pemisahan gerhana {sep_deg}° (model Bulan meleset)");
    }

}
