// ---------- Destructible 3D city: instanced slab towers, debris physics, collapse ----------
import * as THREE from "three";
import type { FX } from "./fx";
import { WATER_X0 } from "./water";

export const CELL = 78;
// 19x19 with district zoning — downtown core, midtown, outskirts and the
// central battle plaza. Instanced pools sized for the bigger skyline.
export const GRID = 19;
export const CITY_HALF = (CELL * GRID) / 2;

const MAX_SLABS = 1500;              // per style mesh (×5 styles)
const MAX_PROPS = 2400;
const MAX_DEBRIS = 900;

/** battle arena: open plaza at the heart of the city */
export const ZONE_R = CELL * 1.55;

const GRAV = -62;

interface Slab {
  b: number;
  alive: boolean;
  falling: boolean;
  pending: number;       // >0 = losing support, will drop when it hits 0
  sag: number;           // pre-collapse groan/tilt
  rest: number;          // rubble linger timer
  p: THREE.Vector3;
  p0: THREE.Vector3;     // original position (for sag + reset)
  s: THREE.Vector3;
  q: THREE.Quaternion;
  v: THREE.Vector3;
  av: THREE.Vector3;
  scale: number;
  idx: number;           // floor index within the building
  leanX: number;         // groan tilt direction (set during collapse)
  leanZ: number;
  mi: number;            // facade style mesh index
  slot: number;          // instance slot within the style mesh
}

interface Prop {
  b: number;
  alive: boolean;
  p: THREE.Vector3;
  s: THREE.Vector3;
  ry: number;
}

export interface Building {
  id: number;
  x: number; z: number;
  w: number; d: number; h: number;
  hp: number; maxHp: number;
  slabs: number[];
  props: number[];
  top: number;           // current standing height
  alive: boolean;
  tint: THREE.Color;     // facade tint (darkens with damage)
  rebuildT: number;      // >0 counting down to automatic reconstruction
  rebuildAnim: number;   // >0 while the tower is rising back up
}

interface Debris {
  active: boolean;
  p: THREE.Vector3;
  v: THREE.Vector3;
  q: THREE.Quaternion;
  av: THREE.Vector3;
  life: number;
  scale: number;
  size: THREE.Vector3;
  col: THREE.Color;
}

/** lingering fire burning in the rubble after a collapse */
interface Fire {
  p: THREE.Vector3;
  life: number;
  intensity: number;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();

/* ---------------- textures ---------------- */

/* ================= FACADE STYLES =================
   One tile = one slab face (repeat 1,1). Rows are REAL floors
   (3-4m each) so windows never collapse into stripes.
   0 glassTower  · 1 modernBand  · 2 concretePunch  · 3 brickWalkup  · 4 artDeco
   5 industrial  (corrugated sheds, roll-up doors, clerestory strip) */
export const FACADE_STYLES = 6;

interface FacadeStyleDef {
  mat: THREE.MeshStandardMaterial;
  tintH: number; tintS: number; tintL: number;
  emissiveNight: number;
}

/** linear (non-color) data texture for PBR maps */
function mkTexLinear(c: HTMLCanvasElement, aniso = 8): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1, 1);
  t.anisotropy = aniso;
  return t;
}

/** Sobel-derived normal map from a canvas's luminance (tileable) */
function normalFromCanvas(src: HTMLCanvasElement, strength = 2.2): THREE.CanvasTexture {
  const w = src.width, h = src.height;
  const g = src.getContext("2d")!;
  const img = g.getImageData(0, 0, w, h);
  const lum = (i: number) => (img.data[i] * 0.299 + img.data[i + 1] * 0.587 + img.data[i + 2] * 0.114) / 255;
  const out = document.createElement("canvas");
  out.width = w; out.height = h;
  const og = out.getContext("2d")!;
  const oimg = og.createImageData(w, h);
  const at = (x: number, y: number) => lum(((y + h) % h * w + (x + w) % w) * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      let nx = -dx, ny = dy, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l; ny /= l; nz /= l;
      const i = (y * w + x) * 4;
      oimg.data[i] = (nx * 0.5 + 0.5) * 255;
      oimg.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      oimg.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      oimg.data[i + 3] = 255;
    }
  }
  og.putImageData(oimg, 0, 0);
  return mkTexLinear(out);
}

function mkTex(c: HTMLCanvasElement): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1, 1);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function noise(g: CanvasRenderingContext2D, w: number, h: number, n: number, alpha: number): void {
  for (let i = 0; i < n; i++) {
    g.fillStyle = `rgba(${Math.random() > 0.5 ? "255,255,255" : "10,12,20"},${Math.random() * alpha})`;
    g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
  }
}

/** one window with recess + glass gradient; returns its rect for the emissive pass */
function windowCell(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, glass: [string, string]): void {
  // recess shadow
  g.fillStyle = "rgba(6,8,14,0.55)";
  g.fillRect(x - 2, y - 2, w + 4, h + 4);
  const gr = g.createLinearGradient(x, y, x, y + h);
  gr.addColorStop(0, glass[0]);
  gr.addColorStop(0.5, glass[1]);
  gr.addColorStop(1, glass[0]);
  g.fillStyle = gr;
  g.fillRect(x, y, w, h);
  // reflection streak
  g.fillStyle = "rgba(220,235,255,0.10)";
  g.fillRect(x + 2, y + 2, Math.max(2, w * 0.3), h * 0.4);
}

/** random lit windows on a black canvas (emissive map) */
function litWindows(g: CanvasRenderingContext2D, cells: [number, number, number, number][], prob: number): void {
  g.fillStyle = "#000";
  g.fillRect(0, 0, 256, 512);
  for (const [x, y, w, h] of cells) {
    if (Math.random() > prob) continue;
    const warm = Math.random() > 0.12;
    const a = 0.55 + Math.random() * 0.45;
    const gr = g.createLinearGradient(x, y, x, y + h);
    if (warm) { gr.addColorStop(0, `rgba(255,214,150,${a})`); gr.addColorStop(1, `rgba(196,120,52,${a * 0.7})`); }
    else { gr.addColorStop(0, `rgba(160,214,255,${a * 0.8})`); gr.addColorStop(1, `rgba(70,120,190,${a * 0.5})`); }
    g.fillStyle = gr;
    g.fillRect(x, y, w, h);
  }
}

