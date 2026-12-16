# Solarium v2: Design System ("Cosmic Editorial")

Bahasa visual dipinjam dari proyek video-studio pengguna
(␣compositions/captions-cosmic.html): kartu putih tegas, tinta pekat,
aksen biru elektrik, tipografi sans 800 yang rapat.

## Token
- Tinta: `#14181F` · Kertas: `#FFFFFF` · Aksen: `#1F56B3` (aktif `#2F7CFF`)
- Emas misi: `#FFB35C` · Bahaya: `#FF5D5D` · Cyan HUD: `#7DF3FF`
- Radius kartu 14px, pil tombol 999px, bayangan keras `0 3px 0 ink`
  pada tombol (tekanan fisik 2px saat aktif).
- Tipografi: Inter/"Segoe UI" system stack, 800–900, tracking −0,02em
  untuk judul; angka tabular untuk data. Inter dipertahankan sebagai
  kontinuitas brand dari video-studio (detector impeccable menandainya
  sebagai font yang sering dipakai: keputusan sadar demi identitas).
- Spasi mengikuti grid 8px; panel terang (baca/info) vs panel gelap kaca
  (HUD kokpit, bilah waktu) dipisah tegas per mode.

## Mode permukaan
- **Experience** (canvas langit adalah produknya; UI menyingkir,
  bisa disembunyikan total dengan H) + **Operate** (panel info,
  pencarian, kontrol waktu: kepadatan informasi tinggi, kontras >= 4,5:1).
- Permukaan benda digambar sebagai **quadtree tile** piramida citra resmi:
  setiap tile mengikuti batas lintang/bujur sumbernya pada bola, dipecah
  ke empat anak hanya setelah keempatnya siap, dan induk tetap tampil
  selama menunggu. Tidak ada alpha-fade, jadi tidak ada garis sambungan
  atau kedipan. Zoom tile ditentukan posisi pengamat, ketinggian, fov, dan
  kemiringan permukaan; arah pandang hanya memprioritaskan pemuatan di
  frustum, tidak pernah menukar tekstur yang sudah tampil. Semua tingkat
  zoom memakai segmen grid tile yang sama sehingga batas induk-anak bebas
  T-junction, dan warna tile memudar ke peta global seiring jarak kamera
  agar batas LOD di kejauhan tidak tampak sebagai kotak. Rok keliling tile
  dan pita peta global 360° di bawahnya menutup celah, sementara fragmen di
  sisi jauh cakrawala sejati dibuang di shader agar siluet planet mulus.
- Langit POV memakai palet atmosfer per badan (Bumi, Venus, Mars, gas
  giant, Titan) dengan kabut horizon yang menyatu ke warna langit;
  bintang diredupkan dan orbit/sabuk asteroid disembunyikan agar langit
  tetap bersih seperti dilihat dari permukaan.
- Mode jet memakai HUD gelap aeronautika klasik (cyan/amber di atas
  kaca gelap) karena keterbacaan sekilas saat terbang lebih penting
  daripada identitas editorial.

## Gerak
Transisi kamera smoothstep 1,6s, toast memudar, tombol menekan 2px.
Tidak ada animasi dekoratif yang bersaing dengan langit.

## Aksesibilitas
Fokus terlihat (outline aksen), target sentuh >= 36px untuk tombol
utama, `prefers-reduced-motion` mematikan transisi.
