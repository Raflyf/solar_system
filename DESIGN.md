# Solarium v2 — Design System ("Cosmic Editorial")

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
  sebagai font yang sering dipakai — keputusan sadar demi identitas).
- Spasi mengikuti grid 8px; panel terang (baca/info) vs panel gelap kaca
  (HUD kokpit, bilah waktu) dipisah tegas per mode.

## Mode permukaan
- **Experience** (canvas langit adalah produknya; UI menyingkir,
  bisa disembunyikan total dengan H) + **Operate** (panel info,
  pencarian, kontrol waktu: kepadatan informasi tinggi, kontras >= 4,5:1).
- Mode jet memakai HUD gelap aeronautika klasik (cyan/amber di atas
  kaca gelap) karena keterbacaan sekilas saat terbang lebih penting
  daripada identitas editorial.

## Gerak
Transisi kamera smoothstep 1,6s, toast memudar, tombol menekan 2px.
Tidak ada animasi dekoratif yang bersaing dengan langit.

## Aksesibilitas
Fokus terlihat (outline aksen), target sentuh >= 36px untuk tombol
utama, `prefers-reduced-motion` mematikan transisi.
