// ==================== Waterfront bay ====================
// A sea bay east of the city with an animated, physically-inspired water
// shader: dual scrolling wave-normal layers, gentle vertex swell,
// Fresnel sky reflection, sun specular glitter, shoreline foam, distance
// fog integration, and day/night color response. A concrete quay with a
// safety rail separates the last street from the bay.

import * as THREE from "three";

// city grid constants (duplicated to avoid a circular city ↔ water import;
// values match city.ts — CITY_HALF = CELL * GRID / 2 = 741)
const CELL = 78;
const GRID = 19;
const CITY_HALF = (CELL * GRID) / 2;

export const WATER_X0 = CITY_HALF - 20;     // where the land ends (east)
const QUAY_W = 8;
const WATER_Y = 0.02;

/** value-noise height canvas → Sobel normal map (tileable) */
function waveNormalTexture(seed: number, freq: number): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d")!;
  const img = g.createImageData(S, S);
  // tileable value noise: hash on wrapped lattice
  const hash = (x: number, y: number) => {
    const s = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const noise2 = (x: number, y: number) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const a = hash(xi % freq + freq, yi % freq + freq);
    const b = hash((xi + 1) % freq + freq, yi % freq + freq);
    const cc = hash(xi % freq + freq, (yi + 1) % freq + freq);
    const d = hash((xi + 1) % freq + freq, (yi + 1) % freq + freq);
    const u = smooth(xf), v = smooth(yf);
    return a + (b - a) * u + (cc - a) * v + (a - b - cc + d) * u * v;
  };
  const h = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      // two octaves for richer relief
      h[y * S + x] = noise2((x / S) * freq, (y / S) * freq) * 0.65
        + noise2((x / S) * freq * 2.3, (y / S) * freq * 2.3) * 0.35;
    }
  }
  const strength = 2.2;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const xl = h[y * S + ((x - 1 + S) % S)];
      const xr = h[y * S + ((x + 1) % S)];
      const yu = h[((y - 1 + S) % S) * S + x];
      const yd = h[((y + 1) % S) * S + x];
      const dx = (xr - xl) * strength;
      const dy = (yd - yu) * strength;
      let nx = -dx, ny = -dy, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l; ny /= l; nz /= l;
      const i = (y * S + x) * 4;
      img.data[i] = (nx * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

export class Water {
  readonly mesh: THREE.Mesh;
  /** shader time (seconds) — tests read this */
  time = 0;
  private mat: THREE.ShaderMaterial;
  private normals: THREE.CanvasTexture[] = [];
  private group = new THREE.Group();
  /** true when the camera/bay is worth updating (perf: skip far frames) */

  constructor(scene: THREE.Scene) {
    const nA = waveNormalTexture(1, 9);
    const nB = waveNormalTexture(2, 14);
    nA.repeat.set(70, 70);
    nB.repeat.set(46, 46);
    this.normals.push(nA, nB);

    const W = CITY_HALF * 1.9 - QUAY_W;
    const H = CITY_HALF * 3.8;
    this.mat = new THREE.ShaderMaterial({
      fog: true,
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        {
          uTime: { value: 0 },
          uNormalA: { value: nA },
          uNormalB: { value: nB },
          uSunDir: { value: new THREE.Vector3(0, 0.5, -1).normalize() },
          uSunCol: { value: new THREE.Color(0xfff2d0) },
          uHorizon: { value: new THREE.Color(0xcfe8ff) },
          uZenith: { value: new THREE.Color(0x2a6fd8) },
          uNight: { value: 0 },
          uShoreX: { value: WATER_X0 + QUAY_W },
          uDeep: { value: new THREE.Color(0x0b3956) },
          uShallow: { value: new THREE.Color(0x2d6f8f) },
          uWaveScale: { value: 1 },
        },
      ]) as Record<string, THREE.IUniform>,
      vertexShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vWorld;
        varying float vSwell;
        #include <fog_pars_vertex>
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          // gentle open-sea swell (two crossing wave trains)
          float s1 = sin(wp.x * 0.045 + uTime * 1.1);
          float s2 = sin(wp.z * 0.032 + uTime * 0.8) * 0.7;
          float s3 = sin((wp.x + wp.z) * 0.02 + uTime * 0.6) * 0.5;
          float swell = (s1 + s2 + s3) * 0.11;
          wp.y += swell;
          vSwell = swell;
          vWorld = wp.xyz;
          vec4 mvPosition = viewMatrix * wp;
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uNormalA; uniform sampler2D uNormalB;
        uniform float uTime; uniform float uNight; uniform float uWaveScale;
        uniform vec3 uSunDir; uniform vec3 uSunCol;
        uniform vec3 uHorizon; uniform vec3 uZenith; uniform vec3 uDeep; uniform vec3 uShallow;
        uniform float uShoreX;
        varying vec3 vWorld;
        varying float vSwell;
        #include <fog_pars_fragment>
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        void main() {
          // ---- layered wave normals (two scales + directions) ----
          vec2 uvA = vWorld.xz * 0.055 + vec2(uTime * 0.021, uTime * 0.017);
          vec2 uvB = vWorld.xz * 0.085 + vec2(-uTime * 0.016, uTime * 0.024);
          vec3 nA = texture2D(uNormalA, uvA).xyz * 2.0 - 1.0;
          vec3 nB = texture2D(uNormalB, uvB).xyz * 2.0 - 1.0;
          vec3 n = normalize(nA * 0.65 + nB * 0.45 * uWaveScale);
          n.xz *= 1.0 + vSwell * 1.5;

          vec3 V = normalize(cameraPosition - vWorld);
          float ndv = max(dot(n, V), 0.0);

          // ---- Fresnel ----
          float fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);

          // ---- sky reflection (horizon at grazing, zenith when steep) ----
          vec3 R = reflect(-V, n);
          float skyY = clamp(R.y * 1.8, 0.0, 1.0);
          vec3 skyRefl = mix(uHorizon, uZenith, skyY);
          skyRefl = mix(skyRefl * 0.22, skyRefl, 1.0 - uNight * 0.75);

          // ---- body color: depth gradient by view angle ----
          vec3 body = mix(uShallow, uDeep, clamp(ndv * 1.6, 0.0, 1.0));
          body = mix(body * 0.16, body, 1.0 - uNight * 0.8);

          vec3 col = mix(body, skyRefl, clamp(fres * 1.25, 0.0, 0.92));

          // ---- sun glitter: sharp specular + broad sparkle ----
          float spec = max(dot(R, normalize(uSunDir)), 0.0);
          col += uSunCol * pow(spec, 240.0) * 2.6 * (1.0 - uNight);
          col += uSunCol * pow(spec, 48.0) * 0.35 * (1.0 - uNight);
          // moon glitter at night
          float mspec = max(dot(R, normalize(vec3(-uSunDir.x, 0.5, -uSunDir.z))), 0.0);
          col += vec3(0.7, 0.8, 1.0) * pow(mspec, 300.0) * 0.5 * uNight;

          // ---- shoreline foam ----
          float shoreD = vWorld.x - uShoreX;
          float foamBand = 1.0 - smoothstep(0.0, 16.0, shoreD);
          if (foamBand > 0.001) {
            float fbm = hash(floor(vWorld.xz * 1.4)) * 0.6 + 0.4;
            float wave = 0.5 + 0.5 * sin(shoreD * 0.7 - uTime * 2.2 + vWorld.z * 0.15);
            float foam = foamBand * fbm * (0.35 + wave * 0.65);
            col = mix(col, vec3(0.86, 0.92, 0.96) * (1.0 - uNight * 0.7), clamp(foam, 0.0, 0.85));
          }

          gl_FragColor = vec4(col, 1.0);
          #include <fog_fragment>
        }
      `,
    });

    const geo = new THREE.PlaneGeometry(W, H, 110, 110);
    geo.rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.position.set(WATER_X0 + QUAY_W + W / 2 - 8, WATER_Y, 0);
    this.mesh.frustumCulled = true;
    this.group.add(this.mesh);

    this.buildQuay();
    scene.add(this.group);
  }

  private buildQuay(): void {
    const L = CELL * GRID * 3;
    const concrete = new THREE.MeshStandardMaterial({
      color: 0x9aa0a8, roughness: 0.9, metalness: 0.05,
    });
    const wall = new THREE.Mesh(new THREE.BoxGeometry(QUAY_W, 3.4, L), concrete);
    wall.position.set(WATER_X0 + QUAY_W / 2 - 2.5, 0.35 - 1.7 + 0.35, 0);
    this.group.add(wall);

    // safety rail: thin dark posts + two horizontal bars (instanced boxes)
    const railMat = new THREE.MeshStandardMaterial({ color: 0x2e3540, roughness: 0.45, metalness: 0.75 });
    const postGeo = new THREE.BoxGeometry(0.12, 1.05, 0.12);
    const barGeo = new THREE.BoxGeometry(0.07, 0.06, L);
    const posts = new THREE.InstancedMesh(postGeo, railMat, Math.floor(L / 6));
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3(1, 1, 1);
    const railX = WATER_X0 + QUAY_W - 1.2;
    for (let i = 0; i < posts.count; i++) {
      const z = -L / 2 + 3 + i * 6;
      m.compose(new THREE.Vector3(railX, 0.35 + 0.52, z), q, s);
      posts.setMatrixAt(i, m);
    }
    posts.castShadow = false;
    this.group.add(posts);
    for (const y of [0.35 + 0.32, 0.35 + 0.95]) {
      const bar = new THREE.Mesh(barGeo, railMat);
      bar.position.set(railX, y, 0);
      this.group.add(bar);
    }

    // subtle hazard stripe on the quay lip
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 0.02, L),
      new THREE.MeshStandardMaterial({ color: 0xd8b23c, roughness: 0.7, metalness: 0.1 }),
    );
    stripe.position.set(WATER_X0 + QUAY_W - 0.9, 0.36, 0);
    this.group.add(stripe);
  }

  /** engine pushes live weather + camera every frame */
  update(dt: number, sky: {
    sunDir: THREE.Vector3; sunCol: THREE.Color;
    horizon: THREE.Color; zenith: THREE.Color; night: number;
    fogColor: THREE.Color; fogD: number;
  }, waveScale: number): void {
    this.time += dt;
    const u = this.mat.uniforms;
    u.uTime.value = this.time;
    (u.uSunDir.value as THREE.Vector3).copy(sky.sunDir).normalize();
    (u.uSunCol.value as THREE.Color).copy(sky.sunCol);
    (u.uHorizon.value as THREE.Color).copy(sky.horizon);
    (u.uZenith.value as THREE.Color).copy(sky.zenith);
    u.uNight.value = sky.night;
    u.uWaveScale.value = waveScale;
    // fog uniforms (FogExp2)
    (u.fogColor.value as THREE.Color).copy(sky.fogColor);
    u.fogDensity.value = sky.fogD;
  }

  dispose(): void {
    this.mat.dispose();
    this.mesh.geometry.dispose();
    for (const t of this.normals) t.dispose();
  }
}
