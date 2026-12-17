/**
 * Pembangunan benda langit: Matahari, planet, bulan, cincin, atmosfer,
 * awan Bumi, sabuk asteroid, garis orbit, dan penanda (beacon).
 *
 * Semua posisi memakai kerangka absolut yang sama dengan inti Rust/WASM
 * (fallback TS di astro.ts), lalu digeser menjadi koordinat render oleh
 * worldGroup.position = −cameraState.pos di loop utama (floating origin).
 *
 * Shader planet menulis ulang fitur realisme proyek lama secara bersih:
 * terminator lembut, lampu kota malam Bumi, kilau specular samudra,
 * lapisan awan tersendiri, rim atmosfer Fresnel, bayangan planet pada
 * cincin Saturnus, dan penggelapan limb Matahari (limb darkening).
 */
import * as THREE from 'three';
import {
  PLANETS, MOONS, SUN_INFO, BELT, RAD_KM, AU_UNITS, DEG, PLANET_POLES,
  planetsIntoFallback, moonsIntoFallback, radecToThreeDir, type PlanetDef,
} from './astro';
import { makeGlowTexture, makeRingStripesTexture, proceduralTexture, type TextureStore } from './textures';
import { clampf, type Ctx, type RuntimeBody } from './state';

/** Peta normal NASA yang tersedia (2k, ekuirektangular). */
const NORMAL_BASES = new Set([
  'mercury', 'mars', 'moon', 'io', 'europa', 'ganymede', 'callisto',
  'rhea', 'iapetus', 'phobos', 'deimos', 'titania', 'triton', 'earth_day',
]);

async function loadNormalFor(textures: TextureStore, texFile: string | null): Promise<THREE.Texture | null> {
  if (!texFile) return null;
  const base = texFile.replace(/\.jpg$/i, '');
  if (!NORMAL_BASES.has(base)) return null;
  return textures.loadNormal(`${base}_normal.jpg`);
}

export const PLANET_VERT = [
  '#include <common>',
  '#include <logdepthbuf_pars_vertex>',
  'varying vec2 vUv;',
  'varying vec3 vNormalW;',
  'varying vec3 vPosW;',
  'void main() {',
  '  vUv = uv;',
  '  vNormalW = normalize(mat3(modelMatrix) * normal);',
  '  vec4 wp = modelMatrix * vec4(position, 1.0);',
  '  vPosW = wp.xyz;',
  '  gl_Position = projectionMatrix * viewMatrix * wp;',
  '  #include <logdepthbuf_vertex>',
  '}',
].join('\n');

export const PLANET_FRAG = [
  '#include <common>',
  '#include <logdepthbuf_pars_fragment>',
  'uniform sampler2D uDay;',
  'uniform sampler2D uNight;',
  'uniform sampler2D uNormal;',
  'uniform vec3 uSunPos;',
  'uniform vec3 uAtmoColor;',
  'uniform float uAtmoStrength;',
  'uniform float uSpec;',
  'uniform float uNightStrength;',
  'uniform float uCloudOnly;',
  'uniform float uHasNormal;',
  'uniform float uBump;',
  'uniform vec3 uHazeColor;',
  'uniform float uHazeStrength;',
  'varying vec2 vUv;',
  'varying vec3 vNormalW;',
  'varying vec3 vPosW;',
  'void main() {',
  '  #include <logdepthbuf_fragment>',
  '  vec3 Ng = normalize(vNormalW);',
  '  vec3 N = Ng;',
  '  if (uHasNormal > 0.5) {',
  '    vec3 ref = abs(Ng.y) > 0.985 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);',
  '    vec3 T = normalize(cross(ref, Ng));',
  '    vec3 B = cross(Ng, T);',
  '    vec3 nm = texture2D(uNormal, vUv).xyz * 2.0 - 1.0;',
  '    nm.xy *= uBump;',
  '    N = normalize(T * nm.x + B * nm.y + Ng * max(nm.z, 0.3));',
  '  }',
  '  vec3 L = normalize(uSunPos - vPosW);',
  '  vec3 V = normalize(cameraPosition - vPosW);',
  '  float ndl = dot(N, L);',
  '  float ndlG = dot(Ng, L);',
  '  float dayF = smoothstep(-0.12, 0.32, ndlG);',
  '  vec3 dayTex = texture2D(uDay, vUv).rgb;',
  '  vec3 col;',
  '  float alpha = 1.0;',
  '  if (uCloudOnly > 0.5) {',
  '    float ca = texture2D(uDay, vUv).r;',
  '    vec3 ccol = vec3(1.0) * (0.05 + 0.95 * dayF);',
  '    ccol *= mix(vec3(1.0, 0.52, 0.28), vec3(1.0), smoothstep(-0.06, 0.30, ndlG));',
  '    col = ccol;',
  '    alpha = ca * 0.92;',
  '  } else {',
  '    float diffuse = clamp(ndl, 0.0, 1.0);',
  '    vec3 lit = dayTex * (0.028 + 1.02 * pow(diffuse, 0.85));',
  '    vec3 night = texture2D(uNight, vUv).rgb * uNightStrength * (1.0 - smoothstep(-0.18, 0.22, ndlG));',
  '    night *= vec3(1.15, 0.92, 0.62) * 1.8;',
  '    vec3 H = normalize(L + V);',
  '    float oceanMask = clamp((dayTex.b - dayTex.r) * 4.0, 0.0, 1.0);',
  '    float spec = pow(max(dot(Ng, H), 0.0), 90.0) * uSpec * oceanMask * dayF;',
  '    float fres = pow(1.0 - max(dot(Ng, V), 0.0), 3.0);',
  '    vec3 rim = uAtmoColor * fres * uAtmoStrength * (0.12 + 0.88 * dayF) * 0.55;',
  '    float term = exp(-pow(ndlG * 3.4, 2.0));',
  '    vec3 sunset = vec3(1.0, 0.42, 0.16) * term * 0.09 * (0.35 + dayTex);',
  '    col = lit + night + vec3(spec) + rim + sunset;',
  '  }',
  '  float camDistH = length(vPosW - cameraPosition);',
  '  float hazeF = 1.0 - exp(-uHazeStrength * uHazeStrength * camDistH * camDistH);',
  '  col = mix(col, uHazeColor, clamp(hazeF, 0.0, 1.0));',
  '  gl_FragColor = vec4(col, alpha);',
  '  #include <colorspace_fragment>',
  '}',
].join('\n');

