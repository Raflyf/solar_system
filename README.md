# Solarium v2 : Tata Surya 1:1, Langit Bima Sakti Nyata, Mode Jet JF-01

Rebuild total dari proyek web lama (versi Three.js polos, sudah dihapus dari repo).
Arsitektur baru: **TypeScript + Vite** untuk antarmuka dan game,
**Rust → WebAssembly** untuk komputasi berat, **Three.js** untuk grafis.
Hanya data terverifikasi yang diwarisi dari proyek lama: tekstur NASA/USGS,
elemen orbit JPL, katalog bintang HYG, dan garis rasi Stellarium -
semuanya diolah ulang oleh pipeline di repo ini.

## Menjalankan

```bash
npm install
npm run dev        # pengembangan di http://127.0.0.1:5173
npm run build      # typecheck + build produksi ke dist/
npm run preview    # pratinjau hasil build
```

Di Windows, bila Vite/esbuild gagal menghapus berkas temp di folder
sistem, arahkan TEMP ke folder lokal dulu:
`$env:TEMP=(Resolve-Path .tmp); $env:TMP=$env:TEMP; npm run build`

Tekstur diambil dari folder `assets/` di root repo (tidak diduplikasi):
plugin di `vite.config.ts` menyajikannya saat dev dan menyalin berkas
terpilih (~29 MB) ke `dist/assets` saat build.

## Inti Rust/WASM (`rust-core/`)

Ephemeris Kepler JPL (8 planet), posisi 16 satelit alami (elemen JPL),
Komet GF-1, dan generasi sabuk asteroid dihitung di Rust, diekspor
sebagai WebAssembly murni (37 KB, tanpa wasm-bindgen), lalu dibaca
TypeScript lewat memori linear. Bila WASM gagal termuat, implementasi
TypeScript yang setara di `src/astro.ts` mengambil alih.

```powershell
powershell -ExecutionPolicy Bypass -File tools/build-wasm.ps1
cargo test --manifest-path rust-core/Cargo.toml   # 5 uji lulus
python tools/build_stars.py                       # regenerasi data bintang
```

Data bintang (`public/data/stars.json`, 21.183 bintang) dibangun dari
`src/12-stars-data.js` versi lama oleh `tools/build_stars.py` dengan
saluran terverifikasi (median segmen rasi 5°, jarak sudut antar-bintang
cocok dengan hukum bola langit dari RA/Dec referensi).

## Kontrol

| Tombol | Fungsi |
|---|---|
| `W A S D`, `Q E`, panah | Terbang bebas / terbang jet |
| `Shift` | Turbo / afterburner |
| Seret mouse, roda | Putar pandangan / zoom sampai permukaan · mode jet: belok / throttle |
| Klik benda | Fokus (mode bebas) · tujuan warp (mode jet) |
| `J` | Mode Jet JF-01 (misi, HUD, radar, suara) |
| `C` `G` `X` `F` `N` | Jet: kamera kokpit, autopilot, warp, bantuan, bisu |
| `1`–`8`, `0`, `M` | Fokus planet / Matahari / sistem satelit |
| `L` `O` `P` `T` `H` | Label / orbit / jeda / tanggal / sembunyikan UI |
| Spasi | Lepas fokus / jeda · mode jet: rem |

## Realisme langit

- Bola Bima Sakti terkalibrasi empiris dari piksel tekstur ESO
  (U = 0,5−(RA−266,405)/360, baris-atas = (90−Dec)/180; diuji pada
  pusat galaksi, Cygnus, dan Carina) sehingga pita galaksi, bintang
  HYG, dan rasi duduk pada posisi langit yang sama.
- Planet: shader dengan terminator lembut, lampu kota malam Bumi,
  lapisan awan bergerak, kilau specular samudra, rim atmosfer
  Fresnel, bayangan planet pada cincin Saturnus (Divisi Cassini),
  cincin samar Uranus/Neptunus, penggelapan limb Matahari.
- Aurora Bumi di kedua kutub magnetik (hidup hanya di sisi malam),
  fase Bulan dari geometri nyata, tanggal simulasi = tanggal
  sebenarnya saat halaman dibuka.

## Mode Permukaan (POV)

