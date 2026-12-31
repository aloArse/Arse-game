// ==================== Ultra graphics core ====================
// Post-processing pipeline (bloom + speed lines + motion blur + cinematic
// grade + FXAA), PMREM environment reflections, sun lens flare, and the
// adaptive quality controller (frame-time driven, hysteresis + cooldowns).
//
// Tiers: ultra / high / medium / low — "auto" resolves via a boot probe
// and continuous frame-time monitoring with dynamic render resolution.

import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { AfterimagePass } from "three/addons/postprocessing/AfterimagePass.js";
import { FXAAShader } from "three/addons/shaders/FXAAShader.js";
import { Lensflare, LensflareElement } from "three/addons/objects/Lensflare.js";

export type GfxTier = "low" | "medium" | "high" | "ultra";
export type LensflareHandle = Lensflare;

export interface GfxProfile {
  tier: GfxTier;
  pixelRatio: number;          // devicePixelRatio cap
  bloom: boolean; bloomStrength: number;
  fxaa: boolean;
  speedLines: boolean;
  motionBlur: boolean;
  grade: boolean;
  shadows: boolean; shadowMapSize: number; shadowSoft: boolean; slabShadows: boolean;
  env: boolean; envIntensity: number; envRefresh: number;
  anisotropy: number;
  cirrus: boolean;
  particle: number; clouds: number; traffic: number;
  trailNodes: number;
}

const RAW: Record<GfxTier, Omit<GfxProfile, "tier">> = {
  ultra: {
    pixelRatio: 2.5, bloom: true, bloomStrength: 0.85, fxaa: true, speedLines: true, motionBlur: true, grade: true,
    shadows: true, shadowMapSize: 2048, shadowSoft: true, slabShadows: true,
    env: true, envIntensity: 1.0, envRefresh: 10, anisotropy: 16, cirrus: true,
    particle: 1.3, clouds: 1.2, traffic: 1.25, trailNodes: 36,
  },
  high: {
    pixelRatio: 2, bloom: true, bloomStrength: 0.78, fxaa: true, speedLines: true, motionBlur: false, grade: true,
    shadows: true, shadowMapSize: 1536, shadowSoft: true, slabShadows: true,
    env: true, envIntensity: 0.9, envRefresh: 12, anisotropy: 8, cirrus: true,
    particle: 1, clouds: 1, traffic: 1, trailNodes: 30,
  },
  medium: {
    pixelRatio: 1.35, bloom: true, bloomStrength: 0.7, fxaa: true, speedLines: false, motionBlur: false, grade: true,
    shadows: true, shadowMapSize: 1024, shadowSoft: false, slabShadows: false,
    env: true, envIntensity: 0.7, envRefresh: 16, anisotropy: 4, cirrus: false,
    particle: 0.75, clouds: 0.7, traffic: 0.6, trailNodes: 26,
  },
  low: {
    pixelRatio: 1, bloom: false, bloomStrength: 0, fxaa: false, speedLines: false, motionBlur: false, grade: false,
    shadows: false, shadowMapSize: 512, shadowSoft: false, slabShadows: false,
    env: false, envIntensity: 0.4, envRefresh: 24, anisotropy: 1, cirrus: false,
    particle: 0.45, clouds: 0.4, traffic: 0.35, trailNodes: 20,
  },
};

export const GFX_PROFILES: Record<GfxTier, GfxProfile> = {
  ultra: { tier: "ultra", ...RAW.ultra },
  high: { tier: "high", ...RAW.high },
  medium: { tier: "medium", ...RAW.medium },
  low: { tier: "low", ...RAW.low },
};

/* ---------------- custom shaders ---------------- */