const ATMO_VERT = [
  '#include <common>',
  '#include <logdepthbuf_pars_vertex>',
  'varying vec3 vNv;',
  'varying vec3 vNw;',
  'void main() {',
  '  vNv = normalize(normalMatrix * normal);',
  '  vNw = normalize(mat3(modelMatrix) * normal);',
  '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
  '  #include <logdepthbuf_vertex>',
  '}',
].join('\n');

const ATMO_FRAG = [
  '#include <common>',
  '#include <logdepthbuf_pars_fragment>',
  'uniform vec3 uColor;',
  'uniform float uStrength;',
  'uniform vec3 uSunDir;',
  'varying vec3 vNv;',
  'varying vec3 vNw;',
  'void main() {',
  '  #include <logdepthbuf_fragment>',
  '  float rim = pow(clamp(0.74 - dot(normalize(vNv), vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 3.0);',
  '  float daySide = 0.22 + 0.78 * clamp(dot(normalize(vNw), uSunDir) * 0.5 + 0.5, 0.0, 1.0);',
  '  gl_FragColor = vec4(uColor, rim * uStrength * daySide);',
  '  #include <colorspace_fragment>',
  '}',
].join('\n');

const RING_FRAG = [
  '#include <common>',
  '#include <logdepthbuf_pars_fragment>',
  'uniform sampler2D uMap;',
  'uniform vec3 uSunPos;',
  'uniform vec3 uCenter;',
  'uniform float uRadius;',
  'uniform float uOpacity;',
  'varying vec2 vUv;',
  'varying vec3 vNormalW;',
  'varying vec3 vPosW;',
  'void main() {',
  '  #include <logdepthbuf_fragment>',
  '  vec4 tex = texture2D(uMap, vUv);',
  '  vec3 L = normalize(uSunPos - vPosW);',
  '  float diff = 0.32 + 0.68 * abs(dot(normalize(vNormalW), L));',
  // bayangan silinder planet pada cincin (anti-sisi Matahari)
  '  vec3 rel = vPosW - uCenter;',
  '  float t = dot(rel, L);',
  '  vec3 perp = rel - L * t;',
  '  float perpD = length(perp);',
  '  float cyl = smoothstep(uRadius * 0.95, uRadius * 1.05, perpD);',
  '  float behind = smoothstep(0.0, uRadius * 0.06, -t);',
  '  float shadowF = mix(1.0, mix(0.10, 1.0, cyl), behind);',
  '  gl_FragColor = vec4(tex.rgb * diff * shadowF, tex.a * uOpacity);',
  '  #include <colorspace_fragment>',
  '}',
].join('\n');

