/**
 * HERO — a real skinned humanoid.
 *
 * Skeleton + mocap locomotion (idle/walk/run) come from the professionally
 * rigged Mixamo skeleton, precompiled into heroRigData.ts (see
 * scripts/extract-hero-rig.mjs). The body is ONE continuous skinned mesh
 * lofted around anatomical cross-sections (no stacked primitives), with
 * computed weight painting. The sculpted head, articulated fingers, cape
 * and expressive face are attached to the real bones.
 *
 * Animation architecture (per frame, in order):
 *   mixer.update   → mocap locomotion (idle/walk/run)
 *   flight layer   → slerp bones toward flight/hover poses by fly weight
 *   overlays       → guard / hurt / cinematic stances
 *   action clips   → IK-driven punches, throws, claps, landings
 *   secondary      → look-at, fingers, blink, squash, cape, flutter
 */
import * as THREE from "three";
import { HERO_BONES, HERO_CLIPS, decodeF32, type MocapClip } from "./heroRigData";
import type { Palette } from "./character";

/* eslint-disable @typescript-eslint/no-explicit-any */
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/* ------------------------------------------------------------------ */
/* pose data — action clips authored over the real skeleton            */

/** one hand-authored keyframe of an action clip (all offsets in body space) */
interface ActKey {
  t: number;
  /** wrist targets in body space (meters, bind frame) — IK'd onto the arm */
  wl?: [number, number, number];
  wr?: [number, number, number];
  /** elbow pole hints (dir from shoulder, world-ish) */
  pl?: [number, number, number];
  pr?: [number, number, number];
  /** euler offsets (rad) applied on top of bind for these bones */
  rot?: Partial<Record<RotBone, [number, number, number]>>;
  /** finger curl 0..1 */
  curl?: number;
  /** author hint — sampling always uses smoothstep */
  ease?: "in" | "out" | "io";
}
type RotBone =
  | "hips" | "spine" | "spine1" | "spine2" | "neck" | "head"
  | "uplegL" | "legL" | "footL" | "uplegR" | "legR" | "footR";

interface ActClip { dur: number; keys: ActKey[]; }

/* punch / throw / clap / land set — same names the engine already plays */
const ACT_CLIPS: Record<string, ActClip> = {
  jabR: {
    dur: 0.34,
    keys: [
      { t: 0, wr: [0.22, 1.32, 0.32], wl: [0.1, 1.25, 0.24], rot: { spine1: [0, 0.18, 0] }, curl: 0.5 },
      { t: 0.38, wr: [0.18, 1.38, 0.48], wl: [0.12, 1.2, 0.18], rot: { spine1: [0.04, -0.14, 0], spine2: [0.03, -0.12, 0] }, curl: 1, ease: "out" },
      { t: 0.7, wr: [0.2, 1.36, 0.42], rot: { spine1: [0, 0.05, 0] }, curl: 0.9 },
      { t: 1, wr: [0.22, 1.32, 0.32], wl: [0.1, 1.25, 0.24], rot: {}, curl: 0.5 },
    ],
  } as ActClip,
  cross: {
    dur: 0.5,
    keys: [
      { t: 0, wr: [0.24, 1.3, 0.28], wl: [0.16, 1.34, 0.2], rot: { spine: [0, 0.3, 0], spine1: [0, 0.22, 0] }, curl: 0.6 },
      { t: 0.3, wr: [0.1, 1.36, 0.3], wl: [0.2, 1.36, 0.36], rot: { spine: [0.06, -0.34, 0], hips: [0, 0.16, 0] }, curl: 0.8, ease: "in" },
      { t: 0.42, wl: [0.14, 1.4, 0.5], pl: [0.5, -0.4, -0.2], rot: { spine: [0.08, -0.4, 0], spine2: [0.06, -0.18, 0], hips: [0, -0.12, 0] }, curl: 1, ease: "out" },
      { t: 0.62, wl: [0.16, 1.38, 0.42], rot: { spine: [0.04, -0.28, 0] }, curl: 1 },
      { t: 1, wl: [0.16, 1.34, 0.2], wr: [0.24, 1.3, 0.28], rot: {}, curl: 0.6 },
    ],
  },
  crossL: {
    dur: 0.5,
    keys: [
      { t: 0, wl: [-0.24, 1.3, 0.28], wr: [-0.16, 1.34, 0.2], rot: { spine: [0, -0.3, 0], spine1: [0, -0.22, 0] }, curl: 0.6 },
      { t: 0.3, wl: [-0.1, 1.36, 0.3], wr: [-0.2, 1.36, 0.44], rot: { spine: [0.06, 0.34, 0], hips: [0, -0.16, 0] }, curl: 0.8, ease: "in" },
      { t: 0.42, wr: [-0.14, 1.4, 0.5], pr: [0.5, -0.4, -0.2], rot: { spine: [0.08, 0.4, 0], spine2: [0.06, 0.18, 0], hips: [0, 0.12, 0] }, curl: 1, ease: "out" },
      { t: 0.62, wr: [-0.16, 1.38, 0.42], rot: { spine: [0.04, 0.28, 0] }, curl: 1 },
      { t: 1, wr: [-0.16, 1.34, 0.2], wl: [-0.24, 1.3, 0.28], rot: {}, curl: 0.6 },
    ],
  },
  uppercutR: {
    dur: 0.55,
    keys: [
      { t: 0, wr: [0.24, 1.18, 0.3], rot: { spine: [0.12, 0.2, 0] }, curl: 0.5 },
      { t: 0.35, wr: [0.2, 1.06, 0.4], rot: { spine: [0.22, 0.28, 0], hips: [0.1, 0.1, 0] }, curl: 0.9, ease: "in" },
      { t: 0.5, wr: [0.16, 1.58, 0.34], pr: [0.6, 0.2, -0.4], rot: { spine: [-0.14, -0.15, 0], spine2: [-0.12, -0.1, 0], hips: [-0.06, -0.08, 0] }, curl: 1, ease: "out" },
      { t: 0.72, wr: [0.2, 1.55, 0.46], rot: { spine: [-0.08, -0.08, 0] }, curl: 1 },
      { t: 1, wr: [0.24, 1.18, 0.3], rot: {}, curl: 0.5 },
    ],
  },
  flurryR: {
    dur: 0.5,
    keys: [
      { t: 0, wr: [0.22, 1.34, 0.34], wl: [0.1, 1.26, 0.26], rot: { spine: [0, 0.14, 0] }, curl: 0.8 },
      { t: 0.25, wr: [0.18, 1.4, 0.44], rot: { spine1: [0.02, -0.1, 0] }, curl: 1, ease: "out" },
      { t: 0.45, wr: [0.22, 1.32, 0.3], rot: { spine1: [0, 0.12, 0] }, curl: 0.9, ease: "io" },
      { t: 0.68, wr: [0.18, 1.42, 0.68], rot: { spine1: [0.02, -0.12, 0] }, curl: 1, ease: "out" },
      { t: 1, wr: [0.22, 1.34, 0.34], wl: [0.1, 1.26, 0.26], rot: {}, curl: 0.8 },
    ],
  },
  flurryL: {
    dur: 0.5,
    keys: [
      { t: 0, wl: [-0.22, 1.34, 0.34], wr: [-0.1, 1.26, 0.26], rot: { spine: [0, -0.14, 0] }, curl: 0.8 },
      { t: 0.25, wl: [-0.18, 1.4, 0.66], rot: { spine1: [0.02, 0.1, 0] }, curl: 1, ease: "out" },
      { t: 0.45, wl: [-0.22, 1.32, 0.3], rot: { spine1: [0, -0.12, 0] }, curl: 0.9, ease: "io" },
      { t: 0.68, wl: [-0.18, 1.42, 0.68], rot: { spine1: [0.02, 0.12, 0] }, curl: 1, ease: "out" },
      { t: 1, wl: [-0.22, 1.34, 0.34], wr: [-0.1, 1.26, 0.26], rot: {}, curl: 0.8 },
    ],
  },
  blastFire: {
    dur: 0.55,
    keys: [
      { t: 0, wr: [0.2, 1.3, 0.3], wl: [-0.2, 1.3, 0.3], rot: { spine: [0, 0.12, 0] }, curl: 0.7 },
      { t: 0.4, wr: [0.12, 1.42, 0.72], wl: [-0.12, 1.4, 0.6], rot: { spine: [-0.06, 0.05, 0], spine2: [-0.05, 0.04, 0] }, curl: 0.15, ease: "out" },
      { t: 0.7, wr: [0.12, 1.42, 0.44], rot: { spine: [-0.04, 0.04, 0] }, curl: 0.2 },
      { t: 1, wr: [0.2, 1.3, 0.3], wl: [-0.2, 1.3, 0.3], rot: {}, curl: 0.7 },
    ],
  },
  grabSnatch: {
    dur: 0.4,
    keys: [
      { t: 0, wr: [0.22, 1.34, 0.2], wl: [-0.22, 1.34, 0.2], curl: 0.3 },
      { t: 0.45, wr: [0.16, 1.4, 0.46], wl: [-0.16, 1.4, 0.74], rot: { spine: [0.1, 0, 0] }, curl: 0.1, ease: "out" },
      { t: 1, wr: [0.18, 1.36, 0.6], wl: [-0.18, 1.36, 0.6], curl: 0.9, ease: "io" },
    ],
  },
  clapHit: {
    dur: 0.34,
    keys: [
      { t: 0, wr: [0.3, 1.38, 0.12], wl: [-0.3, 1.38, 0.12], rot: { spine: [0, 0.2, 0] }, curl: 0.2 },
      { t: 0.42, wr: [0.08, 1.42, 0.36], wl: [-0.08, 1.42, 0.36], rot: { spine: [0.06, 0, 0] }, curl: 0.05, ease: "out" },
      { t: 1, wr: [0.16, 1.38, 0.4], wl: [-0.16, 1.38, 0.4], rot: { spine: [0.02, 0, 0] }, curl: 0.2, ease: "io" },
    ],
  },
  throwHit: {
    dur: 0.45,
    keys: [
      { t: 0, wr: [0.24, 1.5, -0.1], wl: [-0.2, 1.32, 0.26], rot: { spine: [0, 0.34, 0], spine2: [0, 0.2, 0] }, curl: 0.9 },
      { t: 0.38, wr: [0.2, 1.44, -0.16], rot: { spine: [0.1, 0.42, 0] }, curl: 0.9, ease: "in" },
      { t: 0.52, wr: [0.14, 1.42, 0.46], pr: [0.4, 0.3, -0.3], rot: { spine: [0.14, -0.36, 0], hips: [0, -0.14, 0] }, curl: 0.1, ease: "out" },
      { t: 1, wr: [0.22, 1.34, 0.3], rot: {}, curl: 0.6, ease: "io" },
    ],
  },
  land: {
    dur: 0.5,
    keys: [
      { t: 0, rot: { uplegL: [0.9, 0, 0], legL: [1.5, 0, 0], footL: [-0.7, 0, 0], uplegR: [0.9, 0, 0], legR: [1.5, 0, 0], footR: [-0.7, 0, 0], spine: [0.3, 0, 0], spine1: [0.12, 0, 0] }, wl: [0.3, 0.9, 0.34], wr: [-0.3, 0.9, 0.34], curl: 0.8 },
      { t: 0.55, rot: { uplegL: [0.55, 0, 0], legL: [0.95, 0, 0], footL: [-0.4, 0, 0], uplegR: [0.55, 0, 0], legR: [0.95, 0, 0], footR: [-0.4, 0, 0], spine: [0.16, 0, 0] }, wl: [0.26, 1.05, 0.3], wr: [-0.26, 1.05, 0.3], curl: 0.6, ease: "io" },
      { t: 1, rot: {}, wl: [0.1, 1.2, 0.26], wr: [-0.1, 1.2, 0.26], curl: 0.3, ease: "io" },
    ],
  },
  slamLand: {
    dur: 0.55,
    keys: [
      { t: 0, rot: { uplegL: [1.15, 0, 0.12], legL: [1.9, 0, 0], footL: [-0.9, 0, 0], uplegR: [1.15, 0, -0.12], legR: [1.9, 0, 0], footR: [-0.9, 0, 0], spine: [0.5, 0, 0], spine1: [0.2, 0, 0], neck: [0.3, 0, 0] }, wl: [0.34, 0.72, 0.4], wr: [-0.34, 0.72, 0.4], curl: 1 },
      { t: 0.6, rot: { uplegL: [0.6, 0, 0], legL: [1.1, 0, 0], uplegR: [0.6, 0, 0], legR: [1.1, 0, 0], spine: [0.22, 0, 0] }, wl: [0.24, 1.0, 0.34], wr: [-0.24, 1.0, 0.34], curl: 0.8, ease: "io" },
      { t: 1, rot: {}, wl: [0.1, 1.2, 0.26], wr: [-0.1, 1.2, 0.26], curl: 0.4, ease: "io" },
    ],
  },
};