/** radial speed lines around the screen edges, driven by flight velocity */
const SpeedLinesShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uStrength: { value: 0 },     // 0..1 (speed)
    uDash: { value: 0 },         // extra dash punch
    uTime: { value: 0 },
    uAspect: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uStrength; uniform float uDash; uniform float uTime; uniform float uAspect;
    varying vec2 vUv;
    float hash(float p) { return fract(sin(p * 127.1) * 43758.5453); }
    void main() {
      vec4 base = texture2D(tDiffuse, vUv);
      float s = clamp(uStrength + uDash, 0.0, 1.3);
      if (s < 0.02) { gl_FragColor = base; return; }
      vec2 p = vUv - 0.5;
      p.x *= uAspect;
      float r = length(p);
      // streaks live only in the outer ring (peripheral vision)
      float ring = smoothstep(0.32, 0.62, r);
      float a = atan(p.y, p.x);
      // layered angular noise → thin radial streaks
      float streak = 0.0;
      for (int i = 0; i < 2; i++) {
        float fi = float(i);
        float n = hash(floor(a * (26.0 + fi * 18.0)) + fi * 31.7);
        float len = 0.35 + hash(floor(a * (26.0 + fi * 18.0)) + 91.3) * 0.65;
        float seg = smoothstep(len, len - 0.3, r / max(0.001, 0.7 - fi * 0.2));
        streak += step(0.72, n) * seg;
      }
      // flicker + length pulse
      streak *= 0.55 + 0.45 * sin(uTime * (7.0 + 6.0 * hash(a * 57.0)) + a * 3.0);
      vec3 col = vec3(0.62, 0.78, 1.0);
      base.rgb += col * streak * ring * s * 0.5;
      // subtle speed darkening at the very edges (focus tunnel)
      base.rgb *= 1.0 - ring * s * 0.06;
      gl_FragColor = base;
    }
  `,
};

/** cinematic grade: contrast, split-tone, saturation, vignette, exposure */
const CineGradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uExposure: { value: 1 },
    uSat: { value: 1.06 },
    uContrast: { value: 1.04 },
    uVignette: { value: 0.22 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uExposure; uniform float uSat; uniform float uContrast; uniform float uVignette;
    varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb * uExposure;
      // filmic S-curve around mid grey
      c = clamp((c - 0.5) * uContrast + 0.5, 0.0, 4.0);
      // saturation
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, uSat);
      // gentle split tone: warm highlights, cool shadows
      c += vec3(0.012, 0.006, -0.006) * smoothstep(0.35, 0.9, l);
      c += vec3(-0.004, 0.001, 0.010) * (1.0 - smoothstep(0.05, 0.5, l));
      // vignette
      vec2 d = vUv - 0.5;
      float v = 1.0 - uVignette * dot(d, d) * 1.9;
      gl_FragColor = vec4(c * v, 1.0);
    }
  `,
};

/* ---------------- procedural textures ---------------- */

/** radial glow sprite for lens flare elements */
function flareTexture(hex: string, size = 128): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gr.addColorStop(0, hex);
  gr.addColorStop(0.25, hex.replace(")", ", 0.35)").replace("rgb", "rgba"));
  gr.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** hexagonal aperture ghost for lens flare */
function ghostTexture(color: string, size = 96): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const r = size * 0.4;
  g.translate(size / 2, size / 2);
  g.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    g[i === 0 ? "moveTo" : "lineTo"](Math.cos(a) * r, Math.sin(a) * r);
  }
  g.closePath();
  const gr = g.createRadialGradient(0, 0, 0, 0, 0, r);
  gr.addColorStop(0, color);
  gr.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gr;
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ==================== post pipeline ==================== */

export interface UltraPipeline {
  composer: EffectComposer;
  bloom: UnrealBloomPass;
  speedLines: ShaderPass;
  afterimage: AfterimagePass;
  grade: ShaderPass;
  fxaa: ShaderPass;
  output: OutputPass;
  setSize(w: number, h: number, pr: number): void;
  dispose(): void;
}

export function buildPipeline(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, tier: GfxTier): UltraPipeline {
  const p = GFX_PROFILES[tier];
  const composer = new EffectComposer(renderer);
  // HDR-friendly half-float target keeps bloom/grade banding-free
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const target = new THREE.WebGLRenderTarget(size.x, size.y, {
    type: THREE.HalfFloatType, samples: 0,
  });
  composer.renderTarget1.dispose();
  composer.renderTarget2.dispose();
  (composer as unknown as { renderTarget1: THREE.WebGLRenderTarget }).renderTarget1 = target.clone();
  (composer as unknown as { renderTarget2: THREE.WebGLRenderTarget }).renderTarget2 = target.clone();
  target.dispose();

  composer.addPass(new RenderPass(scene, camera));

  const bloom = new UnrealBloomPass(
    new THREE.Vector2(size.x, size.y), p.bloomStrength, 0.55, 0.82,
  );
  composer.addPass(bloom);

  // tone mapping + sRGB conversion happens here
  const output = new OutputPass();
  composer.addPass(output);

  // screen-space effects run on the final LDR image (predictable colors)
  const speedLines = new ShaderPass(SpeedLinesShader);
  composer.addPass(speedLines);

  const afterimage = new AfterimagePass(0.0);
  composer.addPass(afterimage);

  const grade = new ShaderPass(CineGradeShader);
  composer.addPass(grade);

  const fxaa = new ShaderPass(FXAAShader);
  composer.addPass(fxaa);

  const pipeline: UltraPipeline = {
    composer, bloom, speedLines, afterimage, grade, fxaa, output,
    setSize(w, h, pr) {
      composer.setPixelRatio(pr);
      composer.setSize(w, h);
      ((fxaa.uniforms as Record<string, THREE.IUniform>)["resolution"].value as THREE.Vector2).set(1 / (w * pr), 1 / (h * pr));
      (speedLines.uniforms as Record<string, THREE.IUniform>)["uAspect"].value = w / h;
      bloom.setSize(w * pr, h * pr);
    },
    dispose() { composer.dispose(); },
  };
  return pipeline;
}