const SUN_FRAG = [
  '#include <common>',
  '#include <logdepthbuf_pars_fragment>',
  'uniform sampler2D uMap;',
  'uniform float uTime;',
  'varying vec2 vUv;',
  'varying vec3 vNormalW;',
  'varying vec3 vPosW;',
  'void main() {',
  '  #include <logdepthbuf_fragment>',
  '  vec3 N = normalize(vNormalW);',
  '  vec3 V = normalize(cameraPosition - vPosW);',
  '  vec3 tex = texture2D(uMap, vUv).rgb;',
  // granulasi berputar pelan
  '  float gran = sin(vUv.x * 900.0 + uTime * 0.6) * sin(vUv.y * 520.0 - uTime * 0.4);',
  '  float limb = 0.52 + 0.48 * pow(max(dot(N, V), 0.0), 0.62);',
  '  vec3 col = tex * (1.45 * limb + gran * 0.035) * vec3(1.06, 0.99, 0.9);',
  '  gl_FragColor = vec4(col, 1.0);',
  '  #include <colorspace_fragment>',
  '}',
].join('\n');

function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function poleQuaternion(def: PlanetDef): THREE.Quaternion {
  // Arah kutub utara nyata (IAU WGCCRE): bukan azimuth acak: kemiringan
  // DAN arah musimnya benar terhadap bidang ekliptika.
  const pole = PLANET_POLES[def.key];
  const axis = pole
    ? radecToThreeDir(pole[0], pole[1], new THREE.Vector3())
    : new THREE.Vector3(
      Math.sin(def.tiltDeg * DEG) * Math.cos(def.poleAzimuthDeg * DEG),
      Math.cos(def.tiltDeg * DEG),
      Math.sin(def.tiltDeg * DEG) * Math.sin(def.poleAzimuthDeg * DEG),
    ).normalize();
  return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
}

export interface PlanetsBuild {
  updateSunFx(dt: number): void;
  setQuality(tier: 'hi' | 'lo'): Promise<void>;
}