Klik benda lalu **Berada di Permukaan**: kamera berada di titik
lintang/bujur nyata benda itu (default Bumi: Cianjur), dengan langit
siang/senja/malam sesuai posisi Matahari sebenarnya. Seret untuk
melihat sekeliling, roda untuk zoom lensa, WASD untuk berpindah tempat,
`Esc` untuk keluar.

Detail permukaan dibangun sebagai **quadtree tile** dari piramida citra
resmi (Esri World Imagery untuk Bumi; WMTS 2:1 NASA Trek untuk benda
lain), bukan bidang datar atau tudung clipmap. Setiap tile mengikuti
batas lintang/bujur sumbernya tepat pada bola, sehingga tidak ada kotak
layar atau tambalan persegi.

- Tingkat zoom tile ditentukan murni oleh geometri pengamat: posisi
  lintang/bujur, ketinggian, fov, dan kemiringan permukaan terhadap garis
  pandang. Arah pandang hanya memprioritaskan tile mana yang dimuat lebih
  dulu; menoleh ke atas/bawah tidak pernah mengganti tekstur yang sudah
  tampil.
- Setiap tile yang direncanakan langsung punya mesh: bila teksturnya belum
  tiba, mesh memakai tekstur leluhur terdekat yang sudah ada (dipetakan ke
  sub-persegi tile lewat offset/repeat) atau peta global. Tekstur asli hanya
  mengganti uniform saat tiba, tanpa membangun ulang geometri/material,
  sehingga tidak pernah ada lubang, kotak hitam, atau lompatan frame.
- Sebuah quad baru dipecah ke empat anaknya setelah keempat mesh anak siap;
  selama menunggu, induknya tetap tampil. Tidak ada alpha-fade atau
  z-fighting. Tidak ada bola fallback di bawah tile untuk benda bertile;
  benda tanpa sumber tile memakai satu bola peta global.
- Segmen grid tiap tile dibulatkan ke pangkat dua dari rentang tile
  (2x2 di zoom dalam, maks. 64x64 di akar), jadi anak selalu memakai tepat
  separuh segmen induk: titik tepinya berimpit tanpa T-junction, sementara
  beban geometri tetap ringan.
- Warna tile detail memudar mulus ke peta global seiring jarak kamera
  (bukan seiring arah pandang), jadi batas antartile di kejauhan dan
  cakrawala tidak tampak sebagai kotak dengan warna berbeda.
- Tepi tile memakai rok (skirt) keliling. Fragmen di sisi jauh cakrawala
  sejati bola (diuji pada radius permukaan, termasuk rok) dibuang di shader,
  sehingga siluet planet selalu mulus tanpa potongan tile atau bidang datar
  yang mengambang di atas cakrawala.
- Pemuatan tile diprioritaskan per tingkat zoom (kasar dulu agar seluruh
  permukaan cepat bertekstur nyata), lalu tile di frustum dan terdekat
  kamera lebih dulu; hingga 16 permintaan berjalan bersamaan.
- Ketinggian awal tiap benda disesuaikan dengan resolusi sumbernya agar
  citra tidak langsung tampak sebagai pembesaran ekstrem. Laju WASD naik
  mengikuti ketinggian (dekat tanah lambat, di orbit cepat); Shift 6x.

Sumber citra resmi per benda:

| Benda | Sumber detail |
| --- | --- |
| Bumi | Esri World Imagery (tile Web Mercator, hingga z18) |
| Bulan, Mars, Merkurius, Venus, Io, Europa, Ganymede, Rhea, Iapetus, Phobos, Titan | NASA Trek WMTS 2:1 (maks. zoom sesuai mosaik) |
| Benda lain | peta global NASA yang sama dengan bola planetnya |

Tidak ada tekstur karangan/prosedural di permukaan mana pun: bila tile
tidak tersedia, yang dipakai adalah peta global NASA dengan offset dan
repeat yang benar. Garis orbit dan sabuk asteroid disembunyikan selama
POV karena keduanya lapisan skematik, bukan benda langit.

## Skala

Semua benda langit **skala 1:1** (1 unit dunia = 1 jari-jari Bumi).
Yang diperbesar hanya wahana buatan manusia (jet, stasiun, gerbang,
probe) agar bisa dimainkan: planet luar pun tetap memerlukan warp.

## Deploy

Vercel: `npm run build` → `dist/` (lihat `vercel.json` di root).
Aplikasi lama sudah dihapus dari repo dan tidak lagi disimpan di riwayat git.
