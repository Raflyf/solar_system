#!/usr/bin/env python3
"""Bangun data bintang v2 dari katalog lama proyek (HYG v4.1 + Stellarium).

Masukan (repo solarsistem):
  data-sources/12-stars-data.js          STARS_LABELED + STARS_OTHER
                                [nama,bayer,con,mag,x,y,z,r,g,b,spektrum,...]
                                x,y,z = kartesian ekuatorial J2000 (parsek)
  data-sources/13-constellations-data.js CONSTELLATIONS (skycultures Stellarium,
                                segmen dinyatakan sebagai indeks larik gabungan)

Keluaran:
  v2/public/data/stars.json         [x,y,z,mag,r,g,b,nama,kode_rasi,spektrum,
                                     jarak_parsec, penunjukan_bayer]
                                     x,y,z vektor satuan Three.js
  v2/public/data/constellations.json {segments, groups:[{con,full,stars}]}
  v2/public/data/stars.meta.json     digest & asal-usul data

Catatan: berkas assets_raw/constellation_lines_hip.txt TIDAK dipakai -
ID di dalamnya tidak cocok dengan kolom hip/id HYG v3.8 (median panjang
segmennya ~88°), persis alasan proyek lama beralih ke data Stellarium.

Jalankan: python tools/build_stars.py   (dari root repo)
"""
import hashlib
import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]  # root repo (skrip tinggal di tools/)
OUT = ROOT / "public" / "data"
EPS = math.radians(23.4392811)
MAG_LIMIT = 7.3


def extract_js_array(text: str, var_name: str):
    """Ambil literal larik JS untuk `const VAR = [...];` lalu parse sebagai JSON."""
    start = text.index(f"const {var_name} = [") + len(f"const {var_name} = ")
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                # JS memakai \' di dalam string ber-quote ganda; JSON menolaknya.
                # JS juga mengizinkan koma ekor (trailing comma): buang keduanya.
                import re as _re
                raw = text[start:i + 1].replace("\\'", "'")
                raw = _re.sub(r",(\s*[\]}])", r"\1", raw)
                return json.loads(raw)
    raise ValueError(f"larik {var_name} tidak tertutup")


def eq_to_three_unit(x: float, y: float, z: float):
    """Kartesian ekuatorial -> vektor satuan Three.js (x, z_ekl, -y_ekl).

    Rotasi ekuatorial->ekliptika yang benar (buku teks astronomi):
      y_ekl = cosε·y + sinε·z
      z_ekl = −sinε·y + cosε·z
    (tanda ini diverifikasi terhadap rumus β/λ standar dan jarak sudut
    antar-bintang yang diketahui, mis. Sirius–Rasalhague.)
    """
    r = math.sqrt(x * x + y * y + z * z) or 1.0
    x, y, z = x / r, y / r, z / r
    ye = y * math.cos(EPS) + z * math.sin(EPS)
    ze = -y * math.sin(EPS) + z * math.cos(EPS)
    return [round(x, 7), round(ze, 7), round(-ye, 7)]


def main() -> None:
    stars_src = extract_js_array(
        (ROOT / "data-sources/12-stars-data.js").read_text(encoding="utf-8", errors="ignore"), "STARS_LABELED",
    ) + extract_js_array(
        (ROOT / "data-sources/12-stars-data.js").read_text(encoding="utf-8", errors="ignore"), "STARS_OTHER",
    )
    constellations = extract_js_array(
        (ROOT / "data-sources/13-constellations-data.js").read_text(encoding="utf-8", errors="ignore"), "CONSTELLATIONS",
    )
    print(f"sumber: {len(stars_src)} bintang katalog lama, {len(constellations)} rasi")

    referenced = set()
    for c in constellations:
        for seg in c.get("segments", []):
            referenced.update(seg)

    stars = []
    remap = {}
    for old_idx, row in enumerate(stars_src):
        # [nama, bayer, con, mag, x, y, z, r, g, b, spect, ...]
        name, _bayer, con, mag = row[0], row[1], row[2], float(row[3])
        if mag > MAG_LIMIT and old_idx not in referenced:
            continue
        x, y, z = eq_to_three_unit(float(row[4]), float(row[5]), float(row[6]))
        dist_pc = math.sqrt(float(row[4]) ** 2 + float(row[5]) ** 2 + float(row[6]) ** 2)
        remap[old_idx] = len(stars)
        stars.append([
            x, y, z, round(mag, 2),
            int(row[7]), int(row[8]), int(row[9]),
            name or "", con or "", row[10] or "",
            round(dist_pc, 3), _bayer or "",
        ])

    segments = []
    groups = []
    for c in constellations:
        idxs = []
        for seg in c.get("segments", []):
            mapped = [remap[i] for i in seg if i in remap]
            for a, b in zip(mapped, mapped[1:]):
                segments.append([a, b])
            idxs.extend(mapped)
        if idxs:
            groups.append({"con": c.get("nama", ""), "full": c.get("nama_panjang", ""), "stars": sorted(set(idxs))})

    # verifikasi kewarasan: panjang sudut segmen harus kecil (beberapa derajat)
    if segments:
        angs = []
        for a, b in segments:
            va, vb = stars[a][:3], stars[b][:3]
            d = max(-1.0, min(1.0, sum(p * q for p, q in zip(va, vb))))
            angs.append(math.degrees(math.acos(d)))
        angs.sort()
        median = angs[len(angs) // 2]
        print(f"segmen: {len(segments)} · rasi: {len(groups)} · median sudut segmen {median:.2f}° · maks {angs[-1]:.1f}°")
        assert median < 20, "median sudut segmen tidak masuk akal: pemetaan indeks salah"

    OUT.mkdir(parents=True, exist_ok=True)
    stars_bytes = json.dumps(stars, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    const_bytes = json.dumps({"segments": segments, "groups": groups}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    (OUT / "stars.json").write_bytes(stars_bytes)
    (OUT / "constellations.json").write_bytes(const_bytes)
    digest = "sha256:" + hashlib.sha256(stars_bytes + const_bytes + b"v2-stellarium").hexdigest()
    meta = {
        "format": "solarium-stars-v2",
        "generatedBy": "v2/tools/build_stars.py",
        "source": "data-sources/12-stars-data.js (HYG v4.1, labeled+other) + data-sources/13-constellations-data.js (Stellarium skycultures)",
        "starCount": len(stars),
        "segmentCount": len(segments),
        "digest": digest,
        "bytes": len(stars_bytes) + len(const_bytes),
    }
    (OUT / "stars.meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