export async function buildPlanets(
  ctx: Ctx,
  textures: TextureStore,
  onProgress?: (done: number, total: number, label: string) => void,
): Promise<PlanetsBuild> {
  const sunPosUniform = { value: ctx.sunRenderPos };
  const ringMats: { mat: THREE.ShaderMaterial; body: RuntimeBody }[] = [];
  const atmoMats: { mat: THREE.ShaderMaterial; body: RuntimeBody }[] = [];
  let sunTime = 0;

  const totalSteps = 2 + PLANETS.length + MOONS.length;
  let step = 0;
  const tick = (label: string) => { step++; onProgress?.(step, totalSteps, label); };

  /* ---- Matahari ---- */
  tick('Menyalakan Matahari…');
  const sunTex = await textures.loadSurface('sun.jpg', 0xffb84d);
  const sunGroup = new THREE.Group();
  const sunTilt = new THREE.Group();
  const sunSpin = new THREE.Group();
  const sunPole = PLANET_POLES['sun'];
  if (sunPole) {
    sunTilt.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      radecToThreeDir(sunPole[0], sunPole[1], new THREE.Vector3()),
    );
  }
  sunGroup.add(sunTilt); sunTilt.add(sunSpin);
  const sunRadiusU = 696000 / RAD_KM;
  const sunMat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: sunTex }, uTime: { value: 0 } },
    vertexShader: PLANET_VERT,
    fragmentShader: SUN_FRAG,
  });
  const sunMesh = new THREE.Mesh(new THREE.SphereGeometry(sunRadiusU, 96, 64), sunMat);
  sunSpin.add(sunMesh);
  ctx.worldGroup.add(sunGroup);
  const sunBody: RuntimeBody = {
    id: 'sun', key: 'sun', name: 'Matahari', kind: 'sun', def: null, moonDef: null, host: null,
    group: sunGroup, tiltGroup: sunTilt, spin: sunSpin, mesh: sunMesh,
    radiusKm: sunRadiusU, realRadiusKm: 696000, colorHex: 0xffc84d, info: SUN_INFO,
    absPos: new THREE.Vector3(), prevPos: new THREE.Vector3(), periodDays: 0,
    texFile: 'sun.jpg', material: sunMat, atmoMesh: null, ringMesh: null, cloudSpin: null,
    orbitLine: null, beacon: null, labelEl: null, spinPhase: 0, isEarth: false, moonIndex: -1,
  };
  ctx.bodies.push(sunBody);
  sunMesh.userData['bodyId'] = 'sun';
  ctx.pickables.push(sunMesh);

  const glowTex = makeGlowTexture('rgba(255,246,220,1)', 'rgba(255,150,40,0.38)');
  const corona = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTex, color: 0xffd9a0, transparent: true, opacity: 0.95,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }));
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTex, color: 0xffb060, transparent: true, opacity: 0.4,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  }));
  corona.renderOrder = 3; halo.renderOrder = 2;
  sunGroup.add(corona); sunGroup.add(halo);

  const beaconTex = makeGlowTexture('rgba(255,255,255,0.95)', 'rgba(255,255,255,0.30)');
  function makeBeacon(colorHex: number): THREE.Sprite {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: beaconTex, color: colorHex, transparent: true, opacity: 0.85,
      depthWrite: false, toneMapped: false,
    }));
    sp.renderOrder = 4;
    return sp;
  }
  sunBody.beacon = makeBeacon(0xffc84d);
  sunGroup.add(sunBody.beacon);

  /* ---- planet + bulan ---- */
  const earthCloudTex = PLANETS[2].key === 'earth' ? await textures.loadSurface('earth_clouds.jpg', 0xffffff) : sunTex;
  const earthNightTex = await textures.loadSurface('earth_night.jpg', 0x0a0f18);

  for (const def of PLANETS) {
    tick(`Menata ${def.name}…`);
    await buildPlanetBody(ctx, textures, def, sunPosUniform, ringMats, atmoMats, beaconTex, earthCloudTex, earthNightTex);
  }
  for (let mi = 0; mi < MOONS.length; mi++) {
    const m = MOONS[mi];
    tick(`Menata ${m.name}…`);
    await buildMoonBody(ctx, textures, m, mi, sunPosUniform, beaconTex);
  }
  tick('Menebar sabuk asteroid…');
  buildBelt(ctx);
  buildOrbitLines(ctx);

  const _v = new THREE.Vector3();
  const _sunDir = new THREE.Vector3();

  return {
    updateSunFx(dt: number) {
      sunTime += dt;
      sunMat.uniforms['uTime']!.value = sunTime;
      const cs = ctx.cameraState;
      // posisi render Matahari = -pos kamera (absolut 0 - pos)
      ctx.sunRenderPos.copy(cs.pos).multiplyScalar(-1);
      // glow menjaga ukuran sudut minimum agar Matahari selalu terlihat
      const dist = Math.max(1, cs.pos.length());
      const H = Math.max(1, window.innerHeight);
      const unitsPerPx = (2 * dist * Math.tan((ctx.camera.fov * DEG) / 2)) / H;
      const realPx = (sunRadiusU * 2) / unitsPerPx;
      const coronaPx = clampf(realPx * 5.2, 30, 520);
      const haloPx = clampf(realPx * 10.5, 55, 980);
      corona.scale.set(coronaPx * unitsPerPx, coronaPx * unitsPerPx, 1);
      halo.scale.set(haloPx * unitsPerPx, haloPx * unitsPerPx, 1);
      corona.material.opacity = clampf(realPx * 5.2 > 60 ? 0.92 : 0.75, 0.5, 0.95);
      // bayangan cincin & atmosfer mengikuti posisi render terkini
      for (const r of ringMats) {
        (r.mat.uniforms['uCenter']!.value as THREE.Vector3).copy(r.body.absPos).sub(cs.pos);
        (r.mat.uniforms['uSunPos']!.value as THREE.Vector3).copy(ctx.sunRenderPos);
      }
      for (const a of atmoMats) {
        _sunDir.copy(ctx.sunRenderPos).sub(_v.copy(a.body.absPos).sub(cs.pos)).normalize();
        (a.mat.uniforms['uSunDir']!.value as THREE.Vector3).copy(_sunDir);
      }
      // beacon: ukuran piksel tetap, sembunyi saat sangat dekat
      const tanHalf = Math.tan((ctx.camera.fov * DEG) / 2);
      for (const b of ctx.bodies) {
        if (!b.beacon) continue;
        const d = b.absPos.distanceTo(cs.pos);
        const size = (2 * d * tanHalf * 13) / H;
        b.beacon.scale.set(size, size, 1);
        b.beacon.visible = d > b.radiusKm * 3.2;
      }
    },
    async setQuality(tier) {
      textures.tier = tier;
      for (const b of ctx.bodies) {
        if (!b.material || !b.texFile) continue;
        const isEarth = b.isEarth;
        const tex = await textures.loadSurface(b.texFile, b.colorHex);
        b.material.uniforms['uDay'] && (b.material.uniforms['uDay']!.value = tex);
        const normal = await loadNormalFor(textures, b.texFile);
        if (b.material.uniforms['uNormal']) b.material.uniforms['uNormal']!.value = normal ?? tex;
        if (b.material.uniforms['uHasNormal']) b.material.uniforms['uHasNormal']!.value = normal ? 1 : 0;
        if (isEarth) {
          const night = await textures.loadSurface('earth_night.jpg', 0x0a0f18);
          b.material.uniforms['uNight'] && (b.material.uniforms['uNight']!.value = night);
          if (b.cloudSpin) {
            const cloudMesh = b.cloudSpin.children[0] as THREE.Mesh;
            const cm = cloudMesh.material as THREE.ShaderMaterial;
            cm.uniforms['uDay']!.value = await textures.loadSurface('earth_clouds.jpg', 0xffffff);
          }
        }
        if (b.material.uniforms['uHasNormal']) {
          b.material.uniforms['uBump']!.value = b.def?.atmo ? (isEarth ? 0.9 : 0.5) : 1.2;
        }
      }
    },
  };
}

