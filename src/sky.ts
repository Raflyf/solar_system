/**
 * Langit v2: bola Bima Sakti terkalibrasi galaktik, 21 ribu bintang HYG
 * nyata dengan warna spektral, garis rasi, dan sprite objek langit dalam.
 *
 * Kalibrasi Bima Sakti (terverifikasi empiris dari piksel tekstur):
 * Tekstur yang dipakai adalah milkyway_eso_reproj.jpg: panorama
 * EKUATOR dengan U = 0,5−(RA−266,405)/360 dan baris-atas = (90−Dec)/180
 * (diuji pada GC/Cygnus/Carina: kecerahan 197/85/52 vs <12 pada tanda
 * sebaliknya). Bola langit buatan sendiri memakai konvensi
 *   lon = atan2(x, z), lat = asin(y), u = lon/2π+0,5, v = 0,5−lat/π
 * sehingga arah lokal untuk (RA, Dec) adalah lat_lokal = −Dec,
 * lon_lokal = 266,405−RA. Matriks orientasi (kolom = citra sumbu lokal):
 *   R·(0,0,1) = A(266,405°,0°), R·(−1,0,0) = B(356,405°,0°),
 *   R·(0,−1,0) = C(kutub langit utara)  →  R = [−B, −C, A], det +1,
 * terverifikasi numerik (R·d_lokal(GC) = vektor GC langsung).
 * Basis galaktik (astro.galacticBasis) tetap dipakai untuk informasi
 * l/b pada panel info langit.
 */
import * as THREE from 'three';
import { galacticBasis, radecToThreeDir, DEG, type GalacticBasis } from './astro';
import type { TextureStore } from './textures';
import type { Ctx } from './state';

export const SKY_R = 840000;
const STAR_R = 830000;
const LINE_R = 824000;
const DSO_R = 828000;

export interface StarRecord {
  dir: THREE.Vector3;
  mag: number;
  r: number; g: number; b: number;
  name: string;
  con: string;
  spect: string;
  /** jarak parsec dari katalog sumber (untuk panel info) */
  distPc: number;
  /** penunjukan Bayer/Flamsteed dari katalog sumber */
  bayer: string;
  raDeg: number;
  decDeg: number;
}

export interface ConstellationGroup {
  con: string;
  full: string;
  centroid: THREE.Vector3;
  stars: number[];
}

export interface SkyBuild {
  group: THREE.Group;
  milkyway: THREE.Mesh;
  starPoints: THREE.Points;
  starMaterial: THREE.ShaderMaterial;
  lines: THREE.LineSegments;
  stars: StarRecord[];
  groups: ConstellationGroup[];
  basis: GalacticBasis;
}

interface StarsJsonRow extends Array<string | number> {
  0: number; 1: number; 2: number; 3: number;
  4: number; 5: number; 6: number; 7: string; 8: string; 9: string;
  10: number; 11: string;
}