function buildFacadeStyles(): FacadeStyleDef[] {
  const W = 256, H = 512;
  const defs: {
    draw: (g: CanvasRenderingContext2D) => [number, number, number, number][];
    pbr: { baseRough: number; glassRough: number; baseMetal: number; glassMetal: number; ns: number; envInt: number };
    tint: [number, number, number]; night: number;
  }[] = [
    // ---- 0 glassTower: 8 floors, curtain wall ----
    {
      draw: (g) => {
        const cells: [number, number, number, number][] = [];
        g.fillStyle = "#141b26";
        g.fillRect(0, 0, W, H);
        const floors = 8, fh = H / floors;
        for (let f = 0; f < floors; f++) {
          const y = Math.round(f * fh);
          // spandrel band
          g.fillStyle = "#0e141d";
          g.fillRect(0, y + fh - 9, W, 9);
          // glass modules
          for (let x = 6; x < W - 6; x += 31) {
            windowCell(g, x, y + 7, 27, fh - 18, ["#31465e", "#1c2a3c"]);
            cells.push([x, y + 7, 27, fh - 18]);
          }
        }
        // corner piers
        g.fillStyle = "#1a2431";
        g.fillRect(0, 0, 5, H); g.fillRect(W - 5, 0, 5, H);
        noise(g, W, H, 300, 0.05);
        return cells;
      },
      pbr: { baseRough: 0.34, glassRough: 0.14, baseMetal: 0.5, glassMetal: 0.82, ns: 0.55, envInt: 1.25 },
      tint: [0.58, 0.3, 0.62], night: 1.3,
    },
    // ---- 1 modernBand: 6 floors, ribbon windows + white concrete ----
    {
      draw: (g) => {
        const cells: [number, number, number, number][] = [];
        g.fillStyle = "#c9c4b8";
        g.fillRect(0, 0, W, H);
        noise(g, W, H, 700, 0.06);
        const floors = 6, fh = H / floors;
        for (let f = 0; f < floors; f++) {
          const y = Math.round(f * fh);
          // ribbon glass
          g.fillStyle = "rgba(8,10,16,0.5)";
          g.fillRect(10, y + 20, W - 20, fh - 44);
          for (let x = 12; x < W - 14; x += 44) {
            windowCell(g, x, y + 22, 40, fh - 48, ["#3a4c60", "#232f40"]);
            cells.push([x, y + 22, 40, fh - 48]);
          }
          // slab edge shadow
          g.fillStyle = "rgba(60,55,45,0.35)";
          g.fillRect(0, y + fh - 22, W, 4);
          g.fillStyle = "rgba(255,255,255,0.25)";
          g.fillRect(0, y + fh - 18, W, 3);
        }
        return cells;
      },
      pbr: { baseRough: 0.62, glassRough: 0.22, baseMetal: 0.12, glassMetal: 0.55, ns: 0.7, envInt: 0.9 },
      tint: [0.12, 0.08, 0.8], night: 1.15,
    },
    // ---- 2 concretePunch: 6 floors, punched windows ----
    {
      draw: (g) => {
        const cells: [number, number, number, number][] = [];
        g.fillStyle = "#b0a698";
        g.fillRect(0, 0, W, H);
        noise(g, W, H, 900, 0.08);
        // horizontal board-form lines
        g.strokeStyle = "rgba(80,72,60,0.16)";
        g.lineWidth = 1;
        for (let y = 0; y < H; y += 6) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
        const floors = 6, fh = H / floors;
        for (let f = 0; f < floors; f++) {
          const y = Math.round(f * fh);
          for (const cx of [22, 98, 174]) {
            const wx = cx, wy = y + 16, ww = 42, wh = fh - 40;
            // lintel + sill
            g.fillStyle = "rgba(70,64,54,0.5)";
            g.fillRect(wx - 4, wy - 5, ww + 8, 5);
            g.fillRect(wx - 4, wy + wh, ww + 8, 6);
            windowCell(g, wx, wy, ww, wh, ["#2c3644", "#1a212c"]);
            cells.push([wx, wy, ww, wh]);
          }
        }
        return cells;
      },
      pbr: { baseRough: 0.88, glassRough: 0.4, baseMetal: 0.04, glassMetal: 0.2, ns: 0.9, envInt: 0.55 },
      tint: [0.1, 0.1, 0.82], night: 1.1,
    },
    // ---- 3 brickWalkup: 4 floors, brick + white frames + balconies ----
    {
      draw: (g) => {
        const cells: [number, number, number, number][] = [];
        // brick courses
        g.fillStyle = "#7e4030";
        g.fillRect(0, 0, W, H);
        for (let y = 0; y < H; y += 10) {
          const off = (y / 10) % 2 === 0 ? 0 : 10;
          for (let x = -20; x < W; x += 20) {
            g.fillStyle = `rgb(${118 + Math.random() * 26 | 0},${56 + Math.random() * 16 | 0},${40 + Math.random() * 12 | 0})`;
            g.fillRect(x + off, y, 18, 9);
          }
        }
        const floors = 4, fh = H / floors;
        for (let f = 0; f < floors; f++) {
          const y = Math.round(f * fh);
          const storey = f === 0; // ground floor = storefront
          if (storey) {
            // storefront glass + awning
            g.fillStyle = "#20262f";
            g.fillRect(14, 26, W - 28, fh - 66);
            for (let x = 16; x < W - 18; x += 42) {
              windowCell(g, x, 30, 38, fh - 74, ["#3c4c5c", "#242e3a"]);
              cells.push([x, 30, 38, fh - 74]);
            }
            g.fillStyle = "#9a2a22";
            g.fillRect(0, fh - 34, W, 16);
            g.fillStyle = "rgba(255,255,255,0.2)";
            g.fillRect(0, fh - 34, W, 3);
          } else {
            for (const cx of [26, 106, 186]) {
              // white frame
              g.fillStyle = "#d8d4c8";
              g.fillRect(cx - 5, y + 12, 54, fh - 34);
              windowCell(g, cx, y + 17, 44, fh - 44, ["#39302a", "#201a16"]);
              cells.push([cx, y + 17, 44, fh - 44]);
              // balcony slab + railing under every window
              g.fillStyle = "rgba(40,36,30,0.9)";
              g.fillRect(cx - 10, y + fh - 24, 64, 5);
              g.strokeStyle = "rgba(30,28,24,0.85)";
              g.lineWidth = 2;
              for (let bx = cx - 8; bx <= cx + 50; bx += 8) {
                g.beginPath(); g.moveTo(bx, y + fh - 19); g.lineTo(bx, y + fh - 4); g.stroke();
              }
              g.beginPath(); g.moveTo(cx - 10, y + fh - 4); g.lineTo(cx + 54, y + fh - 4); g.stroke();
            }
          }
          // floor line
          g.fillStyle = "rgba(50,44,36,0.5)";
          g.fillRect(0, y + fh - 3, W, 3);
        }
        return cells;
      },
      pbr: { baseRough: 0.95, glassRough: 0.42, baseMetal: 0.02, glassMetal: 0.18, ns: 1.15, envInt: 0.4 },
      tint: [0.04, 0.12, 0.78], night: 1.0,
    },
    // ---- 4 artDeco: 8 floors, vertical piers + crown ----
    {
      draw: (g) => {
        const cells: [number, number, number, number][] = [];
        g.fillStyle = "#a89070";
        g.fillRect(0, 0, W, H);
        noise(g, W, H, 800, 0.07);
        // vertical piers
        for (let x = 0; x <= W - 14; x += 64) {
          const gr = g.createLinearGradient(x, 0, x + 14, 0);
          gr.addColorStop(0, "rgba(200,178,140,0.9)");
          gr.addColorStop(0.5, "rgba(230,210,170,0.95)");
          gr.addColorStop(1, "rgba(160,138,104,0.9)");
          g.fillStyle = gr;
          g.fillRect(x, 0, 14, H);
        }
        const floors = 8, fh = H / floors;
        for (let f = 0; f < floors; f++) {
          const y = Math.round(f * fh);
          for (let px = 22; px < W - 20; px += 64) {
            windowCell(g, px, y + 9, 18, fh - 20, ["#2e2a24", "#171512"]);
            cells.push([px, y + 9, 18, fh - 20]);
            windowCell(g, px + 22, y + 9, 18, fh - 20, ["#2e2a24", "#171512"]);
            cells.push([px + 22, y + 9, 18, fh - 20]);
          }
          g.fillStyle = "rgba(120,100,70,0.4)";
          g.fillRect(0, y + fh - 4, W, 4);
        }
        // crown band
        g.fillStyle = "rgba(226,206,164,0.9)";
        g.fillRect(0, 0, W, 10);
        g.fillStyle = "rgba(90,74,50,0.5)";
        g.fillRect(0, 10, W, 4);
        return cells;
      },
      pbr: { baseRough: 0.78, glassRough: 0.34, baseMetal: 0.08, glassMetal: 0.35, ns: 0.85, envInt: 0.7 },
      tint: [0.1, 0.14, 0.8], night: 1.05,
    },
    // ---- 5 industrial: corrugated metal shed, clerestory strip, roll-up door ----
    {
      draw: (g) => {
        const cells: [number, number, number, number][] = [];
        // galvanized steel base + rust hints
        g.fillStyle = "#787e86";
        g.fillRect(0, 0, W, H);
        noise(g, W, H, 600, 0.08);
        // vertical corrugation ribs
        for (let x = 0; x < W; x += 16) {
          g.fillStyle = "rgba(30,36,46,0.30)";
          g.fillRect(x, 0, 3, H);
          g.fillStyle = "rgba(235,240,248,0.16)";
          g.fillRect(x + 3, 0, 3, H);
        }
        // rust streaks
        for (let i = 0; i < 12; i++) {
          g.fillStyle = `rgba(140,84,44,${0.08 + Math.random() * 0.12})`;
          g.fillRect(Math.random() * W, Math.random() * H * 0.7, 6 + Math.random() * 10, 40 + Math.random() * 90);
        }
        // clerestory window strip near the top
        const cy = 74;
        g.fillStyle = "rgba(10,14,20,0.5)";
        g.fillRect(10, cy - 6, W - 20, 40);
        for (let x = 14; x < W - 22; x += 28) {
          windowCell(g, x, cy, 20, 26, ["#3a4148", "#20262e"]);
          cells.push([x, cy, 20, 26]);
        }
        // roof cap band
        g.fillStyle = "rgba(40,46,56,0.75)";
        g.fillRect(0, 40, W, 14);
        g.fillStyle = "rgba(220,228,238,0.20)";
        g.fillRect(0, 54, W, 3);
        // big roll-up door (horizontal slats)
        const dx = 58, dw = 140;
        g.fillStyle = "rgba(12,16,24,0.5)";
        g.fillRect(dx - 5, 300, dw + 10, 196);
        for (let y = 306; y < 492; y += 15) {
          const gr = g.createLinearGradient(dx, y, dx, y + 15);
          gr.addColorStop(0, "#9aa2ac");
          gr.addColorStop(0.5, "#6f767f");
          gr.addColorStop(1, "#565d66");
          g.fillStyle = gr;
          g.fillRect(dx, y, dw, 13);
        }
        // small personnel door + hazard stripe
        g.fillStyle = "#3c434e";
        g.fillRect(22, 402, 26, 94);
        g.fillStyle = "rgba(240,190,60,0.85)";
        for (let x = 0; x < 46; x += 12) g.fillRect(206 + (x % 24) - 10, 396, 6, 8);
        g.fillStyle = "rgba(20,24,32,0.6)";
        g.fillRect(0, H - 8, W, 8);
        return cells;
      },
      pbr: { baseRough: 0.58, glassRough: 0.3, baseMetal: 0.42, glassMetal: 0.5, ns: 1.05, envInt: 0.8 },
      tint: [0.58, 0.06, 0.78], night: 0.6,
    },
  ];

  return defs.map((d) => {
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const g = c.getContext("2d")!;
    const cells = d.draw(g);
    const tex = mkTex(c);

    // ---- PBR: normal from albedo relief (windows recess, frames raised) ----
    const nTex = normalFromCanvas(c, 2.0 * d.pbr.ns);

    // ---- roughness map: base value, glass cells glossier, grime streaks ----
    const rc = document.createElement("canvas");
    rc.width = W; rc.height = H;
    const rg = rc.getContext("2d")!;
    const rBase = Math.round(d.pbr.baseRough * 255);
    rg.fillStyle = `rgb(${rBase},${rBase},${rBase})`;
    rg.fillRect(0, 0, W, H);
    const rGlass = Math.round(d.pbr.glassRough * 255);
    for (const [x, y, w, h] of cells) {
      const gr = rg.createLinearGradient(x, y, x, y + h);
      gr.addColorStop(0, `rgb(${rGlass},${rGlass},${rGlass})`);
      gr.addColorStop(0.5, `rgb(${Math.max(0, rGlass - 14)},${Math.max(0, rGlass - 14)},${Math.max(0, rGlass - 14)})`);
      gr.addColorStop(1, `rgb(${rGlass},${rGlass},${rGlass})`);
      rg.fillStyle = gr;
      rg.fillRect(x, y, w, h);
    }
    // weathering: vertical grime streaks (higher rough)
    for (let i = 0; i < 26; i++) {
      const gx = Math.random() * W, gy = Math.random() * H * 0.4;
      const gw = 3 + Math.random() * 9, gh = H * (0.2 + Math.random() * 0.5);
      const a = 0.05 + Math.random() * 0.09;
      rg.fillStyle = `rgba(255,255,255,${a})`;
      rg.fillRect(gx, gy, gw, gh);
    }
    const rTex = mkTexLinear(rc);

    // ---- metalness map: metallic glass on curtain styles ----
    const mc = document.createElement("canvas");
    mc.width = W; mc.height = H;
    const mg = mc.getContext("2d")!;
    const mBase = Math.round(d.pbr.baseMetal * 255);
    mg.fillStyle = `rgb(${mBase},${mBase},${mBase})`;
    mg.fillRect(0, 0, W, H);
    if (d.pbr.glassMetal > d.pbr.baseMetal) {
      const mGlass = Math.round(d.pbr.glassMetal * 255);
      mg.fillStyle = `rgb(${mGlass},${mGlass},${mGlass})`;
      for (const [x, y, w, h] of cells) mg.fillRect(x, y, w, h);
    }
    const mTex = mkTexLinear(mc);

    // emissive canvas
    const ec = document.createElement("canvas");
    ec.width = W; ec.height = H;
    const eg = ec.getContext("2d")!;
    litWindows(eg, cells, 0.32);
    const emis = mkTex(ec);
    const mat = new THREE.MeshStandardMaterial({
      map: tex, emissiveMap: emis, emissive: new THREE.Color(0xffc98a),
      emissiveIntensity: 0.02,
      normalMap: nTex, normalScale: new THREE.Vector2(d.pbr.ns, d.pbr.ns),
      roughnessMap: rTex, roughness: 1,
      metalnessMap: mTex, metalness: 1,
      envMapIntensity: d.pbr.envInt,
    });
    return { mat, tintH: d.tint[0], tintS: d.tint[1], tintL: d.tint[2], emissiveNight: d.night };
  });
}