async function buildPlanetBody(
  ctx: Ctx,
  textures: TextureStore,
  def: PlanetDef,
  sunPosUniform: { value: THREE.Vector3 },
  ringMats: { mat: THREE.ShaderMaterial; body: RuntimeBody }[],
  atmoMats: { mat: THREE.ShaderMaterial; body: RuntimeBody }[],
  beaconTex: THREE.Texture,
  earthCloudTex: THREE.Texture,
  earthNightTex: THREE.Texture,
): Promise<void> {
  const group = new THREE.Group();
  const tiltGroup = new THREE.Group();
  const spin = new THREE.Group();
  tiltGroup.quaternion.copy(poleQuaternion(def));
  group.add(tiltGroup);
  tiltGroup.add(spin);
  ctx.worldGroup.add(group);

  const radiusU = def.radiusKm / RAD_KM;
  const isEarth = def.key === 'earth';
  const dayTex = await textures.loadSurface(def.tex, def.color);
  const normalTex = await loadNormalFor(textures, def.tex);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uDay: { value: dayTex },
      uNight: { value: isEarth ? earthNightTex : dayTex },
      uNormal: { value: normalTex ?? dayTex },
      uSunPos: sunPosUniform,
      uAtmoColor: { value: new THREE.Color(def.atmo?.color ?? 0x000000) },
      uAtmoStrength: { value: def.atmo?.strength ?? 0 },
      uSpec: { value: def.spec },
      uNightStrength: { value: isEarth ? 1 : 0 },
      uCloudOnly: { value: 0 },
      uHasNormal: { value: normalTex ? 1 : 0 },
      uBump: { value: def.atmo ? (isEarth ? 0.9 : 0.5) : 1.2 },
      uHazeColor: { value: new THREE.Color(0x000000) },
      uHazeStrength: { value: 0 },
    },
    vertexShader: PLANET_VERT,
    fragmentShader: PLANET_FRAG,
  });
  const segW = radiusU > 40 ? 128 : 96;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radiusU, segW, Math.max(36, Math.round(segW * 2 / 3))), mat);
  if (def.flattening > 0) mesh.scale.set(1, 1 - def.flattening, 1);
  mesh.userData['bodyId'] = def.key;
  spin.add(mesh);
  ctx.pickables.push(mesh);

  const body: RuntimeBody = {
    id: def.key, key: def.key, name: def.name, kind: 'planet', def, moonDef: null, host: null,
    group, tiltGroup, spin, mesh,
    radiusKm: radiusU, realRadiusKm: def.radiusKm, colorHex: def.color, info: def.info,
    absPos: new THREE.Vector3(), prevPos: new THREE.Vector3(), periodDays: def.periodDays,
    texFile: def.tex, material: mat, atmoMesh: null, ringMesh: null, cloudSpin: null,
    orbitLine: null, beacon: null, labelEl: null,
    spinPhase: hash01(def.key) * Math.PI * 2, isEarth, moonIndex: -1,
  };
  ctx.bodies.push(body);

  // awan Bumi: lapisan tersendiri yang berputar sedikit lebih cepat
  if (isEarth) {
    const cloudSpin = new THREE.Group();
    tiltGroup.add(cloudSpin);
    const cloudMat = new THREE.ShaderMaterial({
      uniforms: {
        uDay: { value: earthCloudTex },
        uNight: { value: earthCloudTex },
        uNormal: { value: earthNightTex },
        uSunPos: sunPosUniform,
        uAtmoColor: { value: new THREE.Color(0x000000) },
        uAtmoStrength: { value: 0 },
        uSpec: { value: 0 },
        uNightStrength: { value: 0 },
        uCloudOnly: { value: 1 },
        uHasNormal: { value: 0 },
        uBump: { value: 0 },
        uHazeColor: { value: new THREE.Color(0x000000) },
        uHazeStrength: { value: 0 },
      },
      vertexShader: PLANET_VERT,
      fragmentShader: PLANET_FRAG,
      transparent: true,
      depthWrite: false,
    });
    const cloudMesh = new THREE.Mesh(new THREE.SphereGeometry(radiusU * 1.018, 64, 44), cloudMat);
    cloudMesh.renderOrder = 2;
    cloudSpin.add(cloudMesh);
    body.cloudSpin = cloudSpin;
  }

  // selubung atmosfer (cahaya rim dari sisi jauh / BackSide)
  if (def.atmo) {
    const atmoMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(def.atmo.color) },
        uStrength: { value: def.atmo.strength },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      },
      vertexShader: ATMO_VERT,
      fragmentShader: ATMO_FRAG,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const atmoMesh = new THREE.Mesh(new THREE.SphereGeometry(radiusU * def.atmo.radiusFactor, 48, 32), atmoMat);
    atmoMesh.renderOrder = 3;
    tiltGroup.add(atmoMesh);
    body.atmoMesh = atmoMesh;
    atmoMats.push({ mat: atmoMat, body });
  }

  // cincin
  if (def.ring) {
    const innerU = def.ring.innerKm / RAD_KM;
    const outerU = def.ring.outerKm / RAD_KM;
    const geo = new THREE.RingGeometry(innerU, outerU, 220, 1);
    // UV radial: u = fraksi radius (tekstur strip horizontal)
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
    const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i);
      const t = (v.length() - innerU) / (outerU - innerU);
      uvAttr.setXY(i, clampf(t, 0, 1), 0.5);
    }
    uvAttr.needsUpdate = true;
    const ringTex = def.ring.tex
      ? await textures.loadSprite(def.ring.tex)
      : makeRingStripesTexture();
    const ringMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: ringTex },
        uSunPos: sunPosUniform,
        uCenter: { value: new THREE.Vector3() },
        uRadius: { value: radiusU },
        uOpacity: { value: def.ring.faint ? 0.55 : 1 },
      },
      vertexShader: PLANET_VERT,
      fragmentShader: RING_FRAG,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
    });
    const ringMesh = new THREE.Mesh(geo, ringMat);
    ringMesh.rotation.x = -Math.PI / 2;
    ringMesh.renderOrder = 1;
    tiltGroup.add(ringMesh);
    body.ringMesh = ringMesh;
    ringMats.push({ mat: ringMat, body });
  }

  // beacon penanda
  const beacon = new THREE.Sprite(new THREE.SpriteMaterial({
    map: beaconTex, color: def.color, transparent: true, opacity: 0.85,
    depthWrite: false, toneMapped: false,
  }));
  beacon.renderOrder = 4;
  group.add(beacon);
  body.beacon = beacon;
}