/* ==================== sun lens flare ==================== */

export function buildSunFlare(light: THREE.DirectionalLight): Lensflare {
  const flare = new Lensflare();
  const core = flareTexture("rgb(255,236,200)", 256);
  const halo = flareTexture("rgb(255,190,120)", 256);
  const g1 = ghostTexture("rgba(140,190,255,0.5)");
  const g2 = ghostTexture("rgba(255,200,140,0.4)");
  const g3 = ghostTexture("rgba(255,140,120,0.3)", 64);
  flare.addElement(new LensflareElement(core, 340, 0, new THREE.Color(0xfff2d8)));
  flare.addElement(new LensflareElement(halo, 120, 0.32, new THREE.Color(0xffd9a8)));
  flare.addElement(new LensflareElement(g1, 90, 0.6));
  flare.addElement(new LensflareElement(g2, 140, 0.85));
  flare.addElement(new LensflareElement(g3, 70, 1.05));
  light.add(flare);
  return flare;
}

/* ==================== environment reflections ==================== */

/**
 * PMREM environment built from a procedural gradient sky that mirrors the
 * live weather palette — gives every MeshStandardMaterial believable
 * reflections (glass towers, wet asphalt, gold accents, water haze).
 */
export class EnvReflections {
  private pmrem: THREE.PMREMGenerator;
  private rt: THREE.WebGLRenderTarget | null = null;
  private envScene = new THREE.Scene();
  private mat: THREE.ShaderMaterial;
  private timer = 0;
  /** number of env rebuilds (tests read this) */
  rebuilds = 0;