/* ------------------------------------------------------------------ */
/* suit texture atlas                                                  */

function suitTextures(pal: Palette): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const S = 1024;
  const cv = document.createElement("canvas");
  cv.width = cv.height = S;
  const g = cv.getContext("2d")!;
  const bc = document.createElement("canvas");
  bc.width = bc.height = S;
  const bg = bc.getContext("2d")!;

  const suit = new THREE.Color(pal.suit);
  const suitDark = new THREE.Color(pal.suitDark);
  const accent = new THREE.Color(pal.accent);
  const accentDark = new THREE.Color(pal.accentDark);
  const hex = (c: THREE.Color, k = 1) => "#" + c.clone().multiplyScalar(k).getHexString();

  // canvas Y: 0 top → maps v=1. helper: y(v) = (1-v)*S, u(x) = u*S
  const Y = (v: number) => (1 - v) * S;
  const X = (u: number) => u * S;

  /* ---- base: deep blue fabric over torso/arms/legs islands ---- */
  g.fillStyle = hex(suit, 0.92);
  g.fillRect(0, 0, S, S);
  bg.fillStyle = "#808080"; // bump: neutral
  bg.fillRect(0, 0, S, S);

  // weave micro-texture across everything
  bg.globalAlpha = 0.16;
  for (let y = 0; y < S; y += 3) {
    bg.fillStyle = y % 6 === 0 ? "#a0a0a0" : "#606060";
    bg.fillRect(0, y, S, 1);
  }
  for (let x = 0; x < S; x += 3) {
    bg.fillStyle = x % 6 === 0 ? "#9a9a9a" : "#6a6a6a";
    bg.fillRect(x, 0, 1, S);
  }
  bg.globalAlpha = 1;

  /* ================= TORSO island: u 0..0.49, v .04 hips → .96 neck, front at u .25 ==== */
  const T = { u0: 0.0, u1: 0.49, front: 0.245 };
  // side shading (darker flanks)
  const shadeTorso = () => {
    const grad = g.createLinearGradient(X(T.u0), 0, X(T.u1), 0);
    grad.addColorStop(0, hex(suitDark, 0.85));
    grad.addColorStop(0.18, hex(suit, 0.95));
    grad.addColorStop(0.5, hex(suit, 1.08));
    grad.addColorStop(0.82, hex(suit, 0.95));
    grad.addColorStop(1, hex(suitDark, 0.85));
    g.fillStyle = grad;
    g.fillRect(X(T.u0), Y(0.99), X(T.u1 - T.u0), Y(0.0) - Y(0.99));
  };
  shadeTorso();

  // pectoral plates — two rounded masses with a sternum crease
  const pec = (u: number) => {
    g.save();
    g.translate(X(T.front + u), Y(0.60));
    const rg = g.createRadialGradient(0, 0, 6, 0, 0, 52);
    rg.addColorStop(0, hex(suit, 1.18));
    rg.addColorStop(0.75, hex(suit, 0.98));
    rg.addColorStop(1, hex(suitDark, 0.9));
    g.fillStyle = rg;
    g.beginPath();
    g.ellipse(0, 0, 44, 34, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  };
  pec(-0.062);
  pec(0.062);
  // sternum + under-pec crease
  bg.strokeStyle = "#303030";
  bg.lineWidth = 5;
  bg.beginPath();
  bg.moveTo(X(T.front), Y(0.70));
  bg.lineTo(X(T.front), Y(0.50));
  bg.stroke();
  bg.beginPath();
  bg.arc(X(T.front - 0.058), Y(0.50), 46, 0.2, 1.2);
  bg.stroke();
  bg.beginPath();
  bg.arc(X(T.front + 0.058), Y(0.50), 46, Math.PI + 1.2, Math.PI + 2.9);
  bg.stroke();

  // abdominal armor — 3 rows × 2 columns
  for (let row = 0; row < 3; row++) {
    for (const sx of [-1, 1]) {
      const cx = X(T.front + sx * 0.032);
      const cy = Y(0.44 - row * 0.07);
      g.fillStyle = hex(suit, row === 0 ? 1.08 : 1.02);
      g.beginPath();
      g.ellipse(cx, cy, 24, 16, 0, 0, Math.PI * 2);
      g.fill();
      bg.strokeStyle = "#383838";
      bg.lineWidth = 3;
      bg.beginPath();
      g.ellipse(cx, cy, 24, 16, 0, 0, Math.PI * 2);
      bg.stroke();
    }
  }
  // obliques: diagonal shading strokes
  g.globalAlpha = 0.35;
  for (const sx of [-1, 1]) {
    g.strokeStyle = hex(suitDark, 0.9);
    g.lineWidth = 7;
    for (let i = 0; i < 3; i++) {
      g.beginPath();
      g.moveTo(X(T.front + sx * (0.085 + i * 0.028)), Y(0.47));
      g.lineTo(X(T.front + sx * (0.115 + i * 0.03)), Y(0.3));
      g.stroke();
    }
  }
  g.globalAlpha = 1;

  /* ---- gold zones ---- */
  const gold = (u0: number, v0: number, u1: number, v1: number, c = accent) => {
    g.fillStyle = hex(c, 1.02);
    g.fillRect(X(u0), Y(v1), X(u1) - X(u0), Y(v0) - Y(v1));
    // brushed metal streaks on the bump map
    bg.save();
    bg.fillStyle = "#b8b8b8";
    bg.fillRect(X(u0), Y(v1), X(u1) - X(u0), Y(v0) - Y(v1));
    bg.globalAlpha = 0.35;
    for (let y = Y(v1); y < Y(v0); y += 4) {
      bg.fillStyle = y % 8 === 0 ? "#d0d0d0" : "#989898";
      bg.fillRect(X(u0), y, X(u1) - X(u0), 2);
    }
    bg.restore();
  };
  // belt
  gold(T.u0, 0.13, T.u1, 0.185);
  g.fillStyle = hex(accentDark, 1);
  for (let i = 0; i < 6; i++) {
    g.fillRect(X(T.u0 + 0.03 + i * 0.075), Y(0.178), 8, Y(0.138) - Y(0.178));
  }
  // buckle
  g.fillStyle = hex(accent, 1.25);
  g.fillRect(X(T.front) - 13, Y(0.178), 26, Y(0.14) - Y(0.178));

  // collar / high V trim
  gold(T.u0, 0.9, T.u1, 0.965, accent);
  g.strokeStyle = hex(accentDark, 1.05);
  g.lineWidth = 6;
  g.beginPath();
  g.moveTo(X(T.front - 0.075), Y(0.95));
  g.lineTo(X(T.front), Y(0.78));
  g.lineTo(X(T.front + 0.075), Y(0.95));
  g.stroke();

  /* ---- chest emblem: original "sentinel starburst" ---- */
  (() => {
    const cx = X(T.front);
    const cy = Y(0.72);
    g.save();
    g.translate(cx, cy);
    g.rotate(Math.PI / 8);
    // 8-point star
    g.fillStyle = hex(accent, 1.12);
    g.beginPath();
    for (let i = 0; i < 16; i++) {
      const r = i % 2 === 0 ? 34 : 13;
      const a = (i / 16) * Math.PI * 2;
      const x = Math.cos(a) * r, y = Math.sin(a) * r;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
    g.fill();
    // comet trail wings
    g.fillStyle = hex(accentDark, 1.1);
    for (const sx of [-1, 1]) {
      g.beginPath();
      g.moveTo(sx * 8, -6);
      g.lineTo(sx * 44, -16);
      g.lineTo(sx * 44, 4);
      g.lineTo(sx * 8, 10);
      g.closePath();
      g.fill();
    }
    // center gem
    g.fillStyle = hex(accent, 1.35);
    g.beginPath();
    g.arc(0, 0, 9, 0, Math.PI * 2);
    g.fill();
    g.restore();
    // emboss on bump
    bg.save();
    bg.translate(cx, cy);
    bg.rotate(Math.PI / 8);
    bg.fillStyle = "#c8c8c8";
    bg.beginPath();
    for (let i = 0; i < 16; i++) {
      const r = i % 2 === 0 ? 34 : 13;
      const a = (i / 16) * Math.PI * 2;
      const x = Math.cos(a) * r, y = Math.sin(a) * r;
      if (i === 0) bg.moveTo(x, y); else bg.lineTo(x, y);
    }
    bg.closePath();
    bg.fill();
    bg.restore();
  })();

  /* ================= ARMS island: u .51..0.70, v .95 shoulder → .05 wrist ==== */
  const A = { u0: 0.51, u1: 0.70 };
  {
    const grad = g.createLinearGradient(X(A.u0), 0, X(A.u1), 0);
    grad.addColorStop(0, hex(suitDark, 0.8));
    grad.addColorStop(0.5, hex(suit, 1.06));
    grad.addColorStop(1, hex(suitDark, 0.8));
    g.fillStyle = grad;
    g.fillRect(X(A.u0), Y(0.99), X(A.u1 - A.u0), Y(0) - Y(0.99));
    // bicep highlight
    g.fillStyle = hex(suit, 1.16);
    g.globalAlpha = 0.8;
    g.beginPath();
    g.ellipse(X((A.u0 + A.u1) / 2), Y(0.62), 30, 52, 0, 0, Math.PI * 2);
    g.fill();
    g.globalAlpha = 1;
    // bicep crease
    bg.strokeStyle = "#404040";
    bg.lineWidth = 4;
    bg.beginPath();
    bg.moveTo(X((A.u0 + A.u1) / 2 - 18), Y(0.55));
    bg.quadraticCurveTo(X((A.u0 + A.u1) / 2), Y(0.48), X((A.u0 + A.u1) / 2 + 18), Y(0.55));
    bg.stroke();
    // shoulder epaulette (gold)
    gold(A.u0, 0.86, A.u1, 0.97);
    // gauntlet (gold) with trim + knuckle ridge
    gold(A.u0, 0.06, A.u1, 0.3);
    g.fillStyle = hex(accentDark, 1.05);
    g.fillRect(X(A.u0), Y(0.315), X(A.u1) - X(A.u0), 8);
    g.fillStyle = hex(accentDark, 1.1);
    for (let i = 0; i < 4; i++) {
      g.fillRect(X(A.u0 + 0.025 + i * 0.04), Y(0.1), 10, 16);
    }
  }

  /* ================= LEGS + BOOTS island: u .72..0.95, v .95 hip → .05 ankle ==== */
  const L = { u0: 0.72, u1: 0.95 };
  {
    const grad = g.createLinearGradient(X(L.u0), 0, X(L.u1), 0);
    grad.addColorStop(0, hex(suitDark, 0.85));
    grad.addColorStop(0.5, hex(suit, 1.05));
    grad.addColorStop(1, hex(suitDark, 0.85));
    g.fillStyle = grad;
    g.fillRect(X(L.u0), Y(0.99), X(L.u1 - L.u0), Y(0) - Y(0.99));
    // quad highlight
    g.fillStyle = hex(suit, 1.14);
    g.globalAlpha = 0.8;
    g.beginPath();
    g.ellipse(X((L.u0 + L.u1) / 2), Y(0.72), 40, 60, 0, 0, Math.PI * 2);
    g.fill();
    g.globalAlpha = 1;
    // knee pad (dark)
    g.fillStyle = hex(suitDark, 0.95);
    g.beginPath();
    g.ellipse(X((L.u0 + L.u1) / 2), Y(0.52), 38, 20, 0, 0, Math.PI * 2);
    g.fill();
    bg.strokeStyle = "#404040";
    bg.lineWidth = 3;
    bg.beginPath();
    bg.ellipse(X((L.u0 + L.u1) / 2), Y(0.52), 38, 20, 0, 0, Math.PI * 2);
    bg.stroke();
    // boots (gold) from v .42 down
    gold(L.u0, 0.02, L.u1, 0.44);
    g.fillStyle = hex(accentDark, 1.05);
    g.fillRect(X(L.u0), Y(0.455), X(L.u1) - X(L.u0), 9);
    // sole (very dark)
    g.fillStyle = "#171a22";
    g.fillRect(X(L.u0), Y(0.06), X(L.u1) - X(L.u0), Y(0.0) - Y(0.06));
    // boot top chevrons
    g.fillStyle = hex(accentDark, 1.1);
    for (let i = 0; i < 2; i++) {
      g.fillRect(X(L.u0 + 0.05), Y(0.4 - i * 0.05), X(L.u1) - X(L.u0) - 0.1 * S / S, 7);
    }
  }

  const map = new THREE.CanvasTexture(cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const bump = new THREE.CanvasTexture(bc);
  return { map, bump };
}

/* ------------------------------------------------------------------ */
/* lofted skinned body                                                 */

interface Bulge { ang: number; amp: number; }
interface Ring {
  c: THREE.Vector3;
  n1: THREE.Vector3;  // ring basis 1 (across)
  n2: THREE.Vector3;  // ring basis 2 (depth)
  r1: number;         // half extent along n1
  r2: number;         // half extent along n2
  bulges: Bulge[];    // radial bulges (angle measured from n2+, i.e. front = 0)
  boneA: number;      // skin bone index
  boneB: number;
  w: number;          // weight of boneB (0..1)
  v: number;          // island v coordinate
}

/** build a lofted surface through rings (linear between rings, closed loop per ring) */
function loft(rings: Ring[], seg: number, u0: number, u1: number, capStart = false, capEnd = true): {
  pos: number[]; norm: number[]; uv: number[]; idx: number[]; skin: number[];
} {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const skin: number[] = [];
  const R = rings.length;

  const ringPoint = (r: Ring, a: number, out: THREE.Vector3) => {
    const ca = Math.cos(a), sa = Math.sin(a);
    let w = 1;
    for (const b of r.bulges) {
      let d = a - b.ang;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      w += b.amp * Math.exp(-(d * d) / 0.45);
    }
    out.set(
      r.c.x + (r.n1.x * r.r1 * ca + r.n2.x * r.r2 * sa) * w,
      r.c.y + (r.n1.y * r.r1 * ca + r.n2.y * r.r2 * sa) * w,
      r.c.z + (r.n1.z * r.r1 * ca + r.n2.z * r.r2 * sa) * w,
    );
    return out;
  };

  const tmp = new THREE.Vector3();
  const emitRing = (r: Ring) => {
    const base = pos.length / 3;
    const inv = 1 / seg;
    for (let i = 0; i <= seg; i++) {
      // ring angle starts at the back so the texture seam hides behind the torso
      const a = (i * inv + 0.5) * Math.PI * 2;
      ringPoint(r, a, tmp);
      pos.push(tmp.x, tmp.y, tmp.z);
      uv.push(u0 + i * inv * (u1 - u0), r.v);
      skin.push(r.boneA, r.boneB, 0, 0);
      skin.push(1 - r.w, r.w, 0, 0);
    }
    return base;
  };

  for (let ri = 0; ri < R; ri++) emitRing(rings[ri]);

  // quads between consecutive rings
  for (let ri = 0; ri < R - 1; ri++) {
    for (let i = 0; i < seg; i++) {
      const a = ri * (seg + 1) + i;
      const b = a + 1;
      const c = a + seg + 1;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }

  // end cap: converge to the ring center
  if (capEnd) {
    const last = rings[R - 1];
    const center = pos.length / 3;
    pos.push(last.c.x, last.c.y, last.c.z);
    uv.push((u0 + u1) / 2, Math.min(1, last.v + 0.05));
    skin.push(last.boneA, last.boneB, 0, 0);
    skin.push(1 - last.w, last.w, 0, 0);
    const base = (R - 1) * (seg + 1);
    for (let i = 0; i < seg; i++) {
      idx.push(base + i, center, base + i + 1);
    }
  }
  if (capStart) {
    const first = rings[0];
    const center = pos.length / 3;
    pos.push(first.c.x, first.c.y, first.c.z);
    uv.push((u0 + u1) / 2, Math.max(0, first.v - 0.05));
    skin.push(first.boneA, first.boneB, 0, 0);
    skin.push(1 - first.w, first.w, 0, 0);
    for (let i = 0; i < seg; i++) {
      idx.push(i + 1, center, i);
    }
  }

  return { pos, norm: [], uv, idx, skin };
}

/** subdivide rings with Catmull-Rom for smooth silhouettes */
function smoothRings(rings: Ring[], per: number): Ring[] {
  if (per <= 1) return rings;
  const out: Ring[] = [];
  const lerpV3 = (a: THREE.Vector3, b: THREE.Vector3, k: number) =>
    new THREE.Vector3(lerp(a.x, b.x, k), lerp(a.y, b.y, k), lerp(a.z, b.z, k));
  const num = (v: number | undefined) => v ?? 0;
  for (let i = 0; i < rings.length - 1; i++) {
    const r1 = rings[i];
    const r2 = rings[i + 1];
    for (let s = 0; s < per; s++) {
      const t = s / per;
      const k = t * t * (3 - 2 * t);
      // weight ramp: r1.boneB carries fully by mid-segment, then r2 takes over
      let boneA: number, boneB: number, w: number;
      if (t < 0.5) {
        boneA = r1.boneA; boneB = r1.boneB; w = lerp(r1.w, 1, t * 2);
      } else {
        boneA = r2.boneA; boneB = r2.boneB; w = lerp(0, r2.w, (t - 0.5) * 2);
      }
      out.push({
        c: lerpV3(r1.c, r2.c, k),
        n1: r1.n1.clone().lerp(r2.n1, k).normalize(),
        n2: r1.n2.clone().lerp(r2.n2, k).normalize(),
        r1: lerp(r1.r1, r2.r1, k),
        r2: lerp(r1.r2, r2.r2, k),
        bulges: r1.bulges.map((b, j) => ({ ang: b.ang, amp: lerp(b.amp, num(r2.bulges[j]?.amp), k) })),
        boneA, boneB, w,
        v: lerp(r1.v, r2.v, k),
      });
    }
  }
  out.push(rings[rings.length - 1]);
  return out;
}

/* ------------------------------------------------------------------ */
/* the hero                                                            */

interface DriveState {
  grounded: boolean;
  gSpd: number;
  flat: number;
  flyK: number;
  moveMag: number;
  blocking: number;
  hurt: number;
  slam: "none" | "rise" | "dive" | "pdRise" | "pdDive" | "stomp";
  cyclone: boolean;
  dash: boolean;
  punch: boolean;
  cruise: boolean;
  grabbed: boolean;
  threat: boolean;
  paused?: boolean;
}

export class Hero {
  group = new THREE.Group();
  body = new THREE.Group();
  joints = {} as Record<string, THREE.Object3D>; // compat anchors (ankL/ankR for boot jets)
  fistL = new THREE.Object3D();
  fistR = new THREE.Object3D();
  chestAnchor = new THREE.Object3D();
  cape: THREE.Group | null = null;

  private bones: THREE.Bone[] = [];
  private byName = new Map<string, THREE.Bone>();
  private skeleton!: THREE.Skeleton;
  private mixer!: THREE.AnimationMixer;
  private actions: Record<string, THREE.AnimationAction> = {};
  private curAction = "";
  private mats: THREE.Material[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private eyeMat!: THREE.MeshStandardMaterial;

  // bind-space references (computed once, before animation)
  private bindQ = new Map<string, THREE.Quaternion>();
  private bindWQ = new Map<string, THREE.Quaternion>();
  private bindParentWQ = new Map<string, THREE.Quaternion>();
  private bindLimb = new Map<string, THREE.Vector3>();
  private bindY = new Map<string, THREE.Vector3>();   // bone axis direction (world, bind)
  private bindPos = new Map<string, THREE.Vector3>();

  // face
  private browL: THREE.Group | null = null;
  private browR: THREE.Group | null = null;
  private lidL: THREE.Mesh | null = null;
  private lidR: THREE.Mesh | null = null;
  private mouthU: THREE.Mesh | null = null;
  private mouthL: THREE.Mesh | null = null;
  private faceCur = { lift: 0, furrow: 0, lid: 1, press: 0.12, open: 0 };
  private faceTgt = { lift: 0, furrow: 0, lid: 1, press: 0.12, open: 0 };
  private blinkT = 2.4;
  private blinkV = 0;
  private squashV = 0;

  // animation state
  private flyW = 0;
  private guardW = 0;
  private fightW = 0;
  private hovMix = 0;
  private flySpd = 0;
  private flightPose = new Map<string, THREE.Quaternion>();
  private hoverPose = new Map<string, THREE.Quaternion>();
  private clip: { def: ActClip; t: number; w: number; rate: number } | null = null;
  private curlT = 0.3;
  private lookYaw = 0;
  private lookPitch = 0;
  private lookTarget: THREE.Vector3 | null = null;
  private flutterAmt = 0;
  private capeSegs: THREE.Group[] = [];
  private capeAng: number[] = [];
  private auraMat: THREE.MeshBasicMaterial | null = null;
  private aura: THREE.Mesh | null = null;
  private t = 0;

  constructor(pal: Palette) {
    this.group.add(this.body);
    this.buildSkeleton();
    this.captureBind();
    this.buildBody(pal);
    this.buildHead(pal);
    this.buildHands(pal);
    this.buildCape(pal);
    this.buildAura();
    this.initClips();
    this.buildFlightPoses();
  }

  /* ---------------- skeleton (real Mixamo hierarchy) ---------------- */

  private buildSkeleton(): void {
    for (const b of HERO_BONES) {
      const bone = new THREE.Bone();
      // drop the "mixamorig:" prefix — ':' would parse as a directory
      // separator in THREE.PropertyBinding track names
      const clean = b.name.replace(/^mixamorig:/, "");
      bone.name = clean;
      bone.position.set(b.t[0], b.t[1], b.t[2]);
      bone.quaternion.set(b.q[0], b.q[1], b.q[2], b.q[3]);
      this.bones.push(bone);
      this.byName.set(clean, bone);
    }
    for (let i = 0; i < HERO_BONES.length; i++) {
      const p = HERO_BONES[i].parent;
      if (p >= 0) this.bones[p].add(this.bones[i]);
    }
    this.body.add(this.bones[0]); // hips = root
    this.body.updateMatrixWorld(true);
    this.skeleton = new THREE.Skeleton(this.bones); // calculates bind inverses from the T-pose
  }

  private bone(name: string): THREE.Bone {
    const b = this.byName.get(name);
    if (!b) throw new Error("missing bone " + name);
    return b;
  }

  private captureBind(): void {
    this.body.updateMatrixWorld(true);
    const q = new THREE.Quaternion();
    // pass 1: local + world bind state, and each parent's world quaternion
    for (const b of this.bones) {
      this.bindQ.set(b.name, b.quaternion.clone());
      this.bindPosLocal.set(b.name, b.position.clone());
      b.getWorldQuaternion(q);
      this.bindWQ.set(b.name, q.clone());
      this.bindY.set(b.name, new THREE.Vector3(0, 1, 0).applyQuaternion(q).normalize());
      this.bindPos.set(b.name, b.getWorldPosition(new THREE.Vector3()));
      const pq = new THREE.Quaternion();
      b.parent!.getWorldQuaternion(pq);
      this.bindParentWQ.set(b.name, pq);
    }
    // pass 2: bind limb axis (joint → chain child), in world/body space
    const LIMB_CHILD: Record<string, string> = {
      Spine: "Spine1", Spine1: "Spine2", Spine2: "Neck", Neck: "Head", Head: "HeadTop_End",
      LeftShoulder: "LeftArm", RightShoulder: "RightArm",
      LeftArm: "LeftForeArm", RightArm: "RightForeArm",
      LeftForeArm: "LeftHand", RightForeArm: "RightHand",
      LeftHand: "LeftHandMiddle1", RightHand: "RightHandMiddle1",
      LeftUpLeg: "LeftLeg", RightUpLeg: "RightLeg",
      LeftLeg: "LeftFoot", RightLeg: "RightFoot",
      LeftFoot: "LeftToeBase", RightFoot: "RightToeBase",
    };
    for (const b of this.bones) {
      const childName = LIMB_CHILD[b.name];
      const child = childName ? this.bindPos.get(childName) : undefined;
      const axis = child
        ? child.clone().sub(this.bindPos.get(b.name)!).normalize()
        : this.bindY.get(b.name)!.clone();
      this.bindLimb.set(b.name, axis);
    }
  }

  /**
   * Local-space target quaternion that swings a bone so its LIMB AXIS
   * (joint → chain child, e.g. shoulder → elbow) points at `dir` (body space),
   * assuming the parent chain rests at its bind pose.
   * L = Δ_parent · bindQ, where Δ_parent = setFromUnitVectors(bindAxis, dir)
   * expressed in the parent's frame — minimal swing, no accumulated error.
   */
  private aimQ(name: string, dir: THREE.Vector3): THREE.Quaternion {
    const d = dir.clone().normalize();
    const pq = this.bindParentWQ.get(name)!.clone().invert();
    const axis = this.bindLimb.get(name)!.clone().applyQuaternion(pq);
    const target = d.applyQuaternion(pq);
    return new THREE.Quaternion().setFromUnitVectors(axis, target).multiply(this.bindQ.get(name)!);
  }

  /** local-space quaternion = bind * euler offset */
  private eulerQ(name: string, x: number, y: number, z: number): THREE.Quaternion {
    const e = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
    return this.bindQ.get(name)!.clone().multiply(e);
  }

  /* ---------------- skinned body (one continuous mesh) ---------------- */

  private buildBody(pal: Palette): void {
    const B = (n: string) => this.bones.indexOf(this.bone(n));
    const P = (n: string) => this.bindPos.get(n)!.clone();

    const Y = V(0, 1, 0), Zv = V(0, 0, 1), Xv = V(1, 0, 0);

    const hips = P("Hips");
    const spine = P("Spine");
    const spine1 = P("Spine1");
    const spine2 = P("Spine2");
    const neck = P("Neck");
    const head = P("Head");
    const upLegL = P("LeftUpLeg");
    const upLegR = P("RightUpLeg");
    const kneeL = P("LeftLeg");
    const kneeR = P("RightLeg");
    const ankL = P("LeftFoot");
    const ankR = P("RightFoot");
    const armL = P("LeftArm");
    const armR = P("RightArm");
    const elbL = P("LeftForeArm");
    const elbR = P("RightForeArm");
    const wrL = P("LeftHand");
    const wrR = P("RightHand");


    /* ---- torso rings (hips → neck), basis XZ, front = +Z ---- */
    const waist = hips.clone().lerp(spine, 0.6);
    const chestLow = spine1.clone().lerp(spine2, 0.4);
    const chestTop = spine2.clone().add(V(0, 0.02, 0));
    const shoulders = spine2.clone().add(V(0, 0.07, 0));
    const neckBase = spine2.clone().lerp(neck, 0.8);

    const hipRx = Math.abs(upLegL.x - upLegR.x) / 2 + 0.075;
    const torsoRings: Ring[] = [
      { c: hips.clone().add(V(0, -0.055, 0)), n1: Xv, n2: Zv, r1: hipRx * 0.99, r2: 0.115, bulges: [{ ang: Math.PI * 1.35, amp: 0.16 }, { ang: Math.PI * 1.65, amp: 0.16 }], boneA: B("Hips"), boneB: B("Hips"), w: 1, v: 0.04 },
      { c: hips.clone().add(V(0, -0.01, 0)), n1: Xv, n2: Zv, r1: hipRx, r2: 0.118, bulges: [{ ang: Math.PI * 1.35, amp: 0.2 }, { ang: Math.PI * 1.65, amp: 0.2 }], boneA: B("Hips"), boneB: B("Hips"), w: 1, v: 0.09 },
      { c: waist, n1: Xv, n2: Zv, r1: hipRx * 0.86, r2: 0.108, bulges: [], boneA: B("Hips"), boneB: B("Spine"), w: 0.5, v: 0.2 },
      { c: spine1.clone().add(V(0, -0.03, 0)), n1: Xv, n2: Zv, r1: hipRx * 0.98, r2: 0.122, bulges: [], boneA: B("Spine"), boneB: B("Spine1"), w: 0.5, v: 0.34 },
      { c: chestLow, n1: Xv, n2: Zv, r1: hipRx * 1.08, r2: 0.132, bulges: [{ ang: -0.5, amp: 0.07 }, { ang: 0.5, amp: 0.07 }], boneA: B("Spine1"), boneB: B("Spine2"), w: 0.5, v: 0.5 },
      { c: chestTop, n1: Xv, n2: Zv, r1: hipRx * 1.14, r2: 0.138, bulges: [{ ang: -0.42, amp: 0.1 }, { ang: 0.42, amp: 0.1 }], boneA: B("Spine1"), boneB: B("Spine2"), w: 0.72, v: 0.62 },
      { c: shoulders, n1: Xv, n2: Zv, r1: hipRx * 1.08, r2: 0.118, bulges: [], boneA: B("Spine2"), boneB: B("Spine2"), w: 1, v: 0.76 },
      { c: neckBase, n1: Xv, n2: Zv, r1: hipRx * 0.52, r2: 0.085, bulges: [], boneA: B("Spine2"), boneB: B("Neck"), w: 0.4, v: 0.9 },
      { c: neck.clone().lerp(head, 0.55), n1: Xv, n2: Zv, r1: 0.055, r2: 0.062, bulges: [], boneA: B("Neck"), boneB: B("Head"), w: 0.5, v: 0.965 },
    ];

    /* ---- arm rings per side (basis YZ: across = Y, front = Z) ---- */
    const armRings = (sx: number, arm: THREE.Vector3, elb: THREE.Vector3, wr: THREE.Vector3): Ring[] => {
      const shoulder = arm.clone().lerp(elb, 0.06);
      const mid = arm.clone().lerp(elb, 0.52);
      const fore = elb.clone().lerp(wr, 0.4);
      const preWr = elb.clone().lerp(wr, 0.94);
      const A = "LeftArm", F = "LeftForeArm", H = "LeftHand";
      const RA = "RightArm", RF = "RightForeArm", RH = "RightHand";
      const a = sx > 0 ? A : RA, f = sx > 0 ? F : RF, h = sx > 0 ? H : RH;
      const SH = sx > 0 ? "LeftShoulder" : "RightShoulder";
      return [
        { c: shoulder, n1: Y, n2: Zv, r1: 0.088, r2: 0.104, bulges: [{ ang: 0.55, amp: 0.1 }], boneA: B(SH), boneB: B(a), w: 0.45, v: 0.93 },
        { c: arm.clone().lerp(elb, 0.3), n1: Y, n2: Zv, r1: 0.066, r2: 0.082, bulges: [{ ang: 0.35, amp: 0.14 }, { ang: -0.6, amp: 0.07 }], boneA: B(a), boneB: B(a), w: 1, v: 0.74 },
        { c: mid, n1: Y, n2: Zv, r1: 0.062, r2: 0.078, bulges: [{ ang: 0.3, amp: 0.16 }], boneA: B(a), boneB: B(f), w: 0.75, v: 0.55 },
        { c: elb.clone().lerp(arm, 0.12), n1: Y, n2: Zv, r1: 0.055, r2: 0.062, bulges: [], boneA: B(a), boneB: B(f), w: 0.35, v: 0.42 },
        { c: fore, n1: Y, n2: Zv, r1: 0.055, r2: 0.072, bulges: [{ ang: 0.35, amp: 0.1 }], boneA: B(f), boneB: B(f), w: 1, v: 0.26 },
        { c: preWr, n1: Y, n2: Zv, r1: 0.042, r2: 0.05, bulges: [], boneA: B(f), boneB: B(h), w: 0.4, v: 0.07 },
      ];
    };

    /* ---- leg rings per side (basis XZ: across = X, front = Z) ---- */
    const legRings = (sx: number, upLeg: THREE.Vector3, knee: THREE.Vector3, ank: THREE.Vector3): Ring[] => {
      const U = sx > 0 ? "LeftUpLeg" : "RightUpLeg";
      const K = sx > 0 ? "LeftLeg" : "RightLeg";
      const F = sx > 0 ? "LeftFoot" : "RightFoot";
      const thigh = upLeg.clone().lerp(knee, 0.45);
      const calf = knee.clone().lerp(ank, 0.35);
      const shinLow = knee.clone().lerp(ank, 0.75);
      return [
        { c: upLeg.clone().add(V(0, -0.02, 0)), n1: Xv, n2: Zv, r1: 0.092, r2: 0.104, bulges: [{ ang: 0, amp: 0.06 }, { ang: Math.PI, amp: 0.1 }], boneA: B("Hips"), boneB: B(U), w: 0.7, v: 0.93 },
        { c: thigh, n1: Xv, n2: Zv, r1: 0.083, r2: 0.096, bulges: [{ ang: 0, amp: 0.1 }], boneA: B(U), boneB: B(U), w: 1, v: 0.72 },
        { c: knee.clone().lerp(upLeg, 0.12), n1: Xv, n2: Zv, r1: 0.066, r2: 0.07, bulges: [], boneA: B(U), boneB: B(K), w: 0.45, v: 0.52 },
        { c: calf, n1: Xv, n2: Zv, r1: 0.062, r2: 0.075, bulges: [{ ang: Math.PI * 0.82, amp: 0.14 }], boneA: B(K), boneB: B(K), w: 1, v: 0.36 },
        { c: shinLow, n1: Xv, n2: Zv, r1: 0.05, r2: 0.056, bulges: [], boneA: B(K), boneB: B(F), w: 0.4, v: 0.16 },
        { c: ank.clone().add(V(0, 0.045, 0)), n1: Xv, n2: Zv, r1: 0.05, r2: 0.06, bulges: [], boneA: B(K), boneB: B(F), w: 0.25, v: 0.06 },
      ];
    };

    /* ---- foot/boot rings per side (basis XY: across = X, up = Y), along +Z ---- */
    const footRings = (sx: number, ank: THREE.Vector3): Ring[] => {
      const F = sx > 0 ? "LeftFoot" : "RightFoot";
      const T = sx > 0 ? "LeftToeBase" : "RightToeBase";
      const x = ank.x;
      return [
        { c: V(x, ank.y + 0.02, ank.z + 0.015), n1: Xv, n2: Y, r1: 0.052, r2: 0.052, bulges: [], boneA: B(F), boneB: B(F), w: 1, v: 0.42 },
        { c: V(x, Math.max(0.055, ank.y - 0.03), ank.z - 0.045), n1: Xv, n2: Y, r1: 0.048, r2: 0.05, bulges: [], boneA: B(F), boneB: B(F), w: 1, v: 0.3 },
        { c: V(x, 0.06, ank.z + 0.075), n1: Xv, n2: Y, r1: 0.05, r2: 0.042, bulges: [], boneA: B(F), boneB: B(F), w: 1, v: 0.2 },
        { c: V(x, 0.062, ank.z + 0.14), n1: Xv, n2: Y, r1: 0.055, r2: 0.04, bulges: [], boneA: B(F), boneB: B(F), w: 1, v: 0.14 },
        { c: V(x, 0.058, ank.z + 0.2), n1: Xv, n2: Y, r1: 0.042, r2: 0.03, bulges: [], boneA: B(F), boneB: B(T), w: 0.4, v: 0.06 },
        { c: V(x, 0.052, ank.z + 0.235), n1: Xv, n2: Y, r1: 0.024, r2: 0.018, bulges: [], boneA: B(T), boneB: B(T), w: 1, v: 0.02 },
      ];
    };

    /* ---- assemble geometry ---- */
    const SEG = 20;
    const parts: ReturnType<typeof loft>[] = [];
    parts.push(loft(smoothRings(torsoRings, 2), SEG, 0.0, 0.49, true, true));
    parts.push(loft(smoothRings(armRings(1, armL, elbL, wrL), 2), SEG, 0.51, 0.7, true, false));
    parts.push(loft(smoothRings(armRings(-1, armR, elbR, wrR), 2), SEG, 0.51, 0.7, true, false));
    parts.push(loft(smoothRings(legRings(1, upLegL, kneeL, ankL), 2), SEG, 0.72, 0.95, true, false));
    parts.push(loft(smoothRings(legRings(-1, upLegR, kneeR, ankR), 2), SEG, 0.72, 0.95, true, false));
    parts.push(loft(smoothRings(footRings(1, ankL), 1), SEG, 0.72, 0.95, false, true));
    parts.push(loft(smoothRings(footRings(-1, ankR), 1), SEG, 0.72, 0.95, false, true));

    // palms (rigid-ish, skinned 100% to the hand bones)
    for (const sx of [1, -1]) {
      const wr = sx > 0 ? wrL : wrR;
      const H = sx > 0 ? "LeftHand" : "RightHand";
      const dir = V(sx * 1, 0, 0);
      const palmRings: Ring[] = [];
      for (let i = 0; i <= 3; i++) {
        const k = i / 3;
        palmRings.push({
          c: wr.clone().addScaledVector(dir, 0.085 * k),
          n1: Y, n2: Zv,
          r1: 0.036 + k * 0.014, r2: 0.024 + k * 0.028,
          bulges: [], boneA: B(H), boneB: B(H), w: 1, v: 0.02 + (1 - k) * 0.04,
        });
      }
      parts.push(loft(palmRings, SEG, 0.51, 0.7, true, true));
    }

    // merge
    let vCount = 0;
    const pos: number[] = [], uv: number[] = [], idx: number[] = [], skin: number[] = [];
    for (const p of parts) {
      for (let i = 0; i < p.pos.length; i++) pos.push(p.pos[i]);
      for (let i = 0; i < p.uv.length; i++) uv.push(p.uv[i]);
      for (const i of p.idx) idx.push(i + vCount);
      for (let i = 0; i < p.skin.length; i++) skin.push(p.skin[i]);
      vCount += p.pos.length / 3;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skin.filter((_, i) => i % 8 < 4), 4));
    geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skin.filter((_, i) => i % 8 >= 4), 4));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    this.geos.push(geo);

    const { map, bump } = suitTextures(pal);
    const suitMat = new THREE.MeshPhysicalMaterial({
      map, bumpMap: bump, bumpScale: 0.6,
      roughness: 0.52, metalness: 0.06,
      sheen: 0.5, sheenRoughness: 0.6, sheenColor: new THREE.Color(pal.suit).multiplyScalar(1.4),
    });
    this.mats.push(suitMat);

    const mesh = new THREE.SkinnedMesh(geo, suitMat);
    mesh.name = "heroBody";
    mesh.add(this.bones[0]);
    this.body.add(mesh);
    mesh.updateMatrixWorld(true);
    mesh.bind(this.skeleton);
    mesh.frustumCulled = false;
    (mesh as any).skeleton = this.skeleton; // bound in bind()

    // compat anchors
    for (const [name, boneName, off] of [
      ["ankL", "LeftFoot", V(0, 0.06, -0.04)],
      ["ankR", "RightFoot", V(0, 0.06, -0.04)],
    ] as [string, string, THREE.Vector3][]) {
      const a = new THREE.Object3D();
      const b = this.bone(boneName);
      b.add(a);
      a.position.copy(b.worldToLocal(off.clone()));
      this.joints[name] = a;
    }
    const chest = this.bone("Spine2");
    chest.add(this.chestAnchor);
    this.chestAnchor.position.copy(chest.worldToLocal(spine2.clone().add(V(0, 0.05, 0.24))));
    const handL = this.bone("LeftHand");
    const handR = this.bone("RightHand");
    handL.add(this.fistL);
    handR.add(this.fistR);
    this.fistL.position.copy(handL.worldToLocal(wrL.clone().add(V(0.09, 0, 0.03))));
    this.fistR.position.copy(handR.worldToLocal(wrR.clone().add(V(-0.09, 0, 0.03))));
  }

  /* ---------------- sculpted expressive head ---------------- */

  private buildHead(pal: Palette): void {
    const head = new THREE.Group();
    const mk = (color: number, o: Partial<THREE.MeshPhysicalMaterialParameters> = {}) => {
      const m = new THREE.MeshPhysicalMaterial({ color, roughness: 0.46, metalness: 0.08, clearcoat: 0.55, clearcoatRoughness: 0.38, ...o });
      this.mats.push(m);
      return m;
    };
    const keep = <T extends THREE.BufferGeometry>(g: T): T => { this.geos.push(g); return g; };
    const capsule = (r: number, len: number, caps = 5, seg = 12) =>
      keep(new THREE.CapsuleGeometry(r, Math.max(0.01, len - r * 2), caps, seg));
    const sphere = (r: number, w = 14, h = 10) => keep(new THREE.SphereGeometry(r, w, h));

    const skin = mk(pal.skin, { roughness: 0.72, metalness: 0.0, clearcoat: 0.15 });

    if (!pal.masked) {
      /* ---------- open face ---------- */
      const sculpt = (geo: THREE.SphereGeometry): THREE.SphereGeometry => {
        const p = geo.attributes.position;
        for (let i = 0; i < p.count; i++) {
          let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
          // cheekbones
          if (y > -0.02 && y < 0.05 && Math.abs(x) > 0.08 && z > 0.05) { x *= 1.06; z += 0.006; }
          // jaw taper
          if (y < -0.05 && y > -0.12 && z > 0.02) { x *= 0.94; z *= 0.97; }
          // chin point
          if (y < -0.1 && y > -0.15 && z > 0.08) z += 0.018;
          // brow ridge
          if (y > 0.04 && y < 0.085 && z > 0.07) z += 0.009;
          // flat back skull
          if (z < -0.1) z *= 0.985;
          // temples
          if (y > 0.05 && Math.abs(x) > 0.1) x *= 0.965;
          p.setXYZ(i, x, y, z);
        }
        geo.computeVertexNormals();
        return geo;
      };
      const skull = new THREE.Mesh(keep(sculpt(new THREE.SphereGeometry(0.163, 26, 20))), skin);
      skull.scale.set(0.98, 1.07, 1.02);
      skull.position.y = 0.035;
      head.add(skull);
      const jaw = new THREE.Mesh(sphere(0.118, 16, 12), skin);
      jaw.position.set(0, -0.062, 0.02);
      jaw.scale.set(0.95, 0.82, 1.02);
      head.add(jaw);

      // hair
      const hairMat = mk(pal.hair ?? 0x241a12, { roughness: 0.62, clearcoat: 0.25 });
      const hair = new THREE.Mesh(
        keep(new THREE.SphereGeometry(0.172, 22, 16, 0, Math.PI * 2, 0, Math.PI * 0.55)),
        hairMat,
      );
      hair.scale.set(1.0, 1.1, 1.06);
      hair.position.y = 0.05;
      head.add(hair);
      for (const sx of [-1, 1]) {
        const sweep = new THREE.Mesh(capsule(0.036, 0.15, 4, 8), hairMat);
        sweep.position.set(sx * 0.132, 0.05, -0.045);
        sweep.rotation.set(0.25, 0, sx * 0.5);
        head.add(sweep);
        const burn = new THREE.Mesh(capsule(0.016, 0.05, 3, 6), hairMat);
        burn.position.set(sx * 0.132, -0.03, 0.045);
        head.add(burn);
      }
      const fringe = new THREE.Mesh(capsule(0.026, 0.1, 3, 8), hairMat);
      fringe.position.set(0.045, 0.128, 0.105);
      fringe.rotation.set(1.1, 0, 0.5);
      head.add(fringe);

      // ears
      for (const sx of [-1, 1]) {
        const ear = new THREE.Mesh(sphere(0.032, 10, 8), skin);
        ear.position.set(sx * 0.158, 0.015, -0.012);
        ear.scale.set(0.55, 1.05, 0.8);
        head.add(ear);
      }

      // brows
      const mkBrow = (sx: number): THREE.Group => {
        const g = new THREE.Group();
        g.position.set(sx * 0.062, 0.062, 0.132);
        const b = new THREE.Mesh(capsule(0.014, 0.062, 3, 8), hairMat);
        b.rotation.z = Math.PI / 2 + sx * 0.14;
        g.add(b);
        head.add(g);
        return g;
      };
      this.browL = mkBrow(-1);
      this.browR = mkBrow(1);

      // eyes
      const scleraMat = mk(0xf2f4f8, { roughness: 0.25, metalness: 0, clearcoat: 0.6 });
      this.eyeMat = new THREE.MeshStandardMaterial({
        color: pal.eye, emissive: new THREE.Color(pal.eye),
        emissiveIntensity: 1.4, roughness: 0.18, metalness: 0.1,
      });
      this.mats.push(this.eyeMat);
      for (const sx of [-1, 1]) {
        const eg = new THREE.Group();
        eg.position.set(sx * 0.06, 0.02, 0.118);
        head.add(eg);
        const sclera = new THREE.Mesh(sphere(0.0285, 12, 10), scleraMat);
        sclera.scale.set(1.05, 0.9, 0.62);
        eg.add(sclera);
        const iris = new THREE.Mesh(sphere(0.0135, 10, 8), this.eyeMat);
        iris.position.z = 0.019;
        iris.scale.set(1, 1, 0.55);
        eg.add(iris);
        const pupil = new THREE.Mesh(sphere(0.006, 8, 6), mk(0x101018, { roughness: 0.4 }));
        pupil.position.z = 0.026;
        pupil.scale.set(1, 1, 0.5);
        eg.add(pupil);
        const lid = new THREE.Mesh(
          keep(new THREE.SphereGeometry(0.03, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.52)),
          skin,
        );
        lid.position.set(sx * 0.06, 0.022, 0.112);
        lid.rotation.x = -0.5;
        head.add(lid);
        if (sx < 0) this.lidL = lid; else this.lidR = lid;
        const lower = new THREE.Mesh(sphere(0.024, 10, 8), skin);
        lower.position.set(sx * 0.06, -0.004, 0.115);
        lower.scale.set(1.05, 0.42, 0.6);
        head.add(lower);
      }

      // nose
      const bridge = new THREE.Mesh(capsule(0.0135, 0.052, 3, 8), skin);
      bridge.position.set(0, 0.006, 0.148);
      bridge.rotation.x = 0.42;
      head.add(bridge);
      const tip = new THREE.Mesh(sphere(0.0175, 10, 8), skin);
      tip.position.set(0, -0.028, 0.152);
      tip.scale.set(1.05, 0.85, 0.9);
      head.add(tip);
      for (const sx of [-1, 1]) {
        const ala = new THREE.Mesh(sphere(0.0095, 8, 6), skin);
        ala.position.set(sx * 0.017, -0.03, 0.146);
        head.add(ala);
      }

      // mouth
      const lipMat = mk(0xb96a56, { roughness: 0.55, clearcoat: 0.15 });
      this.mouthU = new THREE.Mesh(keep(new THREE.BoxGeometry(0.052, 0.0085, 0.012)), lipMat);
      this.mouthU.position.set(0, -0.071, 0.132);
      head.add(this.mouthU);
      this.mouthL = new THREE.Mesh(keep(new THREE.BoxGeometry(0.04, 0.011, 0.011)), lipMat);
      this.mouthL.position.set(0, -0.083, 0.128);
      head.add(this.mouthL);
    } else {
      /* ---------- masked cowl ---------- */
      const suitMat = new THREE.MeshPhysicalMaterial({
        color: pal.suit, roughness: 0.5, metalness: 0.08, clearcoat: 0.5,
      });
      this.mats.push(suitMat);
      const skull = new THREE.Mesh(sphere(0.163, 20, 16), skin);
      skull.scale.set(0.95, 1.08, 1.02);
      skull.position.y = 0.035;
      head.add(skull);
      const cowl = new THREE.Mesh(
        keep(new THREE.SphereGeometry(0.176, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.58)),
        suitMat,
      );
      cowl.scale.set(0.99, 1.12, 1.05);
      cowl.position.y = 0.04;
      head.add(cowl);
      const brow = new THREE.Mesh(keep(new THREE.TorusGeometry(0.156, 0.019, 8, 22, Math.PI * 0.86)), suitMat);
      brow.rotation.set(Math.PI / 2, 0, Math.PI * 1.28);
      brow.position.set(0, 0.082, 0.01);
      head.add(brow);
      this.eyeMat = new THREE.MeshStandardMaterial({
        color: pal.eye, emissive: new THREE.Color(pal.eye), emissiveIntensity: 1.2, roughness: 0.2,
      });
      this.mats.push(this.eyeMat);
      for (const sx of [-1, 1]) {
        const lens = new THREE.Mesh(sphere(0.024, 10, 8), this.eyeMat);
        lens.position.set(sx * 0.058, 0.02, 0.118);
        lens.scale.set(1.1, 0.8, 0.5);
        head.add(lens);
      }
    }

    // attach to the head bone, world-aligned at bind
    const headBone = this.bone("Head");
    const q = this.bindWQ.get("Head")!.clone().invert();
    head.quaternion.copy(q);
    const center = this.bindPos.get("Head")!.clone().add(V(0, 0.075, 0.012));
    head.position.copy(headBone.worldToLocal(center));
    head.scale.setScalar(1.02);
    headBone.add(head);
  }

  /* ---------------- articulated hands (real finger bones) ---------------- */

  private buildHands(pal: Palette): void {
    const mat = new THREE.MeshPhysicalMaterial({
      color: pal.accent, roughness: 0.28, metalness: 0.62, clearcoat: 0.75, envMapIntensity: 0.9,
    });
    this.mats.push(mat);
    const fingerNames = ["Thumb", "Index", "Middle", "Ring", "Pinky"];
    let built = 0;
    for (const side of ["Left", "Right"]) {
      for (const f of fingerNames) {
        for (let j = 1; j <= 3; j++) {
          const boneName = `${side}Hand${f}${j}`;
          const bone = this.byName.get(boneName);
          if (!bone) continue;
          const childName = `${side}Hand${f}${j + 1}`;
          const child = this.byName.get(childName);
          const start = bone.getWorldPosition(new THREE.Vector3());
          const end = child
            ? child.getWorldPosition(new THREE.Vector3())
            : start.clone().addScaledVector(this.bindY.get(boneName)!, 0.028);
          const len = start.distanceTo(end);
          const r0 = j === 1 ? 0.0135 : j === 2 ? 0.0115 : 0.0095;
          const geo = new THREE.CapsuleGeometry(r0, Math.max(0.008, len - r0 * 0.8), 3, 8);
          geo.translate(0, len / 2, 0);
          const mesh = new THREE.Mesh(geo, mat);
          this.geos.push(geo);
          // orient along the bone's bind direction, in bone-local space
          const dir = end.clone().sub(start).normalize();
          const aim = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), dir);
          mesh.quaternion.copy(this.bindWQ.get(boneName)!.clone().invert().multiply(aim));
          bone.add(mesh);
          built++;
        }
      }
    }
    this.handSegments = built;
  }
  private handSegments = 0;

  /* ---------------- cape ---------------- */

  private buildCape(pal: Palette): void {
    const capeMat = new THREE.MeshPhysicalMaterial({
      color: pal.cape ?? pal.suitDark, roughness: 0.62, metalness: 0.05,
      sheen: 0.65, sheenColor: new THREE.Color(pal.cape ?? pal.suitDark).multiplyScalar(1.5),
      side: THREE.DoubleSide, transparent: true, opacity: 0.96,
    });
    this.mats.push(capeMat);
    const anchor = new THREE.Group();
    const spine2 = this.bone("Spine2");
    const back = this.bindPos.get("Spine2")!.clone().add(V(0, 0.06, -0.13));
    anchor.position.copy(spine2.worldToLocal(back));
    anchor.quaternion.copy(this.bindWQ.get("Spine2")!.clone().invert());
    spine2.add(anchor);
    this.cape = anchor;

    const W = 0.34, SEG = 4;
    let parent: THREE.Group = anchor;
    for (let i = 0; i < 5; i++) {
      const g = new THREE.Group();
      g.position.y = i === 0 ? 0 : -0.24;
      parent.add(g);
      const t = i / 4;
      const w = W * (0.72 + t * 0.55);
      const len = 0.26;
      const shape = new THREE.PlaneGeometry(w, len, SEG, 1);
      const p = shape.attributes.position;
      for (let k = 0; k < p.count; k++) {
        const x = p.getX(k);
        p.setZ(k, -Math.abs(x) * 0.28 - t * 0.05);
      }
      shape.computeVertexNormals();
      this.geos.push(shape);
      const m = new THREE.Mesh(shape, capeMat);
      m.position.y = -len / 2;
      g.add(m);
      this.capeSegs.push(g);
      this.capeAng.push(0);
      parent = g;
    }
  }

  /* ---------------- aura ---------------- */

  private buildAura(): void {
    this.auraMat = new THREE.MeshBasicMaterial({
      color: 0xffa33c, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide,
    });
    this.aura = new THREE.Mesh(new THREE.SphereGeometry(1.05, 18, 14), this.auraMat);
    this.geos.push(this.aura.geometry);
    this.aura.position.y = 1.05;
    this.aura.scale.set(0.85, 1.35, 0.85);
    this.aura.visible = false;
    this.group.add(this.aura);
  }

  /* ---------------- mocap clips ---------------- */

  private initClips(): void {
    this.mixer = new THREE.AnimationMixer(this.body);
    for (const name of Object.keys(HERO_CLIPS)) {
      const clip = this.mocapClip(name, HERO_CLIPS[name]);
      const act = this.mixer.clipAction(clip);
      act.enabled = true;
      act.setEffectiveWeight(0);
      act.play();
      this.actions[name] = act;
    }
    this.curAction = "idle";
    this.actions.idle?.setEffectiveWeight(1);
  }

  private mocapClip(name: string, def: MocapClip): THREE.AnimationClip {
    const tracks: THREE.KeyframeTrack[] = [];
    for (const [boneName, t] of Object.entries(def.tracks)) {
      // mixamo bone names contain ':' — quote them so PropertyBinding
      // doesn't parse the prefix as a directory path (same trick GLTFLoader uses)
      const trackNode = boneName.replace(/^mixamorig:/, "");
      const times = Array.from(decodeF32(t.tt));
      const quats = Array.from(decodeF32(t.qt));
      tracks.push(new THREE.QuaternionKeyframeTrack(trackNode + ".quaternion", times, quats));
      if (t.pt !== undefined && t.ptt !== undefined) {
        const ptimes = Array.from(decodeF32(t.ptt));
        const pys = decodeF32(t.pt);
        const bone = this.byName.get(trackNode)!;
        const vals: number[] = [];
        for (let k = 0; k < pys.length; k++) vals.push(bone.position.x, pys[k], bone.position.z);
        tracks.push(new THREE.VectorKeyframeTrack(trackNode + ".position", ptimes, vals));
      }
    }
    return new THREE.AnimationClip(name, def.dur, tracks);
  }

  /* ---------------- flight / hover pose targets ---------------- */

  private buildFlightPoses(): void {
    const put = (set: Map<string, THREE.Quaternion>, name: string, q: THREE.Quaternion) => set.set(name, q);

    // swept-back flight (fast): arms along the body toward the feet (-Z), legs together
    const F = this.flightPose;
    for (const [side, s] of [["L", 1], ["R", -1]] as [string, number][]) {
      const arm = `${side === "L" ? "Left" : "Right"}Arm`;
      const fore = `${side === "L" ? "Left" : "Right"}ForeArm`;
      const hand = `${side === "L" ? "Left" : "Right"}Hand`;
      const upLeg = `${side === "L" ? "Left" : "Right"}UpLeg`;
      const leg = `${side === "L" ? "Left" : "Right"}Leg`;
      const foot = `${side === "L" ? "Left" : "Right"}Foot`;
      put(F, arm, this.aimQ(arm, V(s * 0.16, -0.1, -0.98)));
      put(F, fore, this.aimQ(fore, V(s * 0.16, -0.06, -0.99)));
      put(F, hand, this.aimQ(hand, V(s * 0.14, -0.02, -0.99)));
      put(F, upLeg, this.aimQ(upLeg, V(s * 0.05, -0.94, -0.33)));
      put(F, leg, this.aimQ(leg, V(s * 0.04, -0.8, -0.6)));
      put(F, foot, this.aimQ(foot, V(s * 0.03, -0.8, -0.45)));
      put(F, `${side === "L" ? "Left" : "Right"}Shoulder`, this.eulerQ(`${side === "L" ? "Left" : "Right"}Shoulder`, 0, 0, -s * 0.18));
    }
    put(F, "Spine", this.eulerQ("Spine", 0.1, 0, 0));
    put(F, "Spine1", this.eulerQ("Spine1", 0.04, 0, 0));
    put(F, "Neck", this.eulerQ("Neck", -0.25, 0, 0));
    put(F, "Head", this.eulerQ("Head", -0.4, 0, 0));

    // hover (slow): arms slightly out + down, legs dangling
    const H = this.hoverPose;
    for (const s of [1, -1]) {
      const side = s > 0 ? "Left" : "Right";
      put(H, `${side}Arm`, this.aimQ(`${side}Arm`, V(s * 0.88, -0.42, -0.2)));
      put(H, `${side}ForeArm`, this.aimQ(`${side}ForeArm`, V(s * 0.8, -0.55, 0.25)));
      put(H, `${side}Hand`, this.aimQ(`${side}Hand`, V(s * 0.6, -0.75, 0.3)));
      put(H, `${side}UpLeg`, this.aimQ(`${side}UpLeg`, V(s * 0.12, -0.97, 0.2)));
      put(H, `${side}Leg`, this.aimQ(`${side}Leg`, V(s * 0.1, -0.85, 0.5)));
      put(H, `${side}Foot`, this.aimQ(`${side}Foot`, V(s * 0.08, -0.6, 0.8)));
      put(H, `${side}Shoulder`, this.eulerQ(`${side}Shoulder`, 0, 0, -s * 0.1));
    }
    put(H, "Spine", this.eulerQ("Spine", 0.06, 0, 0));
    put(H, "Neck", this.eulerQ("Neck", -0.12, 0, 0));
    put(H, "Head", this.eulerQ("Head", -0.12, 0, 0));
  }

  /* ================== public API (engine surface) ================== */

  /** main per-frame driver — call once per frame after physics */
  animate(dt: number, st: DriveState): void {
    this.t += dt;
    const raw = dt;

    /* --- locomotion mixer --- */
    this.flyW = st.flyK;
    this.flySpd = clamp(st.flat / 62, 0, 1);
    let want = "idle";
    if (st.grounded && this.flyW < 0.4) {
      if (st.gSpd > 5.5) want = "run";
      else if (st.gSpd > 0.4) want = "walk";
    }
    if (want !== this.curAction) {
      const from = this.actions[this.curAction];
      const to = this.actions[want];
      if (to && from) {
        to.setEffectiveTimeScale(1);
        to.reset().play();
        to.crossFadeFrom(from, 0.28, false);
      }
      this.curAction = want;
    }
    // time scale follows speed
    const act = this.actions[this.curAction];
    if (act) {
      act.setEffectiveTimeScale(
        this.curAction === "walk" ? clamp(st.gSpd / 1.6, 0.7, 1.6) :
        this.curAction === "run" ? clamp(st.gSpd / 7.5, 0.65, 1.35) : 1,
      );
    }
    for (const [n, a] of Object.entries(this.actions)) {
      const base = n === this.curAction ? 1 : 0;
      const target = base * (1 - this.flyW) * (1 - (this.clip ? this.clip.w * 0.75 : 0));
      a.setEffectiveWeight(lerp(a.getEffectiveWeight(), target, Math.min(1, raw * 8)));
    }
    this.mixer.update(raw);

    /* --- flight / hover layer --- */
    this.applyFlight(raw, st);

    /* --- stance overlays driven by state ---
     * the mixer rewrites bones every frame, so pose blending must be
     * weight-based (smoothed layer weights), never pose-accumulation. */
    const gTgt = st.blocking > 0.03 ? clamp(st.blocking, 0, 1) : 0;
    this.guardW += (gTgt - this.guardW) * Math.min(1, raw * (gTgt > this.guardW ? 12 : 9));
    const fTgt = st.punch && this.flyW < 0.5 ? 1 : 0;
    this.fightW += (fTgt - this.fightW) * Math.min(1, raw * (fTgt > this.fightW ? 8 : 9));
    if (this.guardW > 0.01) this.applyOverlayPose("guard", this.guardW);
    if (st.hurt > 0) this.applyOverlayPose("hurt", Math.min(1, st.hurt * 3));
    if (this.fightW > 0.01) this.applyOverlayPose("fight", this.fightW);

    /* --- action clips (IK punches etc.) --- */
    this.updateClip(raw);

    /* --- secondary: look, fingers, cape, flutter --- */
    this.applyLook(raw);
    this.applyCurl(raw);
    this.updateCape(raw, st.flat, this.t);
    this.applyFlutter(raw);
    this.updateFace(raw);
  }

  private applyFlight(raw: number, st: DriveState): void {
    if (this.flyW < 0.003) return;
    const spd = this.flySpd;

    // pose selection
    if (st.slam === "rise" || st.slam === "pdRise") {
      this.blendSpecial("slamUp", this.flyW);
      return;
    }
    if (st.slam === "dive" || st.slam === "pdDive" || st.slam === "stomp") {
      this.blendSpecial("slamDown", this.flyW);
      return;
    }
    if (st.cyclone) { this.blendSpecial("spin", this.flyW); return; }
    if (st.dash) { this.blendSpecial("dash", this.flyW); return; }
    if (st.cruise || st.punch) { this.blendSpecial("fist", this.flyW); return; }

    // swept vs hover blend by speed (smoothed selection, weight-based strength)
    this.hovMix += (clamp(spd * 1.3, 0, 1) - this.hovMix) * Math.min(1, raw * 3);
    const bones = new Set([...this.flightPose.keys(), ...this.hoverPose.keys()]);
    for (const name of bones) {
      const bone = this.byName.get(name);
      if (!bone) continue;
      const qF = this.flightPose.get(name);
      const qH = this.hoverPose.get(name);
      if (!qF || !qH) continue;
      const target = _q1.copy(qF).slerp(qH, 1 - this.hovMix);
      bone.quaternion.slerp(target, this.flyW);
    }
    // micro oscillation at speed
    if (spd > 0.2) {
      const sway = Math.sin(this.t * 1.7) * 0.05 * spd;
      const spine = this.bone("Spine");
      spine.quaternion.multiply(_q2.setFromEuler(_e1.set(sway * 0.4, sway * 0.5, 0)));
      const armL = this.bone("LeftArm");
      const armR = this.bone("RightArm");
      armL.quaternion.multiply(_q2.setFromEuler(_e1.set(0, 0, sway)));
      armR.quaternion.multiply(_q2.setFromEuler(_e1.set(0, 0, -sway)));
    }
  }

  /** special flight poses (slam/dash/cruise/spin) */
  private blendSpecial(name: string, w: number): void {
    const arms = (dirL: THREE.Vector3, dirR: THREE.Vector3, spineE?: [number, number, number], headE?: [number, number, number]) => {
      const k = Math.min(1, w);
      const bl = this.bone("LeftArm");
      const br = this.bone("RightArm");
      bl.quaternion.slerp(this.aimQ("LeftArm", dirL), k);
      br.quaternion.slerp(this.aimQ("RightArm", dirR), k);
      const fl = this.bone("LeftForeArm");
      const fr = this.bone("RightForeArm");
      fl.quaternion.slerp(this.aimQ("LeftForeArm", dirL), k);
      fr.quaternion.slerp(this.aimQ("RightForeArm", dirR), k);
      if (spineE) {
        this.bone("Spine").quaternion.slerp(this.eulerQ("Spine", ...spineE), k);
        this.bone("Spine1").quaternion.slerp(this.eulerQ("Spine1", spineE[0] * 0.6, 0, 0), k);
      }
      if (headE) {
        this.bone("Head").quaternion.slerp(this.eulerQ("Head", ...headE), k);
      }
    };
    switch (name) {
      case "slamUp": arms(V(0.18, 0.95, -0.15), V(-0.18, 0.95, -0.15), [-0.16, 0, 0], [-0.2, 0, 0]); break;
      case "slamDown": arms(V(0.2, -0.7, 0.66), V(-0.2, -0.7, 0.66), [0.22, 0, 0], [0.3, 0, 0]); break;
      case "spin": arms(V(0.98, 0.05, 0.1), V(-0.98, 0.05, 0.1), [0.06, 0, 0], [-0.08, 0, 0]); break;
      case "dash": arms(V(0.1, -0.12, -0.99), V(-0.1, -0.12, -0.99), [0.12, 0, 0], [-0.35, 0, 0]); break;
      case "fist": arms(V(0.16, -0.1, 0.98), V(-0.2, -0.25, -0.95), [-0.04, 0.12, 0], [-0.35, 0, 0]); break;
    }
  }

  /** stances layered over locomotion (guard/hurt/fight idle) */
  private applyOverlayPose(name: string, k: number): void {
    const s2 = "Spine2", s1 = "Spine1";
    if (name === "guard") {
      // arms up, fists before the chest
      const bl = this.bone("LeftArm");
      const br = this.bone("RightArm");
      const fl = this.bone("LeftForeArm");
      const fr = this.bone("RightForeArm");
      bl.quaternion.slerp(this.aimQ("LeftArm", V(0.35, -0.6, 0.7)), k);
      br.quaternion.slerp(this.aimQ("RightArm", V(-0.35, -0.6, 0.7)), k);
      fl.quaternion.slerp(this.aimQ("LeftForeArm", V(0.16, 0.25, 0.95)), k);
      fr.quaternion.slerp(this.aimQ("RightForeArm", V(-0.16, 0.25, 0.95)), k);
      this.bone(s1).quaternion.slerp(this.eulerQ(s1, 0.08, 0, 0), k);
    } else if (name === "hurt") {
      this.bone(s2).quaternion.slerp(this.eulerQ(s2, 0.24, 0.08, 0.1), k);
      this.bone(s1).quaternion.slerp(this.eulerQ(s1, 0.18, 0, 0), k);
      const bl = this.bone("LeftArm");
      const br = this.bone("RightArm");
      bl.quaternion.slerp(this.aimQ("LeftArm", V(0.3, -0.4, 0.55)), k);
      br.quaternion.slerp(this.aimQ("RightArm", V(-0.3, -0.4, 0.55)), k);
      this.bone("LeftUpLeg").quaternion.slerp(this.eulerQ("LeftUpLeg", 0.18, 0, 0), k);
      this.bone("RightUpLeg").quaternion.slerp(this.eulerQ("RightUpLeg", 0.18, 0, 0), k);
      this.bone("LeftLeg").quaternion.slerp(this.eulerQ("LeftLeg", 0.32, 0, 0), k);
      this.bone("RightLeg").quaternion.slerp(this.eulerQ("RightLeg", 0.32, 0, 0), k);
    } else if (name === "fist") {
      // cinematic fly-fist: right arm stretched forward
      const br = this.bone("RightArm");
      const fr = this.bone("RightForeArm");
      br.quaternion.slerp(this.aimQ("RightArm", V(-0.08, 0.1, 0.99)), k);
      fr.quaternion.slerp(this.aimQ("RightForeArm", V(-0.05, 0.05, 1)), k);
      const bl = this.bone("LeftArm");
      bl.quaternion.slerp(this.aimQ("LeftArm", V(0.2, -0.2, -0.95)), k);
    } else if (name === "fight") {
      const bl = this.bone("LeftArm");
      const br = this.bone("RightArm");
      const fl = this.bone("LeftForeArm");
      const fr = this.bone("RightForeArm");
      bl.quaternion.slerp(this.aimQ("LeftArm", V(0.42, -0.55, 0.5)), k * 0.7);
      br.quaternion.slerp(this.aimQ("RightArm", V(-0.38, -0.55, 0.6)), k * 0.7);
      fl.quaternion.slerp(this.aimQ("LeftForeArm", V(0.14, 0.1, 0.98)), k * 0.7);
      fr.quaternion.slerp(this.aimQ("RightForeArm", V(-0.1, 0.12, 0.98)), k * 0.7);
    }
  }

  /* ---------------- IK action clip player ---------------- */

  playClip(name: string, rate = 1): void {
    const def = (ACT_CLIPS as Record<string, ActClip>)[name];
    if (!def) return;
    this.clip = { def, t: 0, w: 0, rate: Math.max(0.2, rate) };
  }

  clipActive(): boolean { return this.clip !== null; }

  private updateClip(dt: number): void {
    const c = this.clip;
    if (!c) return;
    c.t += dt * c.rate;
    const k = c.t / c.def.dur;
    if (k >= 1) {
      c.w = Math.max(0, c.w - dt * 9);
      if (c.w <= 0.01) { this.clip = null; return; }
    } else {
      c.w = Math.min(1, c.w + dt * 26);
    }
    const key = this.sampleClip(Math.min(1, k), c.def.keys);
    const w = c.w;

    // torso rotations
    if (key.rot) {
      const map: Record<string, string> = {
        hips: "Hips", spine: "Spine", spine1: "Spine1",
        spine2: "Spine2", neck: "Neck", head: "Head",
        uplegL: "LeftUpLeg", legL: "LeftLeg", footL: "LeftFoot",
        uplegR: "RightUpLeg", legR: "RightLeg", footR: "RightFoot",
      };
      for (const [rk, boneName] of Object.entries(map)) {
        const e = (key.rot as any)[rk] as [number, number, number] | undefined;
        if (!e) continue;
        const bone = this.byName.get(boneName);
        if (!bone) continue;
        bone.quaternion.slerp(this.eulerQ(boneName, e[0], e[1], e[2]), w);
      }
    }
    // arms via 2-bone IK toward wrist targets
    if (key.wr) this.ikArm("Right", V(key.wr[0], key.wr[1], key.wr[2]), key.pr ? V(key.pr[0], key.pr[1], key.pr[2]) : undefined, w);
    if (key.wl) this.ikArm("Left", V(key.wl[0], key.wl[1], key.wl[2]), key.pl ? V(key.pl[0], key.pl[1], key.pl[2]) : undefined, w);
    // fingers
    if (key.curl !== undefined) this.curlT = lerp(this.curlT, key.curl, w);
  }

  private sampleClip(k: number, keys: ActKey[]): ActKey {
    if (k <= keys[0].t) return keys[0];
    for (let i = 0; i < keys.length - 1; i++) {
      const a = keys[i], b = keys[i + 1];
      if (k >= a.t && k <= b.t) {
        let u = (k - a.t) / Math.max(1e-5, b.t - a.t);
        u = u * u * (3 - 2 * u);
        const mix3 = (x?: number[], y?: number[]) =>
          x && y ? [x[0] + (y[0] - x[0]) * u, x[1] + (y[1] - x[1]) * u, x[2] + (y[2] - x[2]) * u] as [number, number, number] : (y ?? x) as [number, number, number] | undefined;
        const rot: any = {};
        if (a.rot || b.rot) {
          const bones = new Set([...Object.keys(a.rot ?? {}), ...Object.keys(b.rot ?? {})]);
          for (const bn of bones) rot[bn] = mix3((a.rot as any)?.[bn], (b.rot as any)?.[bn]);
        }
        return {
          t: k,
          wr: mix3(a.wr, b.wr),
          wl: mix3(a.wl, b.wl),
          pr: mix3(a.pr, b.pr),
          pl: mix3(a.pl, b.pl),
          rot,
          curl: a.curl !== undefined || b.curl !== undefined ? lerp(a.curl ?? 0, b.curl ?? 0, u) : undefined,
        };
      }
    }
    return keys[keys.length - 1];
  }

  /** 2-bone IK: shoulder→elbow→wrist toward a body-space target */
  private ikArm(side: "Left" | "Right", target: THREE.Vector3, pole?: THREE.Vector3, w = 1): void {
    const armN = `${side}Arm`;
    const foreN = `${side}ForeArm`;
    const handN = `${side}Hand`;
    const S = this.bindPos.get(armN)!.clone();
    const E0 = this.bindPos.get(foreN)!.clone();
    const W0 = this.bindPos.get(handN)!.clone();
    const L1 = S.distanceTo(E0);
    const L2 = E0.distanceTo(W0);
    const T = target.clone();
    const d = clamp(S.distanceTo(T), Math.abs(L1 - L2) + 0.01, L1 + L2 - 0.01);
    // direction
    const dir = T.clone().sub(S).normalize();
    // elbow: law of cosines + pole
    const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
    const poleDir = (pole ?? V(side === "Left" ? 0.6 : -0.6, -0.55, -0.35)).clone().normalize();
    // basis: dir + perpendicular from pole
    const perp = poleDir.clone().sub(dir.clone().multiplyScalar(poleDir.dot(dir)));
    if (perp.lengthSq() < 1e-6) perp.set(0, -1, 0).sub(dir.clone().multiplyScalar(-dir.y));
    perp.normalize();
    const E = S.clone().addScaledVector(dir, a).addScaledVector(perp, h);

    const w2 = clamp(w, 0, 1);
    this.bone(armN).quaternion.slerp(this.aimQ(armN, E.clone().sub(S).normalize()), w2);
    this.bone(foreN).quaternion.slerp(this.aimQ(foreN, T.clone().sub(E).normalize()), w2);
    this.bone(handN).quaternion.slerp(this.aimQ(handN, dir), w2);
  }

  /* ---------------- face / eyes / aura ---------------- */

  setExpression(mode: "neutral" | "focus" | "anger" | "pain" | "fly" | "surprise"): void {
    const T = this.faceTgt;
    switch (mode) {
      case "focus": T.lift = 0; T.furrow = 0.3; T.lid = 0.74; T.press = 0.55; T.open = 0; break;
      case "anger": T.lift = -0.01; T.furrow = 0.55; T.lid = 0.88; T.press = 0.75; T.open = 0.06; break;
      case "pain": T.lift = 0.02; T.furrow = -0.2; T.lid = 0.4; T.press = 0.2; T.open = 0.55; break;
      case "fly": T.lift = 0; T.furrow = 0.18; T.lid = 0.62; T.press = 0.65; T.open = 0.04; break;
      case "surprise": T.lift = 0.03; T.furrow = -0.1; T.lid = 1.25; T.press = 0.05; T.open = 0.3; break;
      default: T.lift = 0; T.furrow = 0; T.lid = 1; T.press = 0.12; T.open = 0;
    }
  }

  updateFace(dt: number): void {
    const C = this.faceCur, T = this.faceTgt;
    const k = Math.min(1, dt * 9);
    C.lift += (T.lift - C.lift) * k;
    C.furrow += (T.furrow - C.furrow) * k;
    C.lid += (T.lid - C.lid) * k;
    C.press += (T.press - C.press) * k;
    C.open += (T.open - C.open) * k;

    this.blinkT -= dt;
    if (this.blinkT <= 0) this.blinkT = 2.2 + Math.random() * 3.4;
    const wantBlink = this.blinkT < 0.13 ? 1 : 0;
    this.blinkV += (wantBlink - this.blinkV) * Math.min(1, dt * 18);

    for (const [b, sx] of [[this.browL, -1], [this.browR, 1]] as [THREE.Group, number][]) {
      if (!b) continue;
      b.position.y = 0.062 + C.lift;
      b.rotation.z = -sx * C.furrow * 0.5;
    }
    const lidClose = Math.max(1 - C.lid, this.blinkV);
    for (const l of [this.lidL, this.lidR]) {
      if (!l) continue;
      l.rotation.x = -0.5 + lidClose * 1.45;
      l.position.y = 0.022 + lidClose * 0.004;
    }
    if (this.mouthU && this.mouthL && this.mouthU.visible) {
      this.mouthU.scale.y = Math.max(0.25, 1 - C.press * 0.55);
      this.mouthL.scale.y = Math.max(0.3, 1 - C.press * 0.35);
      this.mouthL.position.y = -0.083 - C.open * 0.028;
      this.mouthL.rotation.x = C.open * 0.5;
    }

    if (this.squashV > 0.001) {
      this.squashV *= Math.exp(-6 * dt);
      const q = this.squashV;
      this.body.scale.set(1 + q * 0.45, 1 - q * 0.5, 1 + q * 0.3);
    } else if (this.body.scale.x !== 1) {
      this.body.scale.set(1, 1, 1);
    }
  }

  squash(v: number): void {
    this.squashV = Math.max(this.squashV, Math.min(0.5, v));
  }

  setEyeGlow(color: number, intensity: number): void {
    if (!this.eyeMat) return;
    this.eyeMat.color.setHex(color);
    this.eyeMat.emissive.setHex(color);
    this.eyeMat.emissiveIntensity = intensity;
  }

  setAura(on: boolean, color: number, strength: number): void {
    if (!this.aura || !this.auraMat) return;
    this.aura.visible = on && strength > 0.001;
    this.auraMat.color.setHex(color);
    this.auraMat.opacity = strength;
  }

  /* ---------------- fingers / look / cape / flutter ---------------- */

  setCurl(v: number): void {
    this.curlT = v;
  }

  private applyCurl(dt: number): void {
    this.curlCur = lerp(this.curlCur, this.curlT, Math.min(1, dt * 10));
    const v = this.curlCur;
    // curl strength: relaxed (0.15) lets mocap fingers through, a fist overrides
    const k = clamp(v * 1.6, 0, 1);
    if (k < 0.01) return;
    for (const side of ["Left", "Right"]) {
      for (const f of ["Thumb", "Index", "Middle", "Ring", "Pinky"]) {
        for (let j = 1; j <= 3; j++) {
          const name = `${side}Hand${f}${j}`;
          const bone = this.byName.get(name);
          if (!bone) continue;
          const base = this.bindQ.get(name)!;
          const amt = (f === "Thumb" ? v * 0.55 : v * (j === 1 ? 0.85 : 1)) * k;
          // curl axis: rotate the finger toward the palm (palms face down in bind)
          const axisWorld = this.bindY.get(name)!.clone().cross(_axis.set(0, -1, 0)).normalize();
          const axisLocal = axisWorld.applyQuaternion(this.bindWQ.get(name)!.clone().invert());
          _q2.setFromAxisAngle(axisLocal, amt);
          bone.quaternion.slerp(_q1.copy(base).multiply(_q2), k);
        }
      }
    }
  }
  private curlCur = 0;

  lookAt(target: THREE.Vector3 | null, k: number): void {
    this.lookTarget = target;
    this.lookK = Math.max(this.lookK ?? 0, k);
  }
  private lookK = 0;

  private applyLook(_dt: number): void {
    const k = Math.max(0.02, this.lookK ?? 0);
    this.lookK = 0;
    const head = this.bone("Head");
    const neck = this.bone("Neck");
    let yawT = 0, pitchT = 0;
    if (this.lookTarget) {
      const local = this.group.worldToLocal(this.lookTarget.clone());
      const headPos = this.bindPos.get("Head")!;
      const d = local.sub(headPos);
      yawT = clamp(Math.atan2(d.x, Math.max(0.15, d.z)), -0.65, 0.65);
      pitchT = clamp(-Math.atan2(d.y, Math.hypot(d.x, d.z)), -0.4, 0.45) * 0.8;
    }
    this.lookYaw += (yawT - this.lookYaw) * k;
    this.lookPitch += (pitchT - this.lookPitch) * k;
    // layered on top of whatever the clips did
    neck.quaternion.multiply(_q2.setFromEuler(_e1.set(this.lookPitch * 0.45, this.lookYaw * 0.5, 0)));
    head.quaternion.multiply(_q2.setFromEuler(_e1.set(this.lookPitch * 0.55, this.lookYaw * 0.5, 0)));
  }

  addFlutter(_t: number, amount: number): void {
    this.flutterAmt = amount;
  }

  private applyFlutter(_dt: number): void {
    const a = this.flutterAmt;
    const t = this.t;
    if (a > 0.001) {
      const spine = this.bone("Spine1");
      spine.quaternion.multiply(_q2.setFromEuler(_e1.set(0, Math.sin(t * 3.1) * 0.026 * a, 0)));
      const neck = this.bone("Neck");
      neck.quaternion.multiply(_q2.setFromEuler(_e1.set(0, 0, Math.sin(t * 2.4) * 0.03 * a)));
      const hips = this.bone("Hips");
      hips.quaternion.multiply(_q2.setFromEuler(_e1.set(0, Math.sin(t * 1.9) * 0.012 * a, 0)));
    }
    // breathing: subtle chest scale via Spine2 rotation
    const breath = Math.sin(t * 1.7) * 0.5 + 0.5;
    this.bone("Spine2").quaternion.multiply(_q2.setFromEuler(_e1.set(breath * 0.02, 0, 0)));
  }

  private updateCape(dt: number, localSpeed: number, t: number): void {
    if (!this.cape) return;
    const target = Math.min(1.4, localSpeed * 0.022);
    for (let i = 0; i < this.capeSegs.length; i++) {
      const g = this.capeSegs[i];
      const want = target * (0.5 + i * 0.14) + Math.sin(t * 5.2 + i * 0.9) * (0.05 + target * 0.1);
      this.capeAng[i] += (want - this.capeAng[i]) * Math.min(1, dt * 7);
      g.rotation.x = this.capeAng[i];
      g.rotation.z = Math.sin(t * 3.4 + i * 0.8) * 0.055 * (0.4 + target);
      g.rotation.y = Math.sin(t * 2.2 + i * 0.5) * 0.04 * (0.3 + target);
    }
  }

  /* ---------------- misc compat ---------------- */

  /** screenshot/test helper: snap to a named pose immediately */
  setPoseImmediate(name: string): void {
    switch (name) {
      case "fly": this.flyW = 1; this.flySpd = 1; this.applyFlightStatic(this.flightPose); break;
      case "hover": this.flyW = 1; this.flySpd = 0; this.applyFlightStatic(this.hoverPose); break;
      case "stand": this.flyW = 0; this.resetBones(); break;
      case "guard": this.applyOverlayPose("guard", 1); break;
      case "punch": this.ikArm("Right", V(0.12, 1.42, 0.78), undefined, 1); break;
      case "fist": this.blendSpecial("fist", 1); break;
      case "spin": this.blendSpecial("spin", 1); break;
      default: this.resetBones();
    }
    this.body.updateMatrixWorld(true);
  }

  private applyFlightStatic(set: Map<string, THREE.Quaternion>): void {
    for (const [name, q] of set) {
      const bone = this.byName.get(name);
      if (bone) bone.quaternion.copy(q);
    }
  }

  private resetBones(): void {
    for (const b of this.bones) b.quaternion.copy(this.bindQ.get(b.name)!);
    for (const b of this.bones) b.position.copy(this.bindPosLocal.get(b.name)!);
  }
  private bindPosLocal = new Map<string, THREE.Vector3>();

  /** stance overlay applied immediately (cinematic orbit + hurt knock paths call this per frame) */
  blendPose(name: string, k: number): void {
    if (k <= 0) return;
    this.applyOverlayPose(name, k);
  }

  get bonesCount(): number { return this.bones.length; }
  get handFingerSegments(): number { return this.handSegments; }
  get mixerActions(): string[] { return Object.keys(this.actions); }

  dispose(): void {
    this.mixer.stopAllAction();
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
  }
}

/* scratch objects (avoid per-frame allocation) */
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e1 = new THREE.Euler();
const _axis = new THREE.Vector3();