async function buildMoonBody(
  ctx: Ctx,
  textures: TextureStore,
  m: (typeof MOONS)[number],
  moonIndex: number,
  sunPosUniform: { value: THREE.Vector3 },
  beaconTex: THREE.Texture,
): Promise<void> {
  const group = new THREE.Group();
  const tiltGroup = new THREE.Group();
  const spin = new THREE.Group();
  group.add(tiltGroup);
  tiltGroup.add(spin);
  ctx.worldGroup.add(group);
  const host = ctx.findBody(m.hostKey);
  if (host) tiltGroup.quaternion.copy(host.tiltGroup.quaternion);

  const radiusU = m.radiusKm / RAD_KM;
  const dayTex = m.tex ? await textures.loadSurface(m.tex, m.color) : proceduralTexture(m.color, moonIndex + 3);
  const normalTex = await loadNormalFor(textures, m.tex);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uDay: { value: dayTex },
      uNight: { value: dayTex },
      uNormal: { value: normalTex ?? dayTex },
      uSunPos: sunPosUniform,
      uAtmoColor: { value: new THREE.Color(0x000000) },
      uAtmoStrength: { value: 0 },
      uSpec: { value: 0.01 },
      uNightStrength: { value: 0 },
      uCloudOnly: { value: 0 },
      uHasNormal: { value: normalTex ? 1 : 0 },
      uBump: { value: 1.35 },
      uHazeColor: { value: new THREE.Color(0x000000) },
      uHazeStrength: { value: 0 },
    },
    vertexShader: PLANET_VERT,
    fragmentShader: PLANET_FRAG,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(Math.max(radiusU, 0.0018), 72, 48), mat);
  mesh.userData['bodyId'] = `${m.hostKey}:${m.name}`;
  spin.add(mesh);
  ctx.pickables.push(mesh);

  const body: RuntimeBody = {
    id: `${m.hostKey}:${m.name}`, key: `${m.hostKey}:${m.name}`, name: m.name, kind: 'moon',
    def: null, moonDef: m, host,
    group, tiltGroup, spin, mesh,
    radiusKm: radiusU, realRadiusKm: m.radiusKm, colorHex: m.color,
    info: [
      ['Diameter', `${Math.round(m.radiusKm * 2).toLocaleString('id-ID')} km`],
      ['Jarak dari planet induk', `${Math.round(m.aKm).toLocaleString('id-ID')} km`],
      ['Periode orbit', `${m.periodDays.toLocaleString('id-ID')} hari`],
      ['Planet induk', host ? host.name : m.hostKey],
    ],
    absPos: new THREE.Vector3(), prevPos: new THREE.Vector3(), periodDays: m.periodDays,
    texFile: m.tex, material: mat, atmoMesh: null, ringMesh: null, cloudSpin: null,
    orbitLine: null, beacon: null, labelEl: null,
    spinPhase: hash01(m.name) * Math.PI * 2, isEarth: false, moonIndex,
  };
  ctx.bodies.push(body);

  const beacon = new THREE.Sprite(new THREE.SpriteMaterial({
    map: beaconTex, color: m.color, transparent: true, opacity: 0.75,
    depthWrite: false, toneMapped: false,
  }));
  beacon.renderOrder = 4;
  group.add(beacon);
  body.beacon = beacon;
}