function buildSkySphereGeometry(radius: number, lonSegs = 96, latSegs = 64): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let j = 0; j <= latSegs; j++) {
    const lat = -Math.PI / 2 + (j / latSegs) * Math.PI;
    for (let i = 0; i <= lonSegs; i++) {
      const lon = (i / lonSegs) * Math.PI * 2;
      const x = Math.cos(lat) * Math.sin(lon);
      const y = Math.sin(lat);
      const z = Math.cos(lat) * Math.cos(lon);
      positions.push(x * radius, y * radius, z * radius);
      uvs.push(i / lonSegs, 0.5 - lat / Math.PI);
    }
  }
  const ring = lonSegs + 1;
  for (let j = 0; j < latSegs; j++) {
    for (let i = 0; i < lonSegs; i++) {
      const a = j * ring + i;
      const b = a + 1;
      const c = a + ring;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const DSO_DEFS = [
  { name: 'Galaksi Andromeda (M31)', ra: 10.68, dec: 41.27, sizeDeg: 3.2, tex: 'neb_gal_lrg.png', opacity: 0.9 },
  { name: 'Nebula Orion (M42)', ra: 83.78, dec: -5.39, sizeDeg: 1.5, tex: 'neb_dif_lrg.png', opacity: 0.85 },
  { name: 'Gugus Omega Centauri (NGC 5139)', ra: 201.90, dec: -47.60, sizeDeg: 1.3, tex: 'neb_gcl_lrg.png', opacity: 0.9 },
  { name: 'Pleiades (M45)', ra: 56.58, dec: 24.12, sizeDeg: 2.0, tex: 'neb_ocl_lrg.png', opacity: 0.8 },
  { name: 'Nebula Cincin (M57)', ra: 283.40, dec: 33.03, sizeDeg: 0.9, tex: 'neb_pnb.png', opacity: 0.9 },
];

export async function buildSky(ctx: Ctx, textures: TextureStore): Promise<SkyBuild> {
  const group = new THREE.Group();
  const basis = galacticBasis();

  /* --- bola Bima Sakti --- */
  const mwFile = 'milkyway_eso.jpg';
  const mwTex = await textures.loadSprite(mwFile);
  mwTex.wrapS = THREE.RepeatWrapping;
  const mwMat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: mwTex }, uBoost: { value: 1.3 }, uOpacity: { value: 1 } },
    vertexShader: [
      '#include <common>',
      '#include <logdepthbuf_pars_vertex>',
      'varying vec2 vUv;',
      'varying vec3 vLocalDir;',
      'void main() {',
      '  vUv = uv;',
      '  vLocalDir = normalize(position);',
      '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
      '  #include <logdepthbuf_vertex>',
      '}',
    ].join('\n'),
    fragmentShader: [
      '#include <common>',
      '#include <logdepthbuf_pars_fragment>',
      'uniform sampler2D uMap;',
      'uniform float uBoost;',
      'uniform float uOpacity;',
      'varying vec2 vUv;',
      'varying vec3 vLocalDir;',
      'void main() {',
      '  #include <logdepthbuf_fragment>',
      '  vec3 col = texture2D(uMap, vUv).rgb;',
      // pita ekuirektangular berjepit di kutub: redupkan agar tidak tampak
      // seperti sapuan radial aneh di dekat kutub langit
      '  float lat = abs(asin(clamp(vLocalDir.y, -1.0, 1.0)));',
      '  float poleFade = 1.0 - 0.88 * smoothstep(1.05, 1.45, lat);',
      '  gl_FragColor = vec4(col * uBoost * poleFade, uOpacity);',
      '  #include <colorspace_fragment>',
      '}',
    ].join('\n'),
    side: THREE.DoubleSide,
    depthWrite: false,
    transparent: true,
  });
  const milkyway = new THREE.Mesh(buildSkySphereGeometry(SKY_R), mwMat);
  const eqA = radecToThreeDir(266.405, 0, new THREE.Vector3());
  const eqB = radecToThreeDir(356.405, 0, new THREE.Vector3());
  const eqC = new THREE.Vector3().crossVectors(eqA, eqB).normalize();
  const rot = new THREE.Matrix4().makeBasis(
    eqB.clone().multiplyScalar(-1),
    eqC.clone().multiplyScalar(-1),
    eqA,
  );
  milkyway.quaternion.setFromRotationMatrix(rot);
  milkyway.renderOrder = -10;
  milkyway.frustumCulled = false;
  group.add(milkyway);

  /* --- katalog bintang --- */
  const [starsRes, constRes] = await Promise.all([
    fetch('data/stars.json'),
    fetch('data/constellations.json'),
  ]);
  if (!starsRes.ok || !constRes.ok) throw new Error(`data bintang gagal dimuat (${starsRes.status}/${constRes.status})`);
  const rows = (await starsRes.json()) as StarsJsonRow[];
  const constData = (await constRes.json()) as { segments: [number, number][]; groups: { con: string; full?: string; stars: number[] }[] };

  const stars: StarRecord[] = new Array(rows.length);
  const positions = new Float32Array(rows.length * 3);
  const colors = new Float32Array(rows.length * 3);
  const sizes = new Float32Array(rows.length);
  const phases = new Float32Array(rows.length);
  const tmp = new THREE.Vector3();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    tmp.set(row[0], row[1], row[2]);
    const len = tmp.length() || 1;
    tmp.multiplyScalar(1 / len);
    stars[i] = {
      dir: tmp.clone(),
      mag: row[3],
      r: row[4] / 255, g: row[5] / 255, b: row[6] / 255,
      name: row[7], con: row[8], spect: row[9],
      distPc: row[10] ?? 0, bayer: row[11] ?? '',
      raDeg: 0, decDeg: 0,
    };
    positions[i * 3] = tmp.x * STAR_R;
    positions[i * 3 + 1] = tmp.y * STAR_R;
    positions[i * 3 + 2] = tmp.z * STAR_R;
    // bintang redup tetap terlihat (>=1x warna spektral), terang diperkuat
    const boost = Math.min(3, Math.max(1, Math.pow(10, -0.24 * row[3])));
    colors[i * 3] = (row[4] / 255) * boost;
    colors[i * 3 + 1] = (row[5] / 255) * boost;
    colors[i * 3 + 2] = (row[6] / 255) * boost;
    sizes[i] = 6200 * Math.pow(10, -0.135 * row[3]);
    phases[i] = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
  }

  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  starGeo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  starGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  starGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  const starMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: 768 },
      uOpacity: { value: 1 },
    },
    vertexShader: [
      '#include <common>',
      '#include <logdepthbuf_pars_vertex>',
      'attribute vec3 aColor;',
      'attribute float aSize;',
      'attribute float aPhase;',
      'uniform float uScale;',
      'uniform float uTime;',
      'uniform float uOpacity;',
      'varying vec3 vColor;',
      'varying float vTw;',
      'void main() {',
      '  vColor = aColor;',
      '  vTw = 0.92 + 0.08 * sin(uTime * (1.2 + aPhase * 2.0) + aPhase * 39.0);',
      '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
      '  gl_PointSize = clamp(aSize * uScale / max(1.0, -mv.z), 1.0, 26.0);',
      '  gl_Position = projectionMatrix * mv;',
      '  #include <logdepthbuf_vertex>',
      '}',
    ].join('\n'),
    fragmentShader: [
      '#include <common>',
      '#include <logdepthbuf_pars_fragment>',
      'uniform float uOpacity;',
      'varying vec3 vColor;',
      'varying float vTw;',
      'void main() {',
      '  #include <logdepthbuf_fragment>',
      '  float d = length(gl_PointCoord - 0.5);',
      '  float halo = smoothstep(0.5, 0.04, d);',
      '  float core = smoothstep(0.16, 0.0, d) * 1.7;',
      '  vec3 col = vColor * (halo * 0.55 + core) * vTw * uOpacity;',
      '  gl_FragColor = vec4(col, 1.0);',
      '}',
    ].join('\n'),
  });
  const starPoints = new THREE.Points(starGeo, starMaterial);
  starPoints.frustumCulled = false;
  starPoints.renderOrder = -9;
  group.add(starPoints);

  /* --- garis rasi --- */
  const segPos = new Float32Array(constData.segments.length * 6);
  constData.segments.forEach((seg, i) => {
    const a = stars[seg[0]];
    const b = stars[seg[1]];
    if (!a || !b) return;
    segPos.set([a.dir.x * LINE_R, a.dir.y * LINE_R, a.dir.z * LINE_R, b.dir.x * LINE_R, b.dir.y * LINE_R, b.dir.z * LINE_R], i * 6);
  });
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.BufferAttribute(segPos, 3));
  const lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({
    color: 0x6fb7ff, transparent: true, opacity: 0.34, depthWrite: false,
  }));
  lines.frustumCulled = false;
  lines.renderOrder = -8;
  lines.name = 'constellationLines';
  group.add(lines);

  const groups: ConstellationGroup[] = constData.groups.map((g) => {
    const c = new THREE.Vector3();
    for (const idx of g.stars) if (stars[idx]) c.add(stars[idx].dir);
    if (c.lengthSq() > 0) c.normalize();
    return { con: g.con, full: g.full ?? '', centroid: c, stars: g.stars };
  });

  /* --- objek langit dalam sebagai sprite pada posisi RA/Dec nyata --- */
  for (const dso of DSO_DEFS) {
    const tex = await textures.loadSprite(dso.tex);
    const dir = radecToThreeDir(dso.ra, dso.dec, new THREE.Vector3());
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: dso.opacity, depthWrite: false, blending: THREE.AdditiveBlending });
    const spr = new THREE.Sprite(mat);
    const size = DSO_R * dso.sizeDeg * DEG;
    spr.scale.set(size, size, 1);
    spr.position.copy(dir).multiplyScalar(DSO_R);
    spr.renderOrder = -7;
    spr.name = dso.name;
    group.add(spr);
  }

  ctx.skyGroup.add(group);
  return { group, milkyway, starPoints, starMaterial, lines, stars, groups, basis };
}

export { DEG };