  constructor(renderer: THREE.WebGLRenderer) {
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        top: { value: new THREE.Color(0x1e63c8) },
        mid: { value: new THREE.Color(0x63a4e8) },
        bot: { value: new THREE.Color(0xcfe8ff) },
        sunDir: { value: new THREE.Vector3(0, 0.4, -1).normalize() },
        sunCol: { value: new THREE.Color(0xfff6dd) },
        sunI: { value: 1 },
        ground: { value: new THREE.Color(0x3a3f46) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 top; uniform vec3 mid; uniform vec3 bot; uniform vec3 ground;
        uniform vec3 sunDir; uniform vec3 sunCol; uniform float sunI;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          vec3 c = mix(bot, mid, smoothstep(-0.04, 0.35, d.y));
          c = mix(c, top, smoothstep(0.3, 0.9, d.y));
          // ground hemisphere (city tones below the horizon)
          c = mix(ground, c, smoothstep(-0.12, 0.02, d.y));
          float s = max(0.0, dot(d, normalize(sunDir)));
          c += sunCol * pow(s, 220.0) * 18.0 * sunI;   // hot spot for speculars
          c += sunCol * pow(s, 8.0) * 0.28 * sunI;     // forward scattering
          gl_FragColor = vec4(c, 1.0);
        }
      `,
    });
    this.envScene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 24, 16), this.mat));
  }

  /** push the live weather palette; refreshes the PMREM on its cadence */
  update(dt: number, sky: {
    top: THREE.Color; mid: THREE.Color; bot: THREE.Color;
    sunDir: THREE.Vector3; sunCol: THREE.Color; sunI: number;
  }, refreshInterval: number, scene: THREE.Scene, intensity: number): void {
    const u = this.mat.uniforms;
    (u.top.value as THREE.Color).copy(sky.top);
    (u.mid.value as THREE.Color).copy(sky.mid);
    (u.bot.value as THREE.Color).copy(sky.bot);
    (u.sunDir.value as THREE.Vector3).copy(sky.sunDir).normalize();
    (u.sunCol.value as THREE.Color).copy(sky.sunCol);
    u.sunI.value = sky.sunI;
    this.timer += dt;
    if (this.timer < refreshInterval) return;
    this.timer = 0;
    this.rebuild(scene, intensity);
  }

  rebuild(scene: THREE.Scene, intensity: number): void {
    try {
      const old = this.rt;
      this.rt = this.pmrem.fromScene(this.envScene, 0.02);
      scene.environment = this.rt.texture;
      scene.environmentIntensity = intensity;
      old?.dispose();
      this.rebuilds++;
    } catch { /* PMREM unsupported → keep null env */ }
  }

  dispose(): void {
    this.rt?.dispose();
    this.pmrem.dispose();
    this.mat.dispose();
  }
}

/* ==================== adaptive quality controller ==================== */

const RENDER_SCALES = [1, 0.86, 0.72, 0.6];
/** ms budgets per frame (target 60, floor 30) */
const BUDGET_MS = 16.7;

export class AdaptiveGfx {
  tier: GfxTier = "high";
  scaleStep = 0;                 // index into RENDER_SCALES
  renderScale = 1;
  /** probe state: null = not probing */
  probing: { t: number; sum: number; n: number } | null = null;
  /** resolved automatically at boot (probe) */
  autoResolved = false;
  manual = false;
  onApply: (p: GfxProfile) => void = () => {};
  /** test/inspection hooks */
  readonly stats = { ema: 16.7, downT: 0, upT: 0, cooldown: 0, changes: 0 };

  private slowT = 0;
  private fastT = 0;
  private lastChange = 0;

  constructor(bootTier: GfxTier, manual: boolean) {
    this.tier = bootTier;
    this.manual = manual;
  }

  get profile(): GfxProfile { return GFX_PROFILES[this.tier]; }

  /** begin the boot calibration probe (runs in the menu scene) */
  beginProbe(): void {
    this.probing = { t: 0, sum: 0, n: 0 };
  }

  /** pick the tier from probe data (avg = mean frame time in ms) */
  private resolveProbe(avg: number, mobile: boolean, weak: boolean): GfxTier {
    if (weak || avg > 34) return "low";       // sustained below ~30 fps → survival mode
    if (mobile && avg > 22) return "medium";  // phones below ~45 fps
    if (avg > 26) return "low";               // desktops below ~38 fps
    if (avg > 16.9) return "medium";          // below ~59 fps
    if (avg > 9.5) return "high";             // 60 … ~105 fps
    return "ultra";                           // high-refresh / real headroom
  }

  frame(dtMs: number, elapsed: number, mobile: boolean, weak: boolean): void {
    this.stats.ema = this.stats.ema * 0.9 + Math.min(dtMs, 100) * 0.1;
    if (this.probing) {
      const p = this.probing;
      p.t += dtMs / 1000;
      p.sum += Math.min(dtMs, 100);
      p.n++;
      if (p.t >= 2.2 && p.n > 30) {
        const avg = p.sum / p.n;
        this.probing = null;
        if (!this.manual) {
          this.tier = this.resolveProbe(avg, mobile, weak);
          this.autoResolved = true;
          this.apply();
        }
      }
      return;
    }
    if (this.manual) return;

    const ema = this.stats.ema;
    this.lastChange += dtMs / 1000;
    this.stats.cooldown = Math.max(0, 3.5 - this.lastChange);

    // --- degrade path: sustained overload ---
    if (ema > BUDGET_MS * 1.45) {
      this.slowT += dtMs / 1000;
      this.fastT = 0;
      if (this.slowT > 2.6 && this.lastChange > 3.5) {
        this.slowT = 0;
        this.lastChange = 0;
        if (this.scaleStep < RENDER_SCALES.length - 1) {
          this.scaleStep++;
          this.apply();
        } else if (this.tier !== "low") {
          const order: GfxTier[] = ["ultra", "high", "medium", "low"];
          this.tier = order[Math.min(order.length - 1, order.indexOf(this.tier) + 1)];
          this.scaleStep = 0;
          this.apply();
        }
      }
    } else if (ema < BUDGET_MS * 0.68) {
      // --- recover path: sustained headroom ---
      this.fastT += dtMs / 1000;
      this.slowT = 0;
      const need = this.scaleStep > 0 ? 5 : 9;
      if (this.fastT > need && this.lastChange > 6) {
        this.fastT = 0;
        this.lastChange = 0;
        if (this.scaleStep > 0) {
          this.scaleStep--;
          this.apply();
        } else {
          const order: GfxTier[] = ["ultra", "high", "medium", "low"];
          const up = order[Math.max(0, order.indexOf(this.tier) - 1)];
          if (up !== this.tier && ema < BUDGET_MS * 0.5) {
            this.tier = up;
            this.apply();
          }
        }
      }
    } else {
      // comfortable band — no changes
      this.slowT = Math.max(0, this.slowT - dtMs / 2000);
      this.fastT = Math.max(0, this.fastT - dtMs / 2000);
    }
    void elapsed;
  }

  /** apply now (tier change / manual force); notifies the engine */
  apply(): void {
    this.renderScale = RENDER_SCALES[this.scaleStep];
    this.stats.changes++;
    this.onApply(this.profile);
  }

  /** user selection (settings panel) */
  force(tier: GfxTier): void {
    this.manual = tier !== "ultra" ? true : true; // explicit choice always manual
    this.tier = tier;
    this.scaleStep = 0;
    this.stats.ema = 14;
    this.apply();
  }

  /** tests can inject synthetic frame times directly (default: desktop, healthy GPU) */
  debugInjectFrame(ms: number, seconds: number, mobile = false, weak = false): void {
    const step = 16;
    for (let t = 0; t < seconds * 1000; t += step) {
      this.frame(ms, t, mobile, weak);
    }
  }
}