/** Sabuk asteroid: instansiasi octahedron dari data inti Rust (fallback TS). */
function buildBelt(ctx: Ctx): void {
  let data: Float32Array | null = null;
  if (ctx.core) {
    try { data = ctx.core.belt(BELT.count, BELT.seed); } catch (e) { console.warn('[solarium] belt WASM gagal:', e); }
  }
  if (!data) {
    data = beltFallback(BELT.count, BELT.seed);
  }
  const geo = new THREE.OctahedronGeometry(1, 0);
  const mat = new THREE.MeshStandardMaterial({ color: 0x9a8f82, roughness: 0.95, metalness: 0.05, flatShading: true });
  const inst = new THREE.InstancedMesh(geo, mat, BELT.count);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const eu = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  for (let i = 0; i < BELT.count; i++) {
    const b = i * 5;
    pos.set(data[b], data[b + 1], data[b + 2]);
    const s = data[b + 3];
    scl.set(s, s * (0.6 + ((i * 37) % 10) / 14), s);
    eu.set(b * 0.13 % 3, data[b + 4], b * 0.07 % 3);
    q.setFromEuler(eu);
    m4.compose(pos, q, scl);
    inst.setMatrixAt(i, m4);
  }
  inst.instanceMatrix.needsUpdate = true;
  inst.frustumCulled = false;
  inst.name = 'asteroidBelt';
  ctx.worldGroup.add(inst);
  // lapisan debu: titik-titik dengan ukuran sudut tetap agar sabuk terlihat
  // sebagai pita dari jauh (batuan nyatanya hanya 28–210 km)
  const dustPos = new Float32Array(BELT.count * 3);
  for (let i = 0; i < BELT.count; i++) {
    dustPos[i * 3] = data[i * 5];
    dustPos[i * 3 + 1] = data[i * 5 + 1];
    dustPos[i * 3 + 2] = data[i * 5 + 2];
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
    color: 0xa99f8d, size: 130, sizeAttenuation: true,
    transparent: true, opacity: 0.7, depthWrite: false,
  }));
  dust.frustumCulled = false;
  dust.name = 'asteroidBeltDust';
  ctx.worldGroup.add(dust);
}

function beltFallback(count: number, seed: number): Float32Array {
  const out = new Float32Array(count * 5);
  let s = seed >>> 0;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 0.5;
  for (let i = 0; i < count; i++) {
    const au = BELT.minAU + rnd() * (BELT.maxAU - BELT.minAU);
    const th = rnd() * Math.PI * 2;
    const r = au * AU_UNITS;
    const incl = gauss() * 14 * DEG;
    const b = i * 5;
    out[b] = r * Math.cos(incl) * Math.cos(th);
    out[b + 1] = r * Math.sin(incl);
    out[b + 2] = r * Math.cos(incl) * Math.sin(th);
    out[b + 3] = 0.004 + rnd() * 0.016;
    out[b + 4] = rnd() * Math.PI * 2;
  }
  return out;
}

