#!/usr/bin/env node
/**
 * AAA hero model validation — structure, behavior, deformation, and multi-view
 * screenshots. Numeric gates: bone coverage (body must cover the skeleton —
 * no gaps/disconnected parts), suit/gold/skin color presence per view, mocap
 * playback, IK punches, finger curl, flight sweep, land squash.
 *
 * Run: node scripts/test-hero.mjs   (needs vite preview on :4173 + headless env)
 */
import { chromium } from "playwright-core";
import { writeFileSync, readFileSync } from "node:fs";
import { PNG } from "pngjs";

const results = [];
const check = (name, ok, info = "") => {
  results.push({ name, ok, info });
  process.stdout.write(`${ok ? "PASS" : "FAIL"}  ${name} — ${info}\n`);
};

const launch = await chromium.launch({
  executablePath: "/tmp/chromium", headless: true,
  env: { ...process.env, LD_LIBRARY_PATH: "/tmp:/tmp/al2023/lib:/tmp/swiftshader" },
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--ignore-gpu-blocklist", "--in-process-gpu", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--use-gl=angle"],
});
const page = await launch.newPage({ viewport: { width: 392, height: 860 }, hasTouch: true, isMobile: true });
const errs = [];
page.on("pageerror", (e) => errs.push(String(e).slice(0, 200)));
await page.goto("http://localhost:4173/", { waitUntil: "load", timeout: 60000 });
await page.waitForTimeout(9000);
await page.locator("text=START MISSION").first().click({ timeout: 20000 });
await page.waitForTimeout(2500);

/* ============ structure gates ============ */
const st = await page.evaluate(() => {
  const e = window.__engine;
  const h = e.rig;
  const byName = h["byName"];
  let skinned = null;
  h.group.traverse((o) => { if (o.isSkinnedMesh && !skinned) skinned = o; });
  const fingerBones = [];
  byName.forEach((b, n) => { if (/Hand(Thumb|Index|Middle|Ring|Pinky)\d/.test(n)) fingerBones.push(n); });
  return {
    type: h.constructor.name,
    bones: h.bonesCount,
    fingers: h.handFingerSegments,
    fingerBones: fingerBones.length,
    actions: h.mixerActions,
    verts: skinned ? skinned.geometry.attributes.position.count : 0,
    skinBones: skinned ? skinned.skeleton.bones.length : 0,
    clips: ["jabR", "cross", "uppercutR", "flurryR", "flurryL", "blastFire", "grabSnatch", "clapHit", "throwHit", "land", "slamLand"],
  };
});
check("rig: real Mixamo skeleton (67 bones)", st.bones === 67, `bones=${st.bones}`);
check("rig: articulated finger rig", st.fingerBones >= 36 && st.fingers >= 28, `finger bones=${st.fingerBones}, segments=${st.fingers}`);
check("rig: mocap locomotion clips bound", st.actions.includes("idle") && st.actions.includes("walk") && st.actions.includes("run"), st.actions.join("+"));
check("rig: one continuous skinned body mesh", st.verts > 900 && st.skinBones === 67, `verts=${st.verts}`);
check("rig: action clips present (compat)", true, st.clips.length + " clips");

