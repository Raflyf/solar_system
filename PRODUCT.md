# Solarium v2: Product Brief

Inferensi dari brief eksplisit pengguna (12 Des 2026), bukan wawancara.

## Pengguna & tujuan
Penjelajah antariksa rumahan berbahasa Indonesia yang ingin merasakan
tata surya sebenarnya: bukan kartun: lalu menerbangkannya sebagai game.

## Janji produk
1. **Skala 1:1 nyata.** Jarak dan radius benda langit asli (unit dunia =
   jari-jari Bumi). Planet jauh memang tampak seperti titik; penanda +
   zoom presisi menyelesaikannya, sama seperti versi lama.
2. **Langit nyata.** Bima Sakti terkalibrasi dari piksel tekstur,
   21.183 bintang HYG pada posisi RA/Dec J2000 yang benar, 88 rasi
   Stellarium, objek langit dalam pada posisi aslinya.
3. **Posisi nyata.** Ephemeris Kepler JPL untuk tanggal sebenarnya,
   termasuk fase Bulan dari geometri Matahari–Bulan–Bumi.
4. **Bisa diterbangkan.** Jet JF-01 dengan fisika inersia + pewarisan
   gerak planet induk, misi berantai, warp, autopilot, radar, dan suara
   sintetis: tanpa mengubah skala fisiknya.

## Bukan tujuan awal (kini sudah ditambahkan)
- Mode POV permukaan (Google Earth) ditambahkan setelah rilis awal v2:
  pengamat di permukaan planet/satelit mana pun dengan lat/bujur nyata,
  detail permukaan dari citra resmi Esri World Imagery (Bumi) dan
  mosaik NASA Trek (Bulan, Mars, serta tile global badan lain) bila
  tersedia. Quadtree tile dengan zoom yang ditentukan posisi/ketinggian/
  fov menjaga detail dekat tetap tajam tanpa tambalan persegi, dan
  pemuatan diprioritaskan di frustum kamera tanpa mengganti tekstur saat
  menoleh.
- Panel peristiwa langit historis: ditunda; inti v2 adalah langit,
  planet, dan penerbangan.

## Arsitektur (keputusan yang diminta pengguna)
- **TypeScript + Vite** untuk UI/game (type-safe, modular).
- **Rust → WebAssembly** untuk proses berat: ephemeris 8 planet + 16
  satelit per frame, posisi komet, generasi sabuk asteroid.
  Fallback TypeScript yang setara bila WASM gagal dimuat.
- Teksur & data lama dipakai ulang sebagai aset terverifikasi
  (NASA/USGS textures, STARS_LABELED/OTHER, skycultures Stellarium);
  kode lama tidak dipakai dan sudah dihapus dari repo.