function rubbleTexture(): THREE.CanvasTexture {
  // concrete slab faces with faint window ghosts + rebar streaks
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = "#8d8d94";
  g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(${Math.random() > 0.5 ? "255,255,255" : "20,20,30"},${Math.random() * 0.09})`;
    g.fillRect(Math.random() * 128, Math.random() * 128, 2, 2);
  }
  // broken window impressions
  for (let y = 8; y < 128; y += 26) {
    for (let x = 8; x < 128; x += 26) {
      g.fillStyle = "rgba(30,34,48,0.55)";
      g.fillRect(x, y, 14, 11);
      g.fillStyle = "rgba(160,190,220,0.25)";
      g.fillRect(x + 2, y + 2, 4, 3);
    }
  }
  // rebar streaks
  g.strokeStyle = "rgba(90,70,55,0.8)";
  g.lineWidth = 2;
  for (let i = 0; i < 5; i++) {
    const x = Math.random() * 128;
    g.beginPath();
    g.moveTo(x, Math.random() * 40);
    g.lineTo(x + (Math.random() - 0.5) * 30, 128);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function groundTexture(): THREE.CanvasTexture {
  // One tile = one CELL (78m). Roads sit at the tile CENTER (the engine's
  // road grid is cell centers) — the ground mesh offsets the pattern by
  // half a tile so they line up exactly. 4px ≈ 1.2m.
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  const M = 128; // road center

  // ---- inner block pavement ----
  g.fillStyle = "#6b7078";
  g.fillRect(0, 0, 256, 256);
  // expansion joints
  g.strokeStyle = "rgba(40,44,52,0.35)";
  g.lineWidth = 1;
  for (let p = 34; p < 256; p += 42) {
    g.beginPath(); g.moveTo(p, 0); g.lineTo(p, 256); g.stroke();
    g.beginPath(); g.moveTo(0, p); g.lineTo(256, p); g.stroke();
  }
  // subtle stains
  for (let i = 0; i < 260; i++) {
    g.fillStyle = `rgba(${Math.random() > 0.5 ? "255,255,255" : "18,20,28"},${Math.random() * 0.06})`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 3, 3);
  }

  // ---- sidewalks: 20px bands around the road cross ----
  g.fillStyle = "#8d929c";
  g.fillRect(M - 23, 0, 46, 256);
  g.fillRect(0, M - 23, 256, 46);
  // sidewalk joint lines
  g.strokeStyle = "rgba(60,64,74,0.4)";
  for (let p = 6; p < 256; p += 18) {
    if (Math.abs(p - M) < 24) continue;
    g.beginPath(); g.moveTo(p, M - 21); g.lineTo(p, M + 21); g.stroke();
    g.beginPath(); g.moveTo(M - 21, p); g.lineTo(M + 21, p); g.stroke();
  }

  // ---- roads: 16px (≈5m) asphalt arms through the center ----
  g.fillStyle = "#2e3138";
  g.fillRect(M - 8, 0, 16, 256);
  g.fillRect(0, M - 8, 256, 16);
  // wheel-track wear (darker twin strips)
  g.fillStyle = "rgba(16,17,22,0.4)";
  g.fillRect(M - 6, 0, 3, 256); g.fillRect(M + 3, 0, 3, 256);
  g.fillRect(0, M - 6, 256, 3); g.fillRect(0, M + 3, 256, 3);
  // asphalt speckle
  for (let i = 0; i < 500; i++) {
    const x = Math.random() * 256, y = Math.random() * 256;
    if (Math.abs(x - M) > 8 && Math.abs(y - M) > 8) continue;
    g.fillStyle = `rgba(${Math.random() > 0.5 ? "200,205,215" : "10,11,15"},${Math.random() * 0.09})`;
    g.fillRect(x, y, 2, 2);
  }

  // ---- lane center dashes (yellow) ----
  g.fillStyle = "rgba(228,190,90,0.75)";
  for (let p = 2; p < 256; p += 22) {
    g.fillRect(M - 1, p, 2, 12);          // vertical road
    g.fillRect(p, M - 1, 12, 2);          // horizontal road
  }
  // ---- stop bars + crosswalks near the intersection edge ----
  g.fillStyle = "rgba(225,228,235,0.75)";
  for (const sgn of [-1, 1]) {
    // stop bars just outside the intersection (roads run to tile edge)
    g.fillRect(M + sgn * 10 - (sgn < 0 ? 8 : 0), M - 7, 7, 14);
    g.fillRect(M - 7, M + sgn * 10 - (sgn < 0 ? 8 : 0), 14, 7);
    // zebra crossings on each arm
    for (let k = 0; k < 5; k++) {
      g.fillRect(M - 7 + k * 3, M + sgn * (16 + k * 0), 2, 10);
      g.fillRect(M + sgn * (16), M - 7 + k * 3, 10, 2);
    }
  }
  // clean zebra pattern (fixed stripes, both arms)
  g.fillStyle = "rgba(225,228,235,0.7)";
  for (let k = 0; k < 6; k++) {
    // vertical arm crossings
    g.fillRect(M - 7 + k * 2.7, M - 30, 2, 12);
    g.fillRect(M - 7 + k * 2.7, M + 18, 2, 12);
    // horizontal arm crossings
    g.fillRect(M - 30, M - 7 + k * 2.7, 12, 2);
    g.fillRect(M + 18, M - 7 + k * 2.7, 12, 2);
  }

  // ---- curbs (light line between road & sidewalk) ----
  g.fillStyle = "rgba(200,206,216,0.55)";
  g.fillRect(M - 9, 0, 1, 256); g.fillRect(M + 8, 0, 1, 256);
  g.fillRect(0, M - 9, 256, 1); g.fillRect(0, M + 8, 256, 1);

  // ---- manhole ----
  g.fillStyle = "rgba(30,32,38,0.9)";
  g.beginPath(); g.arc(M - 4, 40, 3, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.arc(210, M + 4, 3, 0, Math.PI * 2); g.fill();

  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(GRID * 3, GRID * 3);
  t.offset.set(0.5, 0.5); // align tile-center roads with the road grid
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;

  // ---- asphalt relief normal (aggregate + curb lips) ----
  const n = normalFromCanvas(c, 1.35);
  n.repeat.set(GRID * 3, GRID * 3);
  n.offset.set(0.5, 0.5);
  groundMaps.normal = n;

  // ---- roughness variation: asphalt rough, road paint & sidewalk smoother ----
  const rc = document.createElement("canvas");
  rc.width = rc.height = 256;
  const rg = rc.getContext("2d")!;
  rg.fillStyle = "rgb(232,232,232)";   // base asphalt ~0.91 rough
  rg.fillRect(0, 0, 256, 256);
  // traveled lanes are polished slightly
  rg.fillStyle = "rgb(198,198,198)";
  rg.fillRect(M - 8, 0, 16, 256);
  rg.fillRect(0, M - 8, 256, 16);
  // paint + curbs smooth
  rg.fillStyle = "rgb(160,160,160)";
  for (const p of [30, 64, 96, 160, 192, 226]) {
    rg.fillRect(M - 1, p, 2, 12);
    rg.fillRect(p, M - 1, 12, 2);
  }
  rg.fillRect(M - 9, 0, 1, 256); rg.fillRect(M + 8, 0, 1, 256);
  rg.fillRect(0, M - 9, 256, 1); rg.fillRect(0, M + 8, 256, 1);
  // patchy repairs
  for (let i = 0; i < 18; i++) {
    rg.fillStyle = `rgba(255,255,255,${0.04 + Math.random() * 0.06})`;
    rg.fillRect(Math.random() * 256, Math.random() * 256, 10 + Math.random() * 26, 8 + Math.random() * 16);
  }
  const rt = new THREE.CanvasTexture(rc);
  rt.wrapS = rt.wrapT = THREE.RepeatWrapping;
  rt.repeat.set(GRID * 3, GRID * 3);
  rt.offset.set(0.5, 0.5);
  groundMaps.rough = rt;
  return t;
}

/** PBR maps for the ground plane (filled by groundTexture) */
const groundMaps: { normal?: THREE.CanvasTexture; rough?: THREE.CanvasTexture } = {};

/* ---------------- city ---------------- */

/** destroyed towers are reconstructed after this many seconds */
export const REBUILD_SECONDS = 20;

export class City {
  buildings: Building[] = [];
  slabs: Slab[] = [];
  props: Prop[] = [];
  debris: Debris[] = [];
  fires: Fire[] = [];
  demolished = 0;

  private slabMeshes: THREE.InstancedMesh[] = [];
  /** neon street-level shop signs (4 Persian variants) */
  signMeshes: THREE.InstancedMesh[] = [];
  private signMats: THREE.MeshStandardMaterial[] = [];
  private signOwners: number[][] = [];   // per variant: building id per instance
  private signPos: { x: number; y: number; z: number; ry: number }[][] = [];
  fireEscapes = 0;
  waterTanks = 0;
  private facadeStyles: FacadeStyleDef[] = [];
  private propMesh!: THREE.InstancedMesh;
  private debrisMesh!: THREE.InstancedMesh;
  private cellMap = new Map<number, number[]>();
  private slabDirty = true;
  private debrisHead = 0;
  private group = new THREE.Group();
  private scratchA: Building[] = [];
  private scratchB: Building[] = [];
  private scratchC: Building[] = [];
  /** engine hooks a listener here to play the reconstruction fanfare */
  onRebuild?: (b: Building) => void;
  /** asphalt material — engine glosses it when it rains */
  groundMat?: THREE.MeshStandardMaterial;
  private groundMesh?: THREE.Mesh;
  private lastNight = -1;
  private beams: THREE.Mesh[] = [];
  private beamFor = new Map<number, THREE.Mesh>();

  constructor(private scene: THREE.Scene) {
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.facadeStyles = buildFacadeStyles();
    for (const style of this.facadeStyles) {
      const mesh = new THREE.InstancedMesh(boxGeo, style.mat, MAX_SLABS);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      this.slabMeshes.push(mesh);
      this.group.add(mesh);
    }

    const propMat = new THREE.MeshStandardMaterial({ color: 0x3a4150, roughness: 0.7, metalness: 0.35 });
    this.propMesh = new THREE.InstancedMesh(boxGeo, propMat, MAX_PROPS);
    this.propMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.propMesh.frustumCulled = false;
    this.group.add(this.propMesh);

    const debMat = new THREE.MeshStandardMaterial({
      map: rubbleTexture(), color: 0xffffff,
      roughness: 0.88, metalness: 0.12,
    });
    this.debrisMesh = new THREE.InstancedMesh(boxGeo, debMat, MAX_DEBRIS);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    this.group.add(this.debrisMesh);

    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debris.push({
        active: false, p: new THREE.Vector3(), v: new THREE.Vector3(),
        q: new THREE.Quaternion(), av: new THREE.Vector3(),
        life: 0, scale: 1, size: new THREE.Vector3(1, 1, 1),
        col: new THREE.Color(0x9a9aa4),
      });
      this.debrisMesh.setColorAt(i, this.debris[i].col);
    }
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;

    // ground — west sheet only: the east side becomes the waterfront bay
    // (the bay + quay live in water.ts). Left edge keeps the original road
    // grid phase so streets still line up tile-perfectly.
    const gTex = groundTexture();
    const groundMat = new THREE.MeshStandardMaterial({
      map: gTex, roughness: 1, metalness: 0.05, color: 0xd8dce4,
      normalMap: groundMaps.normal, roughnessMap: groundMaps.rough,
      normalScale: new THREE.Vector2(0.5, 0.5),
      envMapIntensity: 0.18,
    });
    this.groundMat = groundMat;
    const westW = CELL * GRID * 1.5 + (WATER_X0);      // 2944m of land
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(westW, CELL * GRID * 3),
      groundMat,
    );
    gTex.repeat.set(westW / CELL, GRID * 3);
    if (groundMaps.normal) groundMaps.normal.repeat.set(westW / CELL, GRID * 3);
    if (groundMaps.rough) groundMaps.rough.repeat.set(westW / CELL, GRID * 3);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(-CELL * GRID * 1.5 + westW / 2, 0, 0);
    ground.receiveShadow = true;
    this.groundMesh = ground;
    this.group.add(ground);

    // reconstruction beams (holographic construction cranes)
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0x59c8ff, transparent: true, opacity: 0.24, fog: false,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    });
    for (let i = 0; i < 14; i++) {
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 10, 1, true), beamMat.clone());
      beam.visible = false;
      beam.frustumCulled = false;
      this.group.add(beam);
      this.beams.push(beam);
    }

    scene.add(this.group);
    this.build();
  }

  /* ---------- generation ---------- */

  private build(): void {
    const styleCount = new Array(FACADE_STYLES).fill(0);
    let propIdx = 0;
    const half = (GRID - 1) / 2;

    for (let gx = 0; gx < GRID; gx++) {
      for (let gz = 0; gz < GRID; gz++) {
        const cx = (gx - half) * CELL;
        const cz = (gz - half) * CELL;
        const distC = Math.hypot(cx, cz) / (CITY_HALF || 1);

        // central battle arena: open plaza ringed by the skyline
        if (distC < (ZONE_R / CITY_HALF) * 1.12) continue;
        // scattered parks / parking lots
        if (Math.random() < 0.055) continue;

        // districts: downtown core → midtown → outskirts → industrial belt
        let hMin = 16, hMax = 46;
        if (distC < 0.34) { hMin = 88; hMax = 232; }        // downtown
        else if (distC < 0.62) { hMin = 42; hMax = 118; }   // midtown
        else if (distC < 0.85) { hMin = 20; hMax = 62; }    // outskirts
        else { hMin = 12; hMax = 34; }                      // industrial belt at the rim

        // landmark megatowers on the diagonal
        const landmark = distC > 0.3 && distC < 0.52 && Math.abs(Math.abs(gx - half) - Math.abs(gz - half)) < 0.6 && (gx + gz) % 7 === 3;

        const industrial = distC >= 0.85 || (distC > 0.62 && Math.random() < 0.22);
        const w = industrial ? 34 + Math.random() * 26 : 26 + Math.random() * 22;
        const d = industrial ? 34 + Math.random() * 26 : 26 + Math.random() * 22;
        const h = landmark ? 268 + Math.random() * 58 : hMin + Math.pow(Math.random(), 1.5) * (hMax - hMin);
        const n = Math.max(3, Math.min(12, Math.round(h / 26)));
        const sh = h / n;

        // ---- pick the facade style by district ----
        let style: number;
        if (industrial) style = 5;                                            // corrugated sheds
        else if (landmark) style = 4;                                         // art deco crown towers
        else if (distC < 0.34) style = Math.random() < 0.68 ? 0 : 4;          // glass + deco
        else if (distC < 0.62) style = Math.random() < 0.55 ? 1 : 2;          // bands + punched concrete
        else style = Math.random() < 0.6 ? 3 : 2;                             // brick walkups + concrete
        if (styleCount[style] + n > MAX_SLABS) continue;

        const fs = this.facadeStyles[style];
        const tint = new THREE.Color().setHSL(
          fs.tintH + (Math.random() - 0.5) * 0.05,
          fs.tintS * (0.7 + Math.random() * 0.6),
          fs.tintL * (0.86 + Math.random() * 0.28),
        );

        const b: Building = {
          id: this.buildings.length,
          x: cx + (Math.random() - 0.5) * 10,
          z: cz + (Math.random() - 0.5) * 10,
          w, d, h,
          hp: 60 + h * 1.7,
          maxHp: 60 + h * 1.7,
          slabs: [], props: [], top: h, alive: true,
          tint,
          rebuildT: 0, rebuildAnim: 0,
        };

        for (let i = 0; i < n; i++) {
          // setback taper for the upper third
          const f = i / n;
          const taper = f > 0.62 ? 1 - (f - 0.62) * 0.75 : 1;
          const sw = w * taper;
          const sd = d * taper;
          const slab: Slab = {
            b: b.id, alive: true, falling: false, pending: 0, sag: 0, rest: 0,
            p: new THREE.Vector3(b.x, sh * (i + 0.5), b.z),
            p0: new THREE.Vector3(b.x, sh * (i + 0.5), b.z),
            s: new THREE.Vector3(sw, sh * 1.002, sd),
            q: new THREE.Quaternion(),
            v: new THREE.Vector3(), av: new THREE.Vector3(),
            scale: 1, idx: i, leanX: 0, leanZ: 0,
            mi: style, slot: styleCount[style],
          };
          this.slabs.push(slab);
          b.slabs.push(this.slabs.length - 1);
          this.slabMeshes[style].setColorAt(slab.slot, tint);
          styleCount[style]++;
        }

        // ---- street-facing entrances + balconies (walk-ups) ----
        const frontZ = b.z + d / 2 - 1.5;
        if (propIdx < MAX_PROPS - 2) {
          // entrance canopy + doorway
          this.props.push({
            b: b.id, alive: true,
            p: new THREE.Vector3(b.x, 3.4, frontZ + 1.1),
            s: new THREE.Vector3(Math.min(9, w * 0.4), 0.5, 2.6),
            ry: 0,
          });
          b.props.push(propIdx++);
          this.props.push({
            b: b.id, alive: true,
            p: new THREE.Vector3(b.x, 2.0, frontZ + 0.2),
            s: new THREE.Vector3(3.2, 4.0, 0.6),
            ry: 0,
          });
          b.props.push(propIdx++);
        }
        if ((style === 3 || style === 2) && h < 95) {
          // balconies on the front face — 3D props that break up the facade
          const step = n > 6 ? 2 : 1;
          for (let i = 1; i < n && propIdx < MAX_PROPS; i += step) {
            this.props.push({
              b: b.id, alive: true,
              p: new THREE.Vector3(
                b.x + (Math.random() - 0.5) * w * 0.34,
                sh * (i + 0.5) - 1.6,
                frontZ + 0.9,
              ),
              s: new THREE.Vector3(w * 0.34, 0.35, 1.6),
              ry: 0,
            });
            b.props.push(propIdx++);
          }
        }

        // fire escapes: zig-zag shaft on the street corner of walk-ups
        if (style === 3 && h < 95 && propIdx < MAX_PROPS - 3) {
          const sx = Math.random() > 0.5 ? 1 : -1;
          const sz = Math.random() > 0.5 ? 1 : -1;
          // vertical shaft
          this.props.push({
            b: b.id, alive: true,
            p: new THREE.Vector3(b.x + sx * (w / 2 + 0.55), h * 0.42, b.z + sz * (d / 2 + 0.55)),
            s: new THREE.Vector3(1.1, h * 0.78, 0.95),
            ry: 0,
          });
          b.props.push(propIdx++);
          // two landings sticking out (reads as stairs from a distance)
          for (let li = 0; li < 2 && propIdx < MAX_PROPS; li++) {
            this.props.push({
              b: b.id, alive: true,
              p: new THREE.Vector3(
                b.x + sx * (w / 2 + 1.1),
                h * (0.3 + li * 0.32),
                b.z + sz * (d / 2 + 1.1),
              ),
              s: new THREE.Vector3(2.4, 0.28, 2.0),
              ry: 0,
            });
            b.props.push(propIdx++);
          }
          this.fireEscapes++;
        }

        // rooftop props (AC units, water tanks, spire, mast)
        const pc = 1 + (Math.random() * 3 | 0);
        for (let i = 0; i < pc && propIdx < MAX_PROPS; i++) {
          const spire = i === 0 && h > 120 && Math.random() > 0.45;
          const tank = !spire && Math.random() < 0.32;
          const pw = spire ? 1.6 : tank ? 3.4 : 3 + Math.random() * 5;
          const ph = spire ? 14 + Math.random() * 22 : tank ? 2.8 : 2 + Math.random() * 4;
          const pd = spire ? 1.6 : tank ? 3.4 : 3 + Math.random() * 5;
          const topW = w * 0.5 * 0.72;
          const prop: Prop = {
            b: b.id, alive: true,
            p: new THREE.Vector3(
              b.x + (Math.random() - 0.5) * topW * 1.2,
              h + ph / 2,
              b.z + (Math.random() - 0.5) * topW * 1.2,
            ),
            s: new THREE.Vector3(pw, ph, pd),
            ry: Math.random() * Math.PI,
          };
          this.props.push(prop);
          b.props.push(propIdx);
          propIdx++;
          if (tank) this.waterTanks++;
        }

        this.buildings.push(b);
        const key = this.cellKey(b.x, b.z);
        const arr = this.cellMap.get(key);
        if (arr) arr.push(b.id);
        else this.cellMap.set(key, [b.id]);
      }
    }

    // ---- neon shop signs on street-level facades (storefronts) ----
    this.buildSigns();

    // park unused instances
    for (let mi = 0; mi < FACADE_STYLES; mi++) {
      const mesh = this.slabMeshes[mi];
      for (let i = styleCount[mi]; i < MAX_SLABS; i++) {
        _m.makeScale(0, 0, 0);
        mesh.setMatrixAt(i, _m);
      }
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    for (let i = propIdx; i < MAX_PROPS; i++) {
      _m.makeScale(0, 0, 0);
      this.propMesh.setMatrixAt(i, _m);
    }
    for (let i = 0; i < MAX_DEBRIS; i++) {
      _m.makeScale(0, 0, 0);
      this.debrisMesh.setMatrixAt(i, _m);
    }

    this.syncSlabs();
    this.syncProps();
    this.debrisMesh.instanceMatrix.needsUpdate = true;
  }

  /** window lights: 0 day … 1 night (engine feeds weather.out.night) */
  /** neon street-level shop signs (4 Persian variants) on storefront facades */
  private buildSigns(): void {
    const texts: [string, string, string][] = [
      ["فروشگاه", "#ff5f6e", "#ffd23f"],
      ["کافه", "#2ee6ff", "#9fd8ff"],
      ["هتل", "#ffd23f", "#ff9a3c"],
      ["داروخانه", "#41e8a0", "#d4ffe9"],
    ];
    // eligible: brick walk-ups (storefront row) + some commercial bands
    const spots: { x: number; y: number; z: number; ry: number; b: number }[] = [];
    for (const b of this.buildings) {
      if (b.h > 110) continue;
      const isShop = b.slabs.length > 0 && this.slabs[b.slabs[0]].mi === 3;
      const isCom = b.slabs.length > 0 && this.slabs[b.slabs[0]].mi === 1;
      const isOffice = b.slabs.length > 0 && this.slabs[b.slabs[0]].mi === 2;
      if (!isShop && !(isCom && Math.random() < 0.4) && !(isOffice && Math.random() < 0.5)) continue;
      if (Math.random() < 0.25) continue;
      // facade side facing a street (roads run between cells)
      const axisX = Math.random() > 0.5;
      const sg = Math.random() > 0.5 ? 1 : -1;
      const y = 5.4 + Math.random() * 1.2;
      spots.push(
        axisX
          ? { x: b.x + sg * (b.w / 2 + 0.4), y, z: b.z + (Math.random() - 0.5) * b.d * 0.5, ry: sg > 0 ? Math.PI / 2 : -Math.PI / 2, b: b.id }
          : { x: b.x + (Math.random() - 0.5) * b.w * 0.5, y, z: b.z + sg * (b.d / 2 + 0.4), ry: sg > 0 ? 0 : Math.PI, b: b.id },
      );
    }
    const geo = new THREE.PlaneGeometry(4.6, 1.5);
    _m.identity();
    for (let v = 0; v < texts.length; v++) {
      const [label, c1, c2] = texts[v];
      const c = document.createElement("canvas");
      c.width = 256; c.height = 84;
      const g = c.getContext("2d")!;
      g.fillStyle = "#0a0e18";
      g.fillRect(0, 0, 256, 84);
      // neon frame + text glow
      g.strokeStyle = c1;
      g.lineWidth = 5;
      g.strokeRect(7, 7, 242, 70);
      g.shadowColor = c1;
      g.shadowBlur = 16;
      g.font = "bold 40px Tahoma, sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillStyle = c2;
      g.fillText(label, 128, 44);
      g.shadowBlur = 0;
      g.fillStyle = c1;
      g.fillRect(0, 0, 256, 5);
      g.fillRect(0, 79, 256, 5);
      const tex = mkTex(c);
      tex.repeat.set(1, 1);
      const mat = new THREE.MeshStandardMaterial({
        map: tex, emissiveMap: tex, emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 0.22, side: THREE.DoubleSide, roughness: 0.6,
      });
      this.signMats.push(mat);
      // this variant's instances (round-robin over the spots)
      const own = spots.filter((_, i) => i % texts.length === v);
      const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, own.length));
      const owners: number[] = [];
      for (let i = 0; i < own.length; i++) {
        const sp = own[i];
        _m.makeTranslation(sp.x, sp.y, sp.z);
        const rot = new THREE.Matrix4().makeRotationY(sp.ry);
        _m.multiply(rot);
        mesh.setMatrixAt(i, _m);
        owners.push(sp.b);
      }
      if (own.length === 0) mesh.count = 0;
      mesh.instanceMatrix.needsUpdate = true;
      this.group.add(mesh);
      this.signMeshes.push(mesh);
      this.signOwners.push(owners);
      this.signPos.push(own);
    }
  }

  setNight(n: number): void {
    if (Math.abs(n - this.lastNight) < 0.03) return;
    this.lastNight = n;
    for (const style of this.facadeStyles) {
      style.mat.emissiveIntensity = 0.02 + n * style.emissiveNight;
    }
    for (const sm of this.signMats) sm.emissiveIntensity = 0.22 + n * 1.45;
  }

  /** real sun shadows (high/ultra quality) */
  setShadows(on: boolean, slabShadows = true): void {
    for (const mesh of this.slabMeshes) mesh.castShadow = on && slabShadows;
    if (this.groundMesh) this.groundMesh.receiveShadow = on;
    if (this.groundMat) this.groundMat.needsUpdate = true;
  }

  /** texture filtering quality (driven by the graphics tier) */
  setAnisotropy(n: number): void {
    const bump = (t: THREE.Texture | null | undefined) => { if (t) { t.anisotropy = n; t.needsUpdate = true; } };
    for (const style of this.facadeStyles) {
      const m = style.mat;
      bump(m.map); bump(m.normalMap); bump(m.roughnessMap); bump(m.metalnessMap); bump(m.emissiveMap);
    }
    if (this.groundMat) {
      bump(this.groundMat.map); bump(this.groundMat.normalMap); bump(this.groundMat.roughnessMap);
    }
  }

  private cellKey(x: number, z: number): number {
    const gx = Math.round(x / CELL) + 64;
    const gz = Math.round(z / CELL) + 64;
    return gx * 1000 + gz;
  }

  /* ---------- instance sync ---------- */

  private syncSlabs(): void {
    for (let i = 0; i < this.slabs.length; i++) {
      const s = this.slabs[i];
      if (!s.alive) {
        _m.makeScale(0, 0, 0);
      } else {
        _s.copy(s.s).multiplyScalar(s.scale);
        _m.compose(s.p, s.q, _s);
      }
      this.slabMeshes[s.mi].setMatrixAt(s.slot, _m);
    }
    for (const mesh of this.slabMeshes) mesh.instanceMatrix.needsUpdate = true;
  }

  private syncProps(): void {
    for (let i = 0; i < this.props.length; i++) {
      const p = this.props[i];
      if (!p.alive) {
        _m.makeScale(0, 0, 0);
      } else {
        _e.set(0, p.ry, 0);
        _q.setFromEuler(_e);
        _m.compose(p.p, _q, p.s);
      }
      this.propMesh.setMatrixAt(i, _m);
    }
    this.propMesh.instanceMatrix.needsUpdate = true;
    // neon signs follow their building (hide when demolished, back on rebuild)
    for (let v = 0; v < this.signMeshes.length; v++) {
      const mesh = this.signMeshes[v];
      const owners = this.signOwners[v];
      const pos = this.signPos[v];
      let changed = false;
      for (let i = 0; i < owners.length; i++) {
        const b = this.buildings[owners[i]];
        if (!b || !b.alive) {
          _m.makeScale(0, 0, 0);
          mesh.setMatrixAt(i, _m);
          changed = true;
        } else {
          const sp = pos[i];
          _m.makeTranslation(sp.x, sp.y, sp.z);
          _m.multiply(new THREE.Matrix4().makeRotationY(sp.ry));
          mesh.setMatrixAt(i, _m);
        }
      }
      if (changed || mesh.instanceMatrix.needsUpdate) mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /* ---------- queries ---------- */

  nearby(x: number, z: number, out: Building[]): Building[] {
    out.length = 0;
    const gx = Math.round(x / CELL);
    const gz = Math.round(z / CELL);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const arr = this.cellMap.get((gx + i + 64) * 1000 + (gz + j + 64));
        if (!arr) continue;
        for (const id of arr) {
          const b = this.buildings[id];
          if (b.alive) out.push(b);
        }
      }
    }
    return out;
  }

  /** highest solid surface at a world xz (building roof or street) */
  surfaceY(x: number, z: number): number {
    const tmp = this.scratchA;
    this.nearby(x, z, tmp);
    let y = 0;
    for (const b of tmp) {
      if (Math.abs(x - b.x) < b.w / 2 && Math.abs(z - b.z) < b.d / 2) {
        y = Math.max(y, b.top);
      }
    }
    return y;
  }

  /** sphere vs building boxes; returns push-out vector or null */
  collide(p: THREE.Vector3, r: number, out: THREE.Vector3): Building | null {
    const tmp = this.scratchB;
    this.nearby(p.x, p.z, tmp);
    for (const b of tmp) {
      if (b.top <= 0.5) continue;
      const hw = b.w / 2, hd = b.d / 2;
      const cx = Math.max(b.x - hw, Math.min(p.x, b.x + hw));
      const cy = Math.max(0, Math.min(p.y, b.top));
      const cz = Math.max(b.z - hd, Math.min(p.z, b.z + hd));
      const dx = p.x - cx, dy = p.y - cy, dz = p.z - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r * r) {
        const d = Math.sqrt(d2);
        if (d > 1e-4) {
          out.set(dx / d, dy / d, dz / d).multiplyScalar(r - d);
        } else {
          // deep inside: push out along the shallowest axis
          const px = hw + r - Math.abs(p.x - b.x);
          const pz = hd + r - Math.abs(p.z - b.z);
          const py = b.top + r - p.y;
          if (py < px && py < pz) out.set(0, py, 0);
          else if (px < pz) out.set(Math.sign(p.x - b.x) * px, 0, 0);
          else out.set(0, 0, Math.sign(p.z - b.z) * pz);
        }
        return b;
      }
    }
    return null;
  }

  /* ---------- destruction ---------- */

  spawnDebris(x: number, y: number, z: number, n: number, spd: number, size: number, color?: THREE.Color): void {
    for (let i = 0; i < n; i++) {
      const idx = this.debrisHead;
      const d = this.debris[idx];
      this.debrisHead = (this.debrisHead + 1) % MAX_DEBRIS;
      d.active = true;
      d.p.set(x + (Math.random() - 0.5) * size, y + (Math.random() - 0.5) * size, z + (Math.random() - 0.5) * size);
      const a = Math.random() * Math.PI * 2;
      const up = 0.3 + Math.random();
      const s = spd * (0.4 + Math.random());
      d.v.set(Math.cos(a) * s, up * s * 0.8, Math.sin(a) * s);
      d.av.set((Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9);
      d.q.identity();
      d.life = 4.5 + Math.random() * 3;
      d.scale = 1;
      const sz = size * (0.12 + Math.random() * 0.3);
      // mix chunky blocks with long rebar-ish shards
      const shard = Math.random() < 0.22;
      if (shard) d.size.set(sz * 0.3, sz * (0.3 + Math.random() * 0.4), sz * (2.2 + Math.random() * 2));
      else d.size.set(sz, sz * (0.5 + Math.random()), sz * (0.7 + Math.random() * 0.7));
      d.col.copy(color ?? _col.setHex(0x9a9aa4));
      this.debrisMesh.setColorAt(idx, d.col);
    }
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
  }

  /** knock a single slab loose; everything above it loses support and pancakes down */
  private breakSlab(idx: number, fx: FX, ix: number, iy: number, iz: number, power: number): void {
    const s = this.slabs[idx];
    if (!s.alive || s.falling) return;
    s.falling = true;
    s.pending = 0;
    s.rest = 7 + Math.random() * 4;
    const dx = s.p.x - ix, dz = s.p.z - iz;
    const l = Math.hypot(dx, dz) || 1;
    s.v.set(
      (dx / l) * power * (0.5 + Math.random() * 0.7) + (Math.random() - 0.5) * 6,
      6 + Math.random() * power * 0.55,
      (dz / l) * power * (0.5 + Math.random() * 0.7) + (Math.random() - 0.5) * 6,
    );
    s.av.set((Math.random() - 0.5) * 2.6, (Math.random() - 0.5) * 2.2, (Math.random() - 0.5) * 2.6);

    const b = this.buildings[s.b];

    // ---- progressive collapse ----
    // Floors above only lose support when the core is already compromised:
    // either the base floors are gone, or the frame is critically damaged.
    const baseGone = s.idx <= 1;
    const critical = b.hp < b.maxHp * 0.42;
    let above = 0;
    if (baseGone || critical) {
      for (const j of b.slabs) {
        const u = this.slabs[j];
        if (!u.alive || u.falling || u.pending > 0) continue;
        if (u.idx > s.idx) {
          above++;
          // staggered pancake — lower floors go first
          u.pending = 0.075 * above + Math.random() * 0.05;
        }
      }
    }
    b.top = this.computeTop(b);
    if (above > 0 && b.alive) {
      b.hp = 0;
      b.alive = false;
      this.demolished++;
      b.rebuildT = REBUILD_SECONDS;
      this.collapseFx(b, s.p.x, s.p.y, s.p.z, fx);
    }

    // ---- fracture debris + dust + glass ----
    const big = Math.max(s.s.x, s.s.z);
    this.spawnDebris(s.p.x, s.p.y, s.p.z, 8, 17, big * 0.85, b.tint);
    fx.smoke(s.p.x, s.p.y, s.p.z, 11, 10, big * 0.4, 0x9a8f9c, 2.6);
    fx.spark(s.p.x, s.p.y, s.p.z, 0xbfe6ff, 20, 19, 0.3, 0.7, -14, 1);
    fx.spark(s.p.x, s.p.y, s.p.z, 0xffd9a0, 8, 12, 0.35, 0.45, -10, 1);
    void iy;
  }

  /** the big cinematic moment when a tower gives way */
  private collapseFx(b: Building, px: number, py: number, pz: number, fx: FX): void {
    fx.ring(b.x, 1.2, b.z, 0xffd2a0, b.w * 5.0, 0.95, true, 2.2);
    fx.ring(b.x, 1.2, b.z, 0xffffff, b.w * 2.8, 0.6, true, 1.3);
    fx.flash(px, py, pz, 0xffb070, b.w * 0.9, 0.3);
    // dust skirt punched out at street level
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const rr = b.w * (0.45 + Math.random() * 0.8);
      fx.smoke(b.x + Math.cos(a) * rr, 2 + Math.random() * 12, b.z + Math.sin(a) * rr,
        13, 14, 8.5, 0xa2969c, 4.8);
    }
    fx.smoke(b.x, b.h * 0.45, b.z, 20, 10, 9, 0x9c9098, 4.2);
    fx.spark(b.x, py, b.z, 0xffc978, 30, 26, 0.7, 1.0, -22, 1);
    // fires licking through the rubble pile
    const nf = 2 + (Math.random() * 3 | 0);
    for (let i = 0; i < nf; i++) {
      const a = Math.random() * Math.PI * 2;
      const rr = b.w * (0.2 + Math.random() * 0.5);
      this.addFire(b.x + Math.cos(a) * rr, 1.5 + Math.random() * 3, b.z + Math.sin(a) * rr,
        14 + Math.random() * 10, 0.7 + Math.random() * 0.6);
    }
  }

  /** register a lingering fire in the wreckage */
  addFire(x: number, y: number, z: number, life: number, intensity: number): void {
    if (this.fires.length >= 16) this.fires.shift();
    this.fires.push({ p: new THREE.Vector3(x, y, z), life, intensity });
  }

  private computeTop(b: Building): number {
    let top = 0;
    for (const i of b.slabs) {
      const s = this.slabs[i];
      if (s.alive && !s.falling) top = Math.max(top, s.p.y + s.s.y / 2);
    }
    return top;
  }

  /** damage a building at a point; chips slabs off and may trigger a full collapse */
  damage(b: Building, dmg: number, point: THREE.Vector3, fx: FX, power = 26): boolean {
    if (!b.alive) return false;
    b.hp -= dmg;

    // scorch + structural soot: the facade darkens as the frame fails
    const wear = 0.5 + 0.5 * Math.max(0, b.hp) / b.maxHp;
    _col.copy(b.tint).multiplyScalar(wear);
    for (const i of b.slabs) {
      const s = this.slabs[i];
      if (s.alive && !s.falling) this.slabMeshes[s.mi].setColorAt(s.slot, _col);
    }
    for (const mesh of this.slabMeshes) {
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }

    // concrete chips + a sheet of glass bursting out of the impact face
    fx.spark(point.x, point.y, point.z, 0xffd9a0, 10, 14, 0.3, 0.45, -18, 1);
    fx.spark(point.x, point.y, point.z, 0xbfe6ff, 12, 17, 0.28, 0.6, -14, 1);
    fx.smoke(point.x, point.y, point.z, 5, 6, 2.2, 0xa99c9c, 1.6);
    this.spawnDebris(point.x, point.y, point.z, 3, 13, 3, b.tint);

    if (b.hp <= 0) {
      this.collapse(b, point, fx);
      return true;
    }

    // chip the slab nearest the impact height (top-down crumble)
    let best = -1;
    let bestD = Infinity;
    for (const i of b.slabs) {
      const s = this.slabs[i];
      if (!s.alive || s.falling) continue;
      const d = Math.abs(s.p.y - point.y);
      if (d < bestD) { bestD = d; best = i; }
    }
    // only heavy blows shear a whole floor off; light fire just wears the tower down
    if (best >= 0 && dmg >= 30) {
      this.breakSlab(best, fx, point.x, point.y, point.z, power);
      this.slabDirty = true;
    }
    return false;
  }

  /** total structural failure — everything falls */
  collapse(b: Building, point: THREE.Vector3, fx: FX): void {
    if (!b.alive) return;
    b.alive = false;
    b.hp = 0;
    this.demolished++;
    b.rebuildT = REBUILD_SECONDS;

    for (const i of b.slabs) {
      const s = this.slabs[i];
      if (!s.alive || s.falling) continue;
      // pancake: low floors blow out first, upper floors follow
      s.pending = s.idx * 0.055 + Math.random() * 0.05;
      s.rest = 8 + Math.random() * 5;
      const dx = s.p.x - point.x, dz = s.p.z - point.z;
      const l = Math.hypot(dx, dz) || 1;
      const hK = s.p.y / Math.max(1, b.h);
      s.v.set(
        (dx / l) * (7 + Math.random() * 16) + (Math.random() - 0.5) * 10,
        4 + hK * 17 + Math.random() * 9,
        (dz / l) * (7 + Math.random() * 16) + (Math.random() - 0.5) * 10,
      );
      s.av.set((Math.random() - 0.5) * 3, (Math.random() - 0.5) * 2.4, (Math.random() - 0.5) * 3);
      // lean away from the killing blow while the frame groans
      s.leanX = (dz / l) * 0.55;
      s.leanZ = -(dx / l) * 0.55;
    }
    for (const i of b.props) {
      const p = this.props[i];
      if (!p.alive) continue;
      p.alive = false;
      this.spawnDebris(p.p.x, p.p.y, p.p.z, 4, 20, p.s.x * 1.4, b.tint);
    }
    b.top = 0;

    // spectacular collapse fx
    this.collapseFx(b, point.x, Math.min(point.y, b.h), point.z, fx);
    this.spawnDebris(b.x, b.h * 0.4, b.z, 26, 26, b.w * 0.85, b.tint);
    this.slabDirty = true;
  }

  /** area blast: damages / levels everything within radius */
  blast(center: THREE.Vector3, radius: number, dmg: number, fx: FX): number {
    let destroyed = 0;
    const tmp: Building[] = [];
    // scan a wider neighbourhood for big blasts
    const reach = Math.ceil(radius / CELL) + 1;
    const gx = Math.round(center.x / CELL);
    const gz = Math.round(center.z / CELL);
    const seen = new Set<number>();
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        const arr = this.cellMap.get((gx + i + 64) * 1000 + (gz + j + 64));
        if (!arr) continue;
        for (const id of arr) {
          if (seen.has(id)) continue;
          seen.add(id);
          const b = this.buildings[id];
          if (b.alive) tmp.push(b);
        }
      }
    }
    for (const b of tmp) {
      const dx = b.x - center.x, dz = b.z - center.z;
      const d = Math.hypot(dx, dz);
      if (d > radius + b.w * 0.5) continue;
      const falloff = 1 - Math.min(1, d / (radius + b.w * 0.5));
      _v.set(b.x, Math.min(b.top, center.y), b.z);
      if (this.damage(b, dmg * (0.45 + falloff), _v, fx, 34 * falloff + 8)) destroyed++;
    }
    // scorch the blast zone
    if (radius > 24) {
      this.addFire(center.x + (Math.random() - 0.5) * radius * 0.5, 1.4, center.z + (Math.random() - 0.5) * radius * 0.5,
        10 + Math.random() * 8, 0.8);
    }
    return destroyed;
  }

  /** carve a tunnel through whatever the hero smashes into */
  /**
   * LOCALIZED impact destruction: only the slabs actually touched by the
   * impact volume shatter — a fist-sized crater, not a whole-building hit.
   * The building only comes down when structural integrity actually fails
   * (too many floors lost / core floors gone / hp depleted) — then the
   * existing pancake-collapse physics takes over.
   * Returns the number of slabs destroyed.
   */
  gouge(point: THREE.Vector3, radius: number, fx: FX, power = 24, maxSlabs = 5): number {
    const tmp = this.scratchC;
    this.nearby(point.x, point.z, tmp);
    let destroyed = 0;
    for (const b of tmp) {
      if (!b.alive) continue;
      const total = b.slabs.length;
      let broke = 0;
      for (const i of b.slabs) {
        if (destroyed + broke >= maxSlabs) break;
        const s = this.slabs[i];
        if (!s.alive || s.falling) continue;
        const dx = Math.abs(s.p.x - point.x) - s.s.x / 2;
        const dy = Math.abs(s.p.y - point.y) - s.s.y / 2;
        const dz = Math.abs(s.p.z - point.z) - s.s.z / 2;
        const d = Math.hypot(Math.max(0, dx), Math.max(0, dy), Math.max(0, dz));
        if (d < radius) {
          this.breakSlab(i, fx, point.x, point.y, point.z, power);
          broke++;
        }
      }
      if (broke > 0) {
        destroyed += broke;
        // structural cost proportional to how much of the frame was lost
        b.hp -= (broke / total) * b.maxHp * 1.25;
        b.top = this.computeTop(b);
        this.slabDirty = true;
        // material blasted out of the exact contact point
        fx.spark(point.x, point.y, point.z, 0xffd9a0, 14, 18, 0.4, 0.35, -16, 0.8);
        fx.spark(point.x, point.y, point.z, 0xbfe6ff, 10, 20, 0.24, 0.5, -12, 1);
        fx.chunk(point.x, point.y, point.z, 0xb9b2a6, 6, 14, 0.8, 1.4);
        fx.smoke(point.x, point.y, point.z, 4, 5, 2.4, 0xa99c9c, 1.6);
        // integrity check: did the frame lose too much?
        let alive = 0, baseAlive = 0;
        for (const i of b.slabs) {
          const s = this.slabs[i];
          if (!s.alive || s.falling) continue;
          alive++;
          if (s.idx <= 1) baseAlive++;
        }
        const lostFrac = 1 - alive / total;
        const baseGone = b.slabs.length > 3 && baseAlive === 0;
        if (b.hp <= 0 || lostFrac > 0.42 || baseGone) {
          this.collapse(b, point, fx);
        }
      }
    }
    return destroyed;
  }

  smashThrough(p: THREE.Vector3, radius: number, fx: FX, power: number): number {
    let hits = 0;
    const tmp = this.scratchC;
    this.nearby(p.x, p.z, tmp);
    for (const b of tmp) {
      if (!b.alive) continue;
      for (const i of b.slabs) {
        const s = this.slabs[i];
        if (!s.alive || s.falling) continue;
        const dx = Math.abs(s.p.x - p.x) - s.s.x / 2;
        const dy = Math.abs(s.p.y - p.y) - s.s.y / 2;
        const dz = Math.abs(s.p.z - p.z) - s.s.z / 2;
        const d = Math.hypot(Math.max(0, dx), Math.max(0, dy), Math.max(0, dz));
        if (d < radius) {
          this.breakSlab(i, fx, p.x, p.y, p.z, power);
          hits++;
        }
      }
      if (hits > 0) {
        b.hp -= 55;
        b.top = this.computeTop(b);
        if (b.hp <= 0 || b.top <= 0.5) {
          this.collapse(b, p, fx);
        }
        this.slabDirty = true;
        break;
      }
    }
    return hits;
  }

  /* ---------- simulation ---------- */

  update(dt: number, fx: FX): void {
    let moved = false;

    // slabs that lost support: groan, sag, then let go
    for (let i = 0; i < this.slabs.length; i++) {
      const s = this.slabs[i];
      if (s.pending <= 0 || !s.alive || s.falling) continue;
      moved = true;
      s.pending -= dt;
      s.sag = Math.min(1, s.sag + dt * 3.2);
      // shudder + settle downward, tilting as the frame fails
      s.p.x = s.p0.x + (Math.random() - 0.5) * 0.22 * s.sag;
      s.p.z = s.p0.z + (Math.random() - 0.5) * 0.22 * s.sag;
      s.p.y = s.p0.y - s.sag * 0.5 - s.sag * s.sag * 0.4;
      _e.set(s.leanX * s.sag * s.sag * 0.16, 0, s.leanZ * s.sag * s.sag * 0.16);
      s.q.setFromEuler(_e);
      if (s.pending <= 0) {
        s.falling = true;
        s.pending = 0;
        if (s.rest <= 0) s.rest = 7 + Math.random() * 4;
        const b = this.buildings[s.b];
        b.top = this.computeTop(b);
        const big = Math.max(s.s.x, s.s.z);
        this.spawnDebris(s.p.x, s.p.y, s.p.z, 5, 14, big * 0.7, b.tint);
        fx.smoke(s.p.x, s.p.y, s.p.z, 7, 9, big * 0.36, 0x9a8f9c, 2.4);
        fx.spark(s.p.x, s.p.y, s.p.z, 0xbfe6ff, 12, 16, 0.28, 0.6, -14, 1);
      }
    }

    // falling slabs
    for (let i = 0; i < this.slabs.length; i++) {
      const s = this.slabs[i];
      if (!s.falling || !s.alive) continue;
      moved = true;
      s.v.y += GRAV * dt;
      s.p.addScaledVector(s.v, dt);

      // spin
      if (s.av.lengthSq() > 1e-5) {
        _e.set(s.av.x * dt, s.av.y * dt, s.av.z * dt);
        _q.setFromEuler(_e);
        s.q.premultiply(_q);
      }

      const floor = s.s.y / 2;
      if (s.p.y <= floor) {
        s.p.y = floor;
        if (s.v.y < -14) {
          // slab hits the street: fractures apart, dust wave, shrapnel, glass
          const b = this.buildings[s.b];
          const big = Math.max(s.s.x, s.s.z);
          const hard = s.v.y < -38;
          fx.smoke(s.p.x, 1.5, s.p.z, 12, 13, big * 0.5, 0xa89ca0, 3.4);
          fx.ring(s.p.x, 0.7, s.p.z, 0xd9c2a8, big * 2.8, 0.6, true, 1.2);
          fx.spark(s.p.x, 1.2, s.p.z, 0xffd0a0, 10, 15, 0.35, 0.4, -18, 0.35);
          fx.spark(s.p.x, 1.2, s.p.z, 0xbfe6ff, hard ? 18 : 8, 16, 0.26, 0.55, -12, 1);
          this.spawnDebris(s.p.x, 2, s.p.z, hard ? 9 : 6, 13, big * 0.55, b.tint);
          if (hard && Math.random() < 0.3) {
            this.addFire(s.p.x + (Math.random() - 0.5) * big, 1.2, s.p.z + (Math.random() - 0.5) * big,
              8 + Math.random() * 6, 0.5);
          }
        }
        s.v.y = -s.v.y * 0.22;
        s.v.x *= 0.62;
        s.v.z *= 0.62;
        s.av.multiplyScalar(0.5);
        if (Math.abs(s.v.y) < 2.5) {
          s.v.y = 0;
          s.av.multiplyScalar(0.2);
          // settle flat-ish
          s.q.slerp(_q.identity(), Math.min(1, dt * 3));
        }
      }

      s.rest -= dt;
      if (s.rest <= 0) {
        s.scale -= dt * 0.55;
        if (s.scale <= 0.02) {
          s.alive = false;
          s.falling = false;
          s.scale = 1;
        }
      }
    }

    // ---- automatic reconstruction: 20s after a tower falls it rises again ----
    this.beamFor.clear();
    for (const b of this.buildings) {
      if (b.alive && b.rebuildAnim <= 0) continue;

      if (!b.alive && b.rebuildT > 0) {
        b.rebuildT -= dt;
        if (b.rebuildT <= 0) {
          // rise back up
          b.rebuildAnim = 1.4;
          b.alive = true;
          b.hp = b.maxHp;
          b.top = b.h;
          for (const i of b.slabs) {
            const sl = this.slabs[i];
            sl.alive = true; sl.falling = false; sl.pending = 0; sl.sag = 0; sl.rest = 0;
            sl.p.copy(sl.p0);
            sl.q.identity();
            sl.v.set(0, 0, 0); sl.av.set(0, 0, 0);
            sl.scale = 0.02;
          }
          for (const i of b.props) this.props[i].alive = true;
          this.slabDirty = true;
          this.onRebuild?.(b);
        }
      } else if (b.rebuildAnim > 0) {
        b.rebuildAnim -= dt;
        const k = 1 - Math.max(0, b.rebuildAnim) / 1.4;
        const n = b.slabs.length;
        for (const i of b.slabs) {
          const sl = this.slabs[i];
          if (!sl.alive) continue;
          const order = sl.idx / n;               // 0 = bottom floor
          sl.scale = Math.min(1, Math.max(0.02, (k * 1.15 - order) * 4));
        }
        moved = true;
        if (b.rebuildAnim <= 0) {
          for (const i of b.slabs) this.slabs[i].scale = 1;
          b.rebuildAnim = 0;
        }
      }
    }

    // construction beams over rebuilding sites
    let beamIdx = 0;
    for (const b of this.buildings) {
      if (beamIdx >= this.beams.length) break;
      if (b.rebuildT > 0 || b.rebuildAnim > 0) {
        const beam = this.beams[beamIdx++];
        beam.visible = true;
        const pulse = 0.16 + 0.1 * Math.sin(performance.now() * 0.006 + b.id);
        (beam.material as THREE.MeshBasicMaterial).opacity = pulse;
        const rr = Math.max(b.w, b.d) * 0.62;
        beam.scale.set(rr, b.h + 8, rr);
        beam.position.set(b.x, (b.h + 8) / 2, b.z);
        beam.rotation.y += 0.04;
        this.beamFor.set(b.id, beam);
      }
    }
    for (let i = beamIdx; i < this.beams.length; i++) this.beams[i].visible = false;

    if (moved || this.slabDirty) {
      this.syncSlabs();
      if (this.slabDirty) this.syncProps();
      this.slabDirty = false;
    }

    // lingering fires feeding on the wreckage
    if (this.fires.length > 0) {
      for (let i = this.fires.length - 1; i >= 0; i--) {
        const f = this.fires[i];
        f.life -= dt;
        if (f.life <= 0) { this.fires.splice(i, 1); continue; }
        // roars at full strength, gutters out near the end
        const heat = Math.min(1, f.life / 3) * f.intensity;
        if (Math.random() < dt * (6 + heat * 12)) {
          fx.flame(f.p.x, f.p.y, f.p.z, 2, 1.1 + heat * 0.9, 2.4);
        }
      }
    }

    // debris
    let dMoved = false;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      const d = this.debris[i];
      if (!d.active) continue;
      dMoved = true;
      d.life -= dt;
      d.v.y += GRAV * dt;
      d.p.addScaledVector(d.v, dt);
      _e.set(d.av.x * dt, d.av.y * dt, d.av.z * dt);
      _q.setFromEuler(_e);
      d.q.premultiply(_q);
      const floor = d.size.y / 2;
      if (d.p.y <= floor) {
        d.p.y = floor;
        d.v.y = -d.v.y * 0.32;
        d.v.x *= 0.7;
        d.v.z *= 0.7;
        d.av.multiplyScalar(0.6);
      }
      if (d.life <= 0) {
        d.scale -= dt * 1.6;
        if (d.scale <= 0.02) {
          d.active = false;
          d.scale = 1;
          _m.makeScale(0, 0, 0);
          this.debrisMesh.setMatrixAt(i, _m);
          continue;
        }
      }
      _s.copy(d.size).multiplyScalar(d.scale);
      _m.compose(d.p, d.q, _s);
      this.debrisMesh.setMatrixAt(i, _m);
    }
    if (dMoved) this.debrisMesh.instanceMatrix.needsUpdate = true;
  }

  /* ---------- reset ---------- */

  reset(): void {
    this.demolished = 0;
    this.fires.length = 0;
    for (const b of this.buildings) {
      b.alive = true;
      b.hp = b.maxHp;
      b.top = b.h;
    }
    let si = 0;
    for (const b of this.buildings) {
      const n = b.slabs.length;
      for (let i = 0; i < n; i++) {
        const s = this.slabs[b.slabs[i]];
        s.alive = true;
        s.falling = false;
        s.pending = 0;
        s.sag = 0;
        s.rest = 0;
        s.scale = 1;
        s.leanX = 0;
        s.leanZ = 0;
        s.p.copy(s.p0);
        s.q.identity();
        s.v.set(0, 0, 0);
        s.av.set(0, 0, 0);
        this.slabMeshes[s.mi].setColorAt(s.slot, b.tint);
        si++;
      }
      for (const pi of b.props) this.props[pi].alive = true;
    }
    for (const mesh of this.slabMeshes) {
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    void si;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      const d = this.debris[i];
      d.active = false;
      d.scale = 1;
      _m.makeScale(0, 0, 0);
      this.debrisMesh.setMatrixAt(i, _m);
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    this.syncSlabs();
    this.syncProps();
  }

  dispose(): void {
    this.scene.remove(this.group);
  }
}