/** Garis orbit: disampel dari posisi ephemeris pada satu periode penuh. */
function buildOrbitLines(ctx: Ctx): void {
  const N = 256;
  const tmp = new Float64Array(24);
  const v = new THREE.Vector3();
  PLANETS.forEach((def, pi) => {
    const positions = new Float32Array(N * 3);
    for (let k = 0; k < N; k++) {
      const days = ctx.app.days + (k / N) * def.periodDays;
      planetsIntoFallback(days, tmp);
      v.set(tmp[pi * 3], tmp[pi * 3 + 2], -tmp[pi * 3 + 1]).multiplyScalar(AU_UNITS);
      positions[k * 3] = v.x; positions[k * 3 + 1] = v.y; positions[k * 3 + 2] = v.z;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const line = new THREE.LineLoop(geo, new THREE.LineBasicMaterial({
      color: def.color, transparent: true, opacity: 0.32, depthWrite: false,
    }));
    line.frustumCulled = false;
    ctx.worldGroup.add(line);
    const body = ctx.findBody(def.key);
    if (body) body.orbitLine = line;
  });
}

/* ============================== posisi per frame ============================== */

const _p64 = new Float64Array(24);
const _m32 = new Float32Array(48);
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();

/** Hitung posisi absolut semua benda untuk `days` (hari sejak J2000). */
export function computePositions(ctx: Ctx): void {
  const days = ctx.app.days;
  if (ctx.core) {
    ctx.core.planets(days, _p64);
    ctx.core.moons(days, _m32);
  } else {
    planetsIntoFallback(days, _p64);
    moonsIntoFallback(days, _m32);
  }
  const sun = ctx.findBody('sun');
  if (sun) { sun.absPos.set(0, 0, 0); sun.group.position.set(0, 0, 0); sun.spin.rotation.y = (2 * Math.PI * days * 24) / 609.12; }

  PLANETS.forEach((def, pi) => {
    const b = ctx.findBody(def.key);
    if (!b) return;
    b.absPos.set(_p64[pi * 3], _p64[pi * 3 + 2], -_p64[pi * 3 + 1]).multiplyScalar(AU_UNITS);
    b.group.position.copy(b.absPos);
    if (def.key === 'earth') {
      // GMST (IAU): sudut meridian Greenwich terhadap vernal equinox.
      // Membuat geografi siang/malam Bumi benar untuk tanggal & jam
      // sebenarnya (mis. Indonesia siang pada pukul 16:00 WIB).
      const gmstDeg = (((280.46061837 + 360.98564736629 * days) % 360) + 360) % 360;
      radecToThreeDir(gmstDeg, 0, _v3);
      const holder = b as unknown as { _invQ?: THREE.Quaternion };
      if (!holder._invQ) holder._invQ = b.tiltGroup.quaternion.clone().invert();
      const local = _v4.copy(_v3).applyQuaternion(holder._invQ);
      b.spin.rotation.y = Math.atan2(-local.z, local.x);
      if (b.cloudSpin) b.cloudSpin.rotation.y = b.spin.rotation.y + days * 0.12;
    } else {
      b.spin.rotation.y = b.spinPhase + (2 * Math.PI * days * 24) / def.rotationHours;
    }
  });

  MOONS.forEach((m, mi) => {
    const b = ctx.bodies.find((x) => x.moonIndex === mi);
    if (!b || !b.host) return;
    const local = _v3.set(_m32[mi * 3], _m32[mi * 3 + 1], _m32[mi * 3 + 2]);
    b.absPos.copy(b.host.absPos).add(local);
    b.group.position.copy(b.absPos);
    if (m.tidallyLocked) {
      b.spin.rotation.y = -Math.atan2(local.z, local.x) + Math.PI;
    } else {
      b.spin.rotation.y = b.spinPhase + (2 * Math.PI * days) / m.periodDays;
    }
  });

  // sabuk berputar mengikuti gerak rata-rata (periode Kepler 2,7 SA ≈ 4,44 thn)
  const beltAngle = (2 * Math.PI * days) / (4.44 * 365.25) + 0.4;
  const belt = ctx.worldGroup.getObjectByName('asteroidBelt');
  if (belt) belt.rotation.y = beltAngle;
  const dust = ctx.worldGroup.getObjectByName('asteroidBeltDust');
  if (dust) dust.rotation.y = beltAngle;
}
