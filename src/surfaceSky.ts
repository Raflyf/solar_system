/**
 * Langit atmosfer untuk mode permukaan (POV).
 *
 * Bola dalam berjari-jari 600.000 unit yang hanya tampil saat pengamat
 * berada di permukaan benda beratmosfer. Warna gradasi zenith → horizon,
 * pita senja di sisi Matahari, dan glow fajar/senja dihitung dari arah
 * Matahari nyata; pada malam hari alpha menjadi 0 sehingga Bima Sakti dan
 * bintang katalog terlihat kembali.
 */
import * as THREE from 'three';

interface SkyPalette {
  top: number;
  horizon: number;
  sun: number;
  glow: number;
}

const PALETTES: Record<string, SkyPalette> = {
  earth: { top: 0x2c67ad, horizon: 0xa9cbe8, sun: 0xffd9a6, glow: 0xffc98a },
  venus: { top: 0x9d7c45, horizon: 0xe8d3a2, sun: 0xfff0c8, glow: 0xffd89a },
  mars: { top: 0x8a5c3e, horizon: 0xdcb08a, sun: 0xffe2c4, glow: 0xffbf94 },
  jupiter: { top: 0x8a7a63, horizon: 0xd8c8ac, sun: 0xfff0d0, glow: 0xffdca8 },
  saturn: { top: 0x8c7f66, horizon: 0xdbcfb4, sun: 0xfff2d6, glow: 0xffe0b0 },
  uranus: { top: 0x5f9298, horizon: 0xbfe3e6, sun: 0xf2feff, glow: 0xc8f0f4 },
  neptune: { top: 0x3d5f96, horizon: 0x9fbce6, sun: 0xe8f2ff, glow: 0xb8d4ff },
  titan: { top: 0x6b531f, horizon: 0xcaa63c, sun: 0xffe9a0, glow: 0xffcf6a },
};

const VERT = [
  'varying vec3 vDir;',
  'void main() {',
  '  vDir = position;',
  '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
  '  gl_Position = projectionMatrix * mv;',
  '}',
].join('\n');

const FRAG = [
  '#include <common>',
  'uniform vec3 uSunDir;',
  'uniform vec3 uZenith;',
  'uniform vec3 uTop;',
  'uniform vec3 uHorizon;',
  'uniform vec3 uSunTint;',
  'uniform float uOpacity;',
  'uniform float uGlow;',
  'varying vec3 vDir;',
  'void main() {',
  '  vec3 d = normalize(vDir);',
  '  float h = clamp(dot(d, uZenith), -1.0, 1.0);',
  '  float t = pow(clamp(h, 0.0, 1.0), 0.55);',
  '  vec3 col = mix(uHorizon, uTop, t);',
  '  vec2 dh = normalize(vec2(d.x, d.z) + vec2(1e-5));',
  '  vec2 sh = normalize(vec2(uSunDir.x, uSunDir.z) + vec2(1e-5));',
  '  float sunSide = clamp(dot(dh, sh) * 0.5 + 0.5, 0.0, 1.0);',
  '  float band = exp(-max(h, 0.0) * 8.0);',
  '  col = mix(col, uSunTint, band * pow(sunSide, 3.0) * 0.5);',
  '  float sd = max(dot(d, uSunDir), 0.0);',
  '  col += uSunTint * pow(sd, 20.0) * 0.18 * uGlow;',
  '  col += uSunTint * pow(sd, 220.0) * 0.55 * uGlow;',
  '  gl_FragColor = vec4(col, uOpacity);',
  '  #include <colorspace_fragment>',
  '}',
].join('\n');

export class SurfaceSky {
  readonly mesh: THREE.Mesh;
  private material: THREE.ShaderMaterial;
  private enabled = false;

  constructor() {
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uZenith: { value: new THREE.Vector3(0, 1, 0) },
        uTop: { value: new THREE.Color(PALETTES['earth']!.top) },
        uHorizon: { value: new THREE.Color(PALETTES['earth']!.horizon) },
        uSunTint: { value: new THREE.Color(PALETTES['earth']!.sun) },
        uOpacity: { value: 0 },
        uGlow: { value: 1 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      toneMapped: false,
    });
    const geo = new THREE.SphereGeometry(700000, 40, 24);
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.renderOrder = -5;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  setBody(key: string, name: string): void {
    const p = PALETTES[key] ?? (name === 'Titan' ? PALETTES['titan'] : null);
    this.enabled = !!p;
    if (!p) { this.mesh.visible = false; return; }
    (this.material.uniforms['uTop']!.value as THREE.Color).set(p.top);
    (this.material.uniforms['uHorizon']!.value as THREE.Color).set(p.horizon);
    (this.material.uniforms['uSunTint']!.value as THREE.Color).set(p.sun);
    (this.material.uniforms['uGlow']!.value as number) = 1;
  }

  /** Apakah benda ini punya langit atmosfer (dipakai POV untuk kabut). */
  get hasAtmo(): boolean { return this.enabled; }

  /** `airDensity` 1 = pengamat di dalam atmosfer, 0 = di luar atmosfer. */
  update(sunDir: THREE.Vector3, zenith: THREE.Vector3, sunAltDeg: number, airDensity = 1): void {
    if (!this.enabled) { this.mesh.visible = false; return; }
    (this.material.uniforms['uSunDir']!.value as THREE.Vector3).copy(sunDir);
    (this.material.uniforms['uZenith']!.value as THREE.Vector3).copy(zenith);
    // siang penuh saat Matahari > 2°, memudar saat senja, hilang saat malam
    const t = Math.min(1, Math.max(0, (sunAltDeg + 7) / 9));
    const smooth = t * t * (3 - 2 * t);
    const density = Math.min(1, Math.max(0, airDensity));
    (this.material.uniforms['uOpacity']!.value as number) = smooth * density;
    this.mesh.visible = smooth * density > 0.002;
  }

  setVisible(on: boolean): void {
    this.mesh.visible = on && this.enabled;
    if (!on || !this.enabled) (this.material.uniforms['uOpacity']!.value as number) = 0;
  }

  /** Perkiraan warna horizon untuk kabut permukaan. */
  horizonColor(out: THREE.Color): THREE.Color {
    return out.copy(this.material.uniforms['uHorizon']!.value as THREE.Color);
  }
}