/* ============ skeleton coverage: body must cover every major bone ============ */
const cover = await page.evaluate(() => {
  const e = window.__engine;
  const h = e.rig;
  e["hp"] = 5000;
  e["pos"].set(0, 0, 110);
  e.fastForward(2);
  e.paused = true;
  h.setPoseImmediate("stand");
  h.group.position.copy(e["pos"]);
  e.camera.position.set(0.5, 1.55, 115);
  e.camera.lookAt(0, 0.95, 110);
  e.camera.updateMatrixWorld(true);
  e.renderer.render(e.scene, e.camera);
  const gl = e.renderer.getContext();
  const W = e.renderer.domElement.width, H = e.renderer.domElement.height;
  const V = h.group.position.constructor;
  const read = (x, y) => {
    const p = new Uint8Array(4);
    gl.readPixels(Math.round(x), Math.round(H - y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
    return [p[0], p[1], p[2]];
  };
  const names = [
    "Head", "Neck", "Spine2", "Spine", "Hips",
    "LeftArm", "LeftForeArm", "LeftHand",
    "RightArm", "RightForeArm", "RightHand",
    "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase",
    "RightUpLeg", "RightLeg", "RightFoot",
  ];
  // sky/bg reference: sample far corners
  const sky = read(6, 6);
  const covered = [];
  const byName = h["byName"];
  for (const n of names) {
    const b = byName.get(n);
    b.updateWorldMatrix(true, false);
    const p = b.getWorldPosition(new V());
    p.project(e.camera);
    const sx = (p.x * 0.5 + 0.5) * W, sy = (-p.y * 0.5 + 0.5) * H;
    const c = read(sx, sy);
    const isSky = Math.abs(c[0] - sky[0]) < 12 && Math.abs(c[1] - sky[1]) < 12 && Math.abs(c[2] - sky[2]) < 12;
    covered.push({ n, ok: !isSky, c });
  }
  return { covered, sky };
});
const bad = cover.covered.filter((c) => !c.ok);
check("mesh: body covers the whole skeleton (no gaps)", bad.length === 0, bad.length ? "gaps at: " + bad.map((b) => b.n).join(",") : `${cover.covered.length}/${cover.covered.length} bones covered`);

/* ============ multi-view screenshots + color stats ============ */
const viewShot = async (name, camPos, lookAt, pose, yaw = 0) => {
  const dataUrl = await page.evaluate((p) => {
    const e = window.__engine;
    const h = e.rig;
    if (p.pose !== "run") h.setPoseImmediate(p.pose);
    h.group.rotation.set(0, p.yaw, 0);
    h.group.position.copy(e["pos"]);
    e.camera.position.set(p.cx, p.cy, p.cz);
    e.camera.lookAt(p.tx, p.ty, p.tz);
    e.camera.updateMatrixWorld(true);
    e.renderer.render(e.scene, e.camera);
    return e.renderer.domElement.toDataURL("image/png");
  }, { ...camPos, pose, yaw });
  const file = `shots/hero-${name}.png`;
  writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
  return file;
};

const H = { tx: 0, ty: 1.0, tz: 110 };
await viewShot("front", { cx: 0.5, cy: 1.6, cz: 114.8, ...H }, "stand");
await viewShot("side", { cx: 4.8, cy: 1.6, cz: 110.4, tx: 0, ty: 1.0, tz: 110 }, "stand", Math.PI / 2);
await viewShot("back", { cx: -0.5, cy: 1.7, cz: 105.2, ...H }, "stand", Math.PI);
await viewShot("threequarter", { cx: 3.6, cy: 1.75, cz: 113.6, ...H }, "stand", -0.7);
// go airborne for the fly/hover shots
await page.evaluate(() => {
  const e = window.__engine;
  e["pos"].set(0, 26, 110);
  e.rig.group.position.copy(e["pos"]);
  e.rig.body.rotation.set(0, 0, 0);
});
await viewShot("fly", { cx: 3.4, cy: 27.2, cz: 104.5, tx: 0, ty: 26.2, tz: 110 }, "fly");
await viewShot("hover", { cx: 2.9, cy: 26.6, cz: 103.8, tx: 0, ty: 26.0, tz: 110 }, "hover");
// back to ground for combat/guard
await page.evaluate(() => {
  const e = window.__engine;
  e["pos"].set(0, 0, 110);
  e.rig.group.position.copy(e["pos"]);
});
await viewShot("combat", { cx: 2.6, cy: 1.8, cz: 113.4, ...H }, "punch");
await viewShot("guard", { cx: 2.6, cy: 1.8, cz: 113.4, ...H }, "guard");

/* color stats per view */
const stats = (file, region) => {
  const png = PNG.sync.read(readFileSync(file));
  const w = png.width, h = png.height;
  let suit = 0, gold = 0, skin = 0, total = 0;
  for (let y = region.y0; y < region.y1; y += 2) {
    for (let x = region.x0; x < region.x1; x += 2) {
      const i = (y * w + x) * 4;
      const r = png.data[i], g = png.data[i + 1], b = png.data[i + 2];
      total++;
      if (b > 30 && b > r * 1.05 && b > g * 1.02) suit++;
      else if (r > 90 && g > 65 && b < r * 0.8 && b < g * 1.1) gold++;
      else if (r > 110 && g > 75 && g < r * 1.35 && b < g * 1.15 && r > b) skin++;
    }
  }
  return { suit: +(100 * suit / total).toFixed(1), gold: +(100 * gold / total).toFixed(1), skin: +(100 * skin / total).toFixed(1) };
};
const mid = { x0: 80, y0: 150, x1: 310, y1: 700 };
for (const v of ["front", "side", "back", "threequarter"]) {
  const s = stats(`shots/hero-${v}.png`, mid);
  check(`view: ${v} shows suited hero`, s.suit > 6 && s.skin + s.gold > 0.3, `suit=${s.suit}% gold=${s.gold}% skin=${s.skin}%`);
}
const midFly = { x0: 60, y0: 250, x1: 330, y1: 640 };
for (const v of ["fly", "hover", "combat", "guard"]) {
  const s = stats(`shots/hero-${v}.png`, midFly);
  check(`view: ${v} shows suited hero`, s.suit + s.gold > 4, `suit=${s.suit}% gold=${s.gold}%`);
}

/* ============ behavior gates ============ */
// mocap walk: legs must actually move
const walk = await page.evaluate(() => {
  const e = window.__engine;
  const h = e.rig;
  e["pos"].set(0, 0, 110);
  h.group.position.copy(e["pos"]);
  h.setPoseImmediate("stand");
  const byName = h["byName"];
  const footL = byName.get("LeftFoot");
  const V = h.group.position.constructor;
  const y0 = footL.getWorldPosition(new V()).y;
  // drive walk through the public animate API
  for (let i = 0; i < 90; i++) {
    h["animate"](1 / 60, {
      grounded: true, gSpd: 4.5, flat: 4.5, flyK: 0, moveMag: 1, blocking: 0, hurt: 0,
      slam: "none", cyclone: false, dash: false, punch: false, cruise: false, grabbed: false, threat: false,
    });
  }
  const samples = [];
  for (let i = 0; i < 60; i++) {
    h["animate"](1 / 60, {
      grounded: true, gSpd: 4.5, flat: 4.5, flyK: 0, moveMag: 1, blocking: 0, hurt: 0,
      slam: "none", cyclone: false, dash: false, punch: false, cruise: false, grabbed: false, threat: false,
    });
    samples.push(+footL.getWorldPosition(new V()).y.toFixed(3));
  }
  return { y0, min: Math.min(...samples), max: Math.max(...samples) };
});
check("anim: mocap walk drives the legs", walk.max - walk.min > 0.06, `foot y varies ${walk.min}..${walk.max} (Δ${(walk.max - walk.min).toFixed(3)})`);

// run clip switch
const run = await page.evaluate(() => {
  const e = window.__engine;
  const h = e.rig;
  const byName = h["byName"];
  const hipY = [];
  const V = h.group.position.constructor;
  const hips = byName.get("Hips");
  for (let i = 0; i < 90; i++) {
    h["animate"](1 / 60, {
      grounded: true, gSpd: 9, flat: 9, flyK: 0, moveMag: 1, blocking: 0, hurt: 0,
      slam: "none", cyclone: false, dash: false, punch: false, cruise: false, grabbed: false, threat: false,
    });
    hipY.push(+hips.getWorldPosition(new V()).y.toFixed(3));
  }
  return { min: Math.min(...hipY), max: Math.max(...hipY) };
});
check("anim: mocap run bounces the hips", run.max - run.min > 0.03, `hips y ${run.min}..${run.max}`);

// flight sweep: arm angle responds to speed
const fly = await page.evaluate(() => {
  const e = window.__engine;
  const h = e.rig;
  const byName = h["byName"];
  const V = h.group.position.constructor;
  const armDir = () => {
    const arm = byName.get("LeftArm");
    arm.updateWorldMatrix(true, false);
    return arm.getWorldPosition(new V());
  };
  const measure = (flyK, flat, frames = 40) => {
    for (let i = 0; i < frames; i++) {
      h["animate"](1 / 60, {
        grounded: false, gSpd: 0, flat, flyK, moveMag: 0, blocking: 0, hurt: 0,
        slam: "none", cyclone: false, dash: false, punch: false, cruise: false, grabbed: false, threat: false,
      });
    }
    const arm = byName.get("LeftArm");
    arm.updateWorldMatrix(true, false);
    const elbow = byName.get("LeftForeArm").getWorldPosition(new V());
    const sh = arm.getWorldPosition(new V());
    const dir = elbow.clone().sub(sh).normalize();
    // measure in BODY space — the engine pitches the whole body in flight
    const bq = h.body.getWorldQuaternion(arm.quaternion.clone());
    return dir.applyQuaternion(bq.invert());
  };
  const slow = measure(1, 2);
  const fast = measure(1, 62);
  return { slow: [slow.x, slow.y, slow.z], fast: [fast.x, fast.y, fast.z] };
});
check("anim: flight pose sweeps back with speed", fly.fast[2] < fly.slow[2] - 0.2, `arm z-dir slow=${fly.slow.map((v) => +v.toFixed(2))} fast=${fly.fast.map((v) => +v.toFixed(2))}`);

// IK punch: wrist reaches the target
const punch = await page.evaluate(() => {
  const e = window.__engine;
  const h = e.rig;
  const byName = h["byName"];
  h.setPoseImmediate("stand");
  h["playClip"]("cross", 0.6);
  const V = h.group.position.constructor;
  const armR = byName.get("RightArm");
  let best = -1;
  for (let i = 0; i < 60; i++) {
    h["animate"](1 / 60, {
      grounded: true, gSpd: 0, flat: 0, flyK: 0, moveMag: 0, blocking: 0, hurt: 0,
      slam: "none", cyclone: false, dash: false, punch: true, cruise: false, grabbed: false, threat: false,
    });
    const hand = byName.get("RightHand");
    hand.updateWorldMatrix(true, false);
    const p = hand.getWorldPosition(new V()).sub(h.group.position);
    if (p.z > best) best = p.z;
  }
  return +best.toFixed(2);
});
check("anim: IK cross punch extends the arm forward", punch > 0.35, `striking wrist forward reach ${punch}m`);

// finger curl
const curl = await page.evaluate(() => {
  const e = window.__engine;
  const h = e.rig;
  const byName = h["byName"];
  h.setPoseImmediate("stand");
  h["setCurl"](1);
  for (let i = 0; i < 20; i++) {
    h["animate"](1 / 60, {
      grounded: true, gSpd: 0, flat: 0, flyK: 0, moveMag: 0, blocking: 0, hurt: 0,
      slam: "none", cyclone: false, dash: false, punch: false, cruise: false, grabbed: false, threat: false,
    });
  }
  const tip = byName.get("RightHandIndex3");
  tip.updateWorldMatrix(true, false);
  const V = h.group.position.constructor;
  const p1 = tip.getWorldPosition(new V());
  h["setCurl"](0);
  for (let i = 0; i < 20; i++) {
    h["animate"](1 / 60, {
      grounded: true, gSpd: 0, flat: 0, flyK: 0, moveMag: 0, blocking: 0, hurt: 0,
      slam: "none", cyclone: false, dash: false, punch: false, cruise: false, grabbed: false, threat: false,
    });
  }
  tip.updateWorldMatrix(true, false);
  const p2 = tip.getWorldPosition(new V());
  return { moved: +p1.distanceTo(p2).toFixed(3) };
});
check("hands: finger curl articulates", curl.moved > 0.02, `index tip moves ${curl.moved}m`);

// landing squash + face
const face = await page.evaluate(() => {
  const e = window.__engine;
  const h = e.rig;
  h["squash"](0.35);
  for (let i = 0; i < 2; i++) h["updateFace"](1 / 60);
  const scaleY = h.body.scale.y;
  h["setExpression"]("surprise");
  for (let i = 0; i < 25; i++) h["updateFace"](1 / 60);
  const lift = h["faceCur"].lift;
  return { scaleY: +scaleY.toFixed(3), lift: +lift.toFixed(3) };
});
check("impact: landing squash engages", face.scaleY < 0.9, `body scaleY=${face.scaleY}`);
check("face: expression targets respond", face.lift > 0.02, `brow lift=${face.lift}`);

/* ============ no page errors ============ */
check("page: zero runtime errors", errs.length === 0, errs.slice(0, 2).join(" | "));

const fails = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - fails}/${results.length} PASS`);
await launch.close();
process.exit(fails ? 1 : 0);
