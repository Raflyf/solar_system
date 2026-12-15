import { defineConfig, type Plugin } from 'vite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Tekstur NASA dipakai dari folder ../assets (milik proyek lama, tidak
 * diduplikasi di repo): saat dev disajikan lewat middleware, saat build
 * hanya berkas terpilih yang disalin ke dist/assets.
 * Peta: nama berkas di URL "assets/<nama>" -> path sumber relatif terhadap
 * folder induk proyek (solarsistem/).
 *
 * Dua tingkat: `assets/<nama>` memakai berkas hi-res (assets/hi) dan
 * `assets/lo_<nama>` memakai versi ringan (assets/lo). Peta normal hanya
 * tersedia di resolusi 2k dan dipakai bersama oleh kedua tingkat.
 */
const ASSET_MAP: Record<string, string> = {};
const SURFACE_FILES = [
  'mercury.jpg', 'venus.jpg', 'mars.jpg', 'jupiter.jpg', 'saturn.jpg', 'uranus.jpg', 'neptune.jpg',
  'moon.jpg', 'io.jpg', 'europa.jpg', 'ganymede.jpg', 'callisto.jpg', 'titan.jpg', 'rhea.jpg',
  'iapetus.jpg', 'phobos.jpg', 'deimos.jpg', 'titania.jpg', 'triton.jpg',
  'earth_day.jpg', 'earth_night.jpg', 'earth_clouds.jpg', 'sun.jpg',
];
for (const f of SURFACE_FILES) {
  ASSET_MAP[f] = `assets/hi/${f}`;
  ASSET_MAP[`lo_${f}`] = `assets/lo/${f}`;
}
const NORMAL_FILES = [
  'mercury', 'mars', 'moon', 'io', 'europa', 'ganymede', 'callisto',
  'rhea', 'iapetus', 'phobos', 'deimos', 'titania', 'triton', 'earth_day',
];
for (const f of NORMAL_FILES) {
  ASSET_MAP[`${f}_normal.jpg`] = `assets/hi/${f}_normal.jpg`;
  ASSET_MAP[`lo_${f}_normal.jpg`] = `assets/hi/${f}_normal.jpg`;
}
ASSET_MAP['saturn_ring.png'] = 'assets/hi/saturn_ring.png';
// milkyway_eso_reproj.jpg adalah panorama ekuator (RA/Dec): terkalibrasi
// empiris di sky.ts: U = 0,5−(RA−266,405)/360, baris-atas = (90−Dec)/180.
ASSET_MAP['milkyway_eso.jpg'] = 'assets/hi/milkyway_eso_reproj.jpg';
ASSET_MAP['lo_milkyway_eso.jpg'] = 'assets/lo/milkyway_eso_reproj.jpg';
for (const f of ['neb_gal_lrg.png', 'neb_dif_lrg.png', 'neb_gcl_lrg.png', 'neb_ocl_lrg.png', 'neb_pnb.png']) {
  ASSET_MAP[f] = `assets/hi/${f}`;
}

const here = path.dirname(fileURLToPath(import.meta.url));
// Aplikasi kini di root repo: folder assets/ berada di sini juga.
const repoRoot = here;
const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg', '.png': 'image/png', '.json': 'application/json',
};

function assetPlugin(): Plugin {
  return {
    name: 'solarium-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.startsWith('/assets/')) return next();
        const name = decodeURIComponent(req.url.slice('/assets/'.length).split('?')[0]);
        const srcRel = ASSET_MAP[name];
        if (!srcRel) return next();
        const file = path.join(repoRoot, srcRel);
        if (!fs.existsSync(file)) { res.statusCode = 404; res.end('asset tidak ada: ' + name); return; }
        res.setHeader('Content-Type', MIME[path.extname(name)] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-cache');
        fs.createReadStream(file).pipe(res);
      });
    },
    async writeBundle() {
      const outDir = path.resolve(here, 'dist/assets');
      fs.mkdirSync(outDir, { recursive: true });
      const missing: string[] = [];
      for (const [name, srcRel] of Object.entries(ASSET_MAP)) {
        const src = path.join(repoRoot, srcRel);
        if (!fs.existsSync(src)) { missing.push(srcRel); continue; }
        fs.copyFileSync(src, path.join(outDir, name));
      }
      if (missing.length) console.warn('[assets] berkas sumber tidak ditemukan (dilewati):', missing.join(', '));
    },
  };
}

export default defineConfig({
  plugins: [assetPlugin()],
  server: {
    fs: { allow: [repoRoot] },
    host: '127.0.0.1',
  },
  build: {
    target: 'esnext',
    minify: 'terser',
    terserOptions: {
      compress: { passes: 2 },
      format: { comments: false },
    },
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
});
