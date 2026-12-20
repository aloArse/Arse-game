#!/usr/bin/env node
/**
 * Extracts the Mixamo skeleton + mocap locomotion clips from Xbot.glb
 * (three.js examples, Mixamo license) into a precompiled TypeScript data
 * module: src/game3d/heroRigData.ts
 *
 * Why: the game builds as a single self-contained index.html with no CDN or
 * async asset loading. Precompiling the rig data keeps construction
 * synchronous (Engine boots as today) while still shipping a real
 * professionally-rigged humanoid skeleton with real motion-capture
 * animations.
 *
 * Usage: node scripts/extract-hero-rig.mjs  (expects /tmp/models/Xbot.glb,
 * or re-download: gh api repos/mrdoob/three.js/contents/examples/models/gltf/Xbot.glb
 * -H "Accept: application/vnd.github.raw" > /tmp/models/Xbot.glb)
 */
import { readFileSync, writeFileSync } from "node:fs";

const GLB = process.argv[2] ?? "/tmp/models/Xbot.glb";
const OUT = process.argv[3] ?? "src/game3d/heroRigData.ts";
const KEEP_CLIPS = ["idle", "walk", "run"];

const buf = readFileSync(GLB);
const jsonLen = buf.readUInt32LE(12);
const json = JSON.parse(buf.slice(20, 20 + jsonLen).toString());
const bin = buf.slice(20 + jsonLen + 8);

const readAcc = (ai, type) => {
  const a = json.accessors[ai];
  const bv = json.bufferViews[a.bufferView];
  const off = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const step = type === "VEC3" ? 3 : type === "VEC4" ? 4 : 1;
  const out = new Float32Array(a.count * step);
  for (let i = 0; i < a.count * step; i++) out[i] = bin.readFloatLE(off + i * 4);
  return { data: out, count: a.count, step };
};

/* ---- world-space bind transforms (column-major 4x4) ---- */
const mul = (a, b) => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
};
const trs = (t, q, s) => {
  const [x, y, z, w] = q;
  const m = [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
    t[0], t[1], t[2], 1,
  ];
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] *= s[c];
  return m;
};
const world = {};
const byName = {};
json.nodes.forEach((n, i) => (byName[n.name] = i));
const walkNodes = (i, parentM) => {
  const n = json.nodes[i];
  const m = mul(parentM, trs(n.translation ?? [0, 0, 0], n.rotation ?? [0, 0, 0, 1], n.scale ?? [1, 1, 1]));
  world[i] = m;
  (n.children ?? []).forEach((ch) => walkNodes(ch, m));
};
json.scenes[0].nodes.forEach((r) => walkNodes(r, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]));

/* ---- bone list (skinning joints) ---- */
const skin = json.skins[0];
const jointNodeIdx = skin.joints;
const bones = jointNodeIdx.map((ni) => {
  const n = json.nodes[ni];
  const parentJoint = jointNodeIdx.indexOf((n.children ?? []).find((c) => jointNodeIdx.includes(c)) ?? -1);
  // parent = nearest ancestor joint
  let p = -1;
  const seen = new Set();
  const findParent = (cur, target) => {
    for (let j = 0; j < jointNodeIdx.length; j++) {
      if (seen.has(j)) continue;
    }
  };
  // simpler: walk up via parent map
  return { ni, name: n.name, n };
});
// build parent by scanning hierarchy: a joint's parent is the closest ancestor that is a joint
const parentOf = {};
json.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => (parentOf[c] = i)));
const boneList = jointNodeIdx.map((ni, idx) => {
  let p = parentOf[ni];
  while (p !== undefined && !jointNodeIdx.includes(p)) p = parentOf[p];
  return {
    idx,
    name: json.nodes[ni].name,
    parent: p === undefined ? -1 : jointNodeIdx.indexOf(p),
    t: json.nodes[ni].translation ?? [0, 0, 0],
    q: json.nodes[ni].rotation ?? [0, 0, 0, 1],
    s: json.nodes[ni].scale ?? [1, 1, 1],
  };
});

/* ---- sanity: world bind positions in cm ---- */
const wpos = (name) => {
  const i = byName[name];
  return [world[i][12], world[i][13], world[i][14]];
};
const H = wpos("mixamorig:Hips");
console.log("Hips (cm):", H.map((v) => v.toFixed(1)).join(","));
console.log("HeadTop (cm):", wpos("mixamorig:HeadTop_End").map((v) => v.toFixed(1)).join(","));
console.log("LeftHand (cm):", wpos("mixamorig:LeftHand").map((v) => v.toFixed(1)).join(","));
console.log("LeftFoot (cm):", wpos("mixamorig:LeftFoot").map((v) => v.toFixed(1)).join(","));
console.log("bones:", boneList.length, "| roots:", boneList.filter((b) => b.parent === -1).length);

/* ---- clips ---- */
const b64 = (f32) => Buffer.from(new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength)).toString("base64");
const clips = {};
for (const name of KEEP_CLIPS) {
  const an = json.animations.find((a) => a.name === name);
  if (!an) throw new Error("missing clip " + name);
  const tracks = {};
  let duration = 0;
  for (const ch of an.channels) {
    const boneName = json.nodes[ch.target.node].name;
    const s = an.samplers[ch.sampler];
    const times = readAcc(s.input, "SCALAR");
    const out = readAcc(s.output, ch.target.path === "translation" ? "VEC3" : ch.target.path === "rotation" ? "VEC4" : "VEC3");
    duration = Math.max(duration, times.data[times.count - 1]);
    if (ch.target.path === "rotation") {
      const tr = (tracks[boneName] ??= {});
      tr.tt = b64(times.data);
      tr.qt = b64(out.data);
    } else if (ch.target.path === "translation") {
      // keep only the vertical bob; strip root drift so the clip loops in place
      // (values are in cm — same local units as bone translations)
      const p = new Float32Array(out.count);
      let hasY = false;
      for (let k = 0; k < out.count; k++) {
        const y = out.data[k * 3 + 1] / 100;
        if (Math.abs(y) > 1e-4) hasY = true;
        p[k] = y;
      }
      if (hasY) (tracks[boneName] ??= {}).pt = b64(p), (tracks[boneName].ptt = b64(times.data));
    }
    // scale tracks dropped (bind scale is uniform)
  }
  clips[name] = { dur: +duration.toFixed(4), tracks };
}

/* ---- emit ---- */
const emit = `// AUTO-GENERATED by scripts/extract-hero-rig.mjs — DO NOT EDIT BY HAND.
// Source: Mixamo skeleton + mocap clips (via three.js examples Xbot.glb, Mixamo license).
// Units converted cm → m. Skeleton binds in T-pose.
/* eslint-disable */

const dec = (s: string): Float32Array => {
  const b = atob(s);
  const a = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
  return new Float32Array(a.buffer);
};
export const decodeF32 = dec;

export interface BoneDef { name: string; parent: number; t: [number, number, number]; q: [number, number, number, number]; }
export interface MocapClip { dur: number; tracks: Record<string, { tt: string; qt: string; pt?: string; ptt?: string }>; }

export const HERO_BONES: BoneDef[] = ${JSON.stringify(boneList.map((b) => ({ name: b.name, parent: b.parent, t: b.t.map((v) => +(v / 100).toFixed(5)), q: b.q.map((v) => +v.toFixed(6)) })))};

export const HERO_CLIPS: Record<string, MocapClip> = ${JSON.stringify(clips)};
`;
writeFileSync(OUT, emit);
console.log("wrote", OUT, (emit.length / 1024).toFixed(0) + "KB");
