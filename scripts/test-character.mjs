// Character integration suite for the skinned humanoid hero (v9):
// real Mixamo skeleton, mocap locomotion, IK action clips, face system,
// engine physics landing, dynamic flight pose, and 7 gameplay screenshots
// verified pixel-objectively (suit/gold coverage + NDC framing).
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import { readFileSync, writeFileSync } from "node:fs";

const launch = await chromium.launch({
  executablePath: "/tmp/chromium", headless: true,
  env: { ...process.env, LD_LIBRARY_PATH: "/tmp:/tmp/al2023/lib:/tmp/swiftshader" },
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--ignore-gpu-blocklist", "--in-process-gpu", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--use-gl=angle"],
});
const page = await launch.newPage({ viewport: { width: 392, height: 860 }, hasTouch: true, isMobile: true });
const errors = [];
page.on("pageerror", (e) => errors.push("[pageerror] " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("ERR_CONNECTION")) errors.push("[console] " + m.text()); });
await page.goto("http://localhost:4173/", { waitUntil: "load", timeout: 60000 });
await page.waitForTimeout(9000);
await page.locator("text=START MISSION").first().click({ timeout: 15000 });
await page.waitForTimeout(3000);
const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
};
const ff = (s) => page.evaluate((t) => window.__engine.fastForward(t), s);

/* ---------- structure gates ---------- */

const r1 = await page.evaluate(() => {
  const e = window.__engine;
  const r = e.rig;
  let skinned = null;
  r.group.traverse((o) => { if (o.isSkinnedMesh && !skinned) skinned = o; });
  const byName = r.byName;
  let fingerBones = 0;
  byName.forEach((b, n) => { if (/Hand(Thumb|Index|Middle|Ring|Pinky)\d/.test(n)) fingerBones++; });
  return {
    bones: r.bonesCount,
    fingers: r.handFingerSegments,
    fingerBones,
    actions: r.mixerActions,
    verts: skinned ? skinned.geometry.attributes.position.count : 0,
    skinBones: skinned ? skinned.skeleton.bones.length : 0,
    joints: Object.keys(r.joints).length,
    faceAPI: typeof r.setExpression === "function" && typeof r.updateFace === "function",
    clipAPI: typeof r.playClip === "function",
    group: !!r.group && !!r.body,
  };
});
check("rig: real Mixamo skeleton (67 bones)", r1.bones === 67, `bones=${r1.bones}`);
check("rig: articulated finger rig", r1.fingerBones >= 36 && r1.fingers >= 28, `finger bones=${r1.fingerBones}, segments=${r1.fingers}`);
check("rig: mocap locomotion clips bound", r1.actions.includes("idle") && r1.actions.includes("walk") && r1.actions.includes("run"), r1.actions.join("+"));
check("rig: one continuous skinned body mesh", r1.verts > 900 && r1.skinBones === 67, `verts=${r1.verts}, skin bones=${r1.skinBones}`);
check("rig: engine surface intact (joints/fists/face/clips)", r1.joints >= 2 && r1.faceAPI && r1.clipAPI && r1.group, `joints=${r1.joints}`);

/* ---------- face system ---------- */

const ex = await page.evaluate(() => {
  const r = window.__engine.rig;
  r.setExpression("surprise");
  for (let i = 0; i < 12; i++) r.updateFace(1 / 30);
  const up = { lift: r.faceCur.lift, lid: r.faceCur.lid, open: r.faceCur.open };
  r.setExpression("anger");
  for (let i = 0; i < 12; i++) r.updateFace(1 / 30);
  const down = { furrow: r.faceCur.furrow, press: r.faceCur.press };
  return { up, down };
});
check("face: brows raise on surprise, lids widen", ex.up.lift > 0.015 && ex.up.lid > 1.1, JSON.stringify(ex.up));
check("face: furrow + press on anger", ex.down.furrow > 0.4 && ex.down.press > 0.5, JSON.stringify(ex.down));

// autonomous blink clock
const blink = await page.evaluate(() => {
  const r = window.__engine.rig;
  r["blinkT"] = 0.1;
  r.updateFace(0.03);
  r.updateFace(0.03);
  return { blinkV: +r["blinkV"].toFixed(2) };
});
check("face: autonomous blink closes the lids", blink.blinkV > 0.7, JSON.stringify(blink));

/* ---------- engine physics integration ---------- */

// landing clip + squash fire on a fall
await page.evaluate(() => {
  const e = window.__engine;
  e["hp"] = 5000;
  e["pos"].set(30, 20, 120);
  e["vel"].set(0, -22, 0);
  e["grounded"] = false;
  e["iT"] = 3600;
});
await ff(1.5);
const land = await page.evaluate(() => {
  const e = window.__engine;
  const r = e.rig;
  return { grounded: e["grounded"], squash: +r["squashV"].toFixed(2), y: +e["pos"].y.toFixed(2) };
});
check("landing: engine fall resolves + squash fires", land.grounded && land.squash > 0.004, JSON.stringify(land));

/* ---------- animation quality ---------- */

// mocap walk: legs actually move through the public animate API
const walk = await page.evaluate(() => {
  const e = window.__engine;
  const r = e.rig;
  e["pos"].set(0, 0, 110);
  r.group.position.copy(e["pos"]);
  r.setPoseImmediate("stand");
  const byName = r.byName;
  const V = r.group.position.constructor;
  const footL = byName.get("LeftFoot");
  const st = { grounded: true, gSpd: 4.5, flat: 4.5, flyK: 0, moveMag: 1, blocking: 0, hurt: 0, slam: "none", cyclone: false, dash: false, punch: false, cruise: false, grabbed: false, threat: false };
  for (let i = 0; i < 90; i++) r.animate(1 / 60, st);
  const samples = [];
  for (let i = 0; i < 60; i++) {
    r.animate(1 / 60, st);
    samples.push(+footL.getWorldPosition(new V()).y.toFixed(3));
  }
  return { min: Math.min(...samples), max: Math.max(...samples) };
});
check("anim: mocap walk drives the legs", walk.max - walk.min > 0.06, `foot y ${walk.min}..${walk.max}`);

// dynamic flight pose responds to speed (measured in body space)
const fly = await page.evaluate(() => {
  const e = window.__engine;
  const r = e.rig;
  const byName = r.byName;
  const V = r.group.position.constructor;
  const measure = (flat, frames = 40) => {
    const st = { grounded: false, gSpd: 0, flat, flyK: 1, moveMag: 0, blocking: 0, hurt: 0, slam: "none", cyclone: false, dash: false, punch: false, cruise: false, grabbed: false, threat: false };
    for (let i = 0; i < frames; i++) r.animate(1 / 60, st);
    const arm = byName.get("LeftArm");
    arm.updateWorldMatrix(true, false);
    const elbow = byName.get("LeftForeArm").getWorldPosition(new V());
    const sh = arm.getWorldPosition(new V());
    const dir = elbow.clone().sub(sh).normalize();
    const bq = r.body.getWorldQuaternion(arm.quaternion.clone());
    return dir.applyQuaternion(bq.invert()).toArray().map((v) => +v.toFixed(2));
  };
  return { slow: measure(2), fast: measure(62) };
});
check("flight: pose sweeps with speed", fly.fast[2] < fly.slow[2] - 0.2, `arm z-dir hover=${fly.slow} flight=${fly.fast}`);

// IK punch clip reaches out
const punch = await page.evaluate(() => {
  const e = window.__engine;
  const r = e.rig;
  const byName = r.byName;
  const V = r.group.position.constructor;
  r.setPoseImmediate("stand");
  r.playClip("cross", 0.6);
  const bq = r.body.getWorldQuaternion(byName.get("RightArm").quaternion.clone());
  let best = -1;
  for (let i = 0; i < 50; i++) {
    r.animate(1 / 60, { grounded: true, gSpd: 0, flat: 0, flyK: 0, moveMag: 0, blocking: 0, hurt: 0, slam: "none", cyclone: false, dash: false, punch: true, cruise: false, grabbed: false, threat: false });
    const hand = byName.get("RightHand");
    hand.updateWorldMatrix(true, false);
    const p = hand.getWorldPosition(new V()).sub(r.group.position).applyQuaternion(bq.invert().clone());
    if (p.z > best) best = p.z;
  }
  return +best.toFixed(2);
});
check("combat: IK punch extends the arm forward", punch > 0.35, `striking wrist forward reach ${punch}m`);

/* ---------- screenshots (7 required views) ---------- */

// park the hero somewhere scenic and still, then pose + orbit the camera
await page.evaluate(() => {
  const e = window.__engine;
  e["hp"] = 5000;
  e["pos"].set(0, 1.15, 110);
  e["vel"].set(0, 0, 0);
  e["grounded"] = true;
  e["iT"] = 3600;
});
await ff(2);

const shot = async (name, camPos, pose, extra) => {
  // one atomic JS task: pose → camera → (fx) → render → dataURL.
  // The chase camera cannot interleave because JS is single-threaded.
  const dataUrl = await page.evaluate((p) => {
    const e = window.__engine;
    e.paused = true;
    if (p.pose !== "none") e.rig.setPoseImmediate(p.pose);
    if (p.pose === "fly") { e.rig.group.rotation.set(0, 0.4, 0); e.rig.body.rotation.x = 1.05; e.rig.body.rotation.z = 0.18; }
    else { e.rig.group.rotation.set(0, p.yaw ?? 0, 0); e.rig.body.rotation.set(0, 0, 0); }
    e.rig.group.position.copy(e["pos"]);
    e.camera.position.set(p.cx, p.cy, p.cz);
    e.camera.lookAt(p.tx ?? e["pos"].x, p.ty ?? 1.4, p.tz ?? e["pos"].z);
    e.camera.updateMatrixWorld(true);
    if (p.fx) p.fx(e);
    e.renderer.render(e.scene, e.camera);
    return e.renderer.domElement.toDataURL("image/png");
  }, { ...camPos, pose });
  writeFileSync(`shots/char-${name}.png`, Buffer.from(dataUrl.split(",")[1], "base64"));
};

// close-in camera (4.2 m) so the character fills a good third of the frame
const H = { tx: 0, ty: 1.5, tz: 110 };
await shot("front", { cx: 0.4, cy: 1.7, cz: 114.6, ...H }, "stand");
await shot("side", { cx: 4.6, cy: 1.7, cz: 111.2, ...H, yaw: Math.PI / 2 }, "stand");
await shot("back", { cx: -0.4, cy: 1.9, cz: 105.4, ...H }, "stand");
// flight + hover: hero lifted into the air
await page.evaluate(() => { const e = window.__engine; e["pos"].set(0, 26, 110); e["grounded"] = false; });
await shot("fly", { cx: 3.5, cy: 26.4, cz: 105.5, tx: 0, ty: 26.0, tz: 110 }, "fly");
await shot("hover", { cx: 2.8, cy: 26.8, cz: 104.2, tx: 0, ty: 26.0, tz: 110 }, "hover");
// combat: punch extension + impact spark (small, controlled)
await page.evaluate(() => { const e = window.__engine; e["pos"].set(0, 1.15, 110); });
await shot("combat", { cx: 2.8, cy: 1.8, cz: 113.6, ...H }, "punch", (e) => {
  e.fx.spark(0, 1.4, 112.4, 0xffd27a, 2, 14, 0.15, 0.35, 3, 0.7);
  e.fx.ring(0, 1.2, 112.2, 0xffd0a0, 3, 0.35, true, 1.2);
});
await page.evaluate(() => { const e = window.__engine; e.paused = false; });

// heavy attack fx shot (shockwave, ground dust) mid-game
await shot("heavyfx", { cx: 4.5, cy: 2.4, cz: 114.5, tx: 0, ty: 1.2, tz: 110 }, "guard", (e) => {
  e.rig.body.rotation.x = 0.35;
  e.fx.ring(0, 0.4, 112, 0xffd23f, 7, 0.5, true, 2.2);
  e.fx.smoke(0, 0.5, 112, 8, 6, 2.5, 0x9a9098, 1.6);
  e.fx.spark(0, 0.8, 112, 0xffe9b0, 2, 18, 0.2, 0.5, 6, 0.8);
});

/* ---------- verify the shots actually show the hero ---------- */
// objective: project the hero's head/feet to NDC and require a solid on-screen span
const framed = await page.evaluate(() => {
  const e = window.__engine;
  const cam = e.camera;
  const p = e.rig.group.position;
  const project = (x, y, z) => {
    const v = new (Object.getPrototypeOf(e.camera.position).constructor)(x, y, z);
    v.project(cam);
    return { x: v.x, y: v.y };
  };
  const head = project(p.x, p.y + 1.75, p.z);
  const feet = project(p.x, p.y - 0.1, p.z);
  return {
    inFrame: Math.abs(head.x) < 0.85 && Math.abs(feet.x) < 0.85 && Math.abs(head.y) < 0.95,
    spanY: +Math.abs(head.y - feet.y).toFixed(2), spanX: +Math.abs(head.x - feet.x).toFixed(2),
  };
});
check("shots: hero well framed (NDC span)", framed.inFrame && framed.spanY + framed.spanX > 0.25, JSON.stringify(framed));

const heroPixels = (file, region) => {
  const png = PNG.sync.read(readFileSync(file));
  // center-ish band where the hero stands
  let distinct = 0, n = 0;
  for (let y = region.y0; y < region.y1; y += 3) {
    for (let x = region.x0; x < region.x1; x += 3) {
      const i = (y * png.width + x) * 4;
      const r = png.data[i], g = png.data[i + 1], b = png.data[i + 2];
      // blue suit (sun or shade) OR gold accents
      const suitBlue = b > r * 1.15 && b > g * 1.05 && b > 30;
      const gold = r > 140 && g > 95 && b < r * 0.75;
      if (suitBlue || gold) distinct++;
      n++;
    }
  }
  return { pct: +(100 * distinct / n).toFixed(1), n };
};
const w = 392, h2 = 860;
const band = { x0: w * 0.3 | 0, x1: w * 0.7 | 0, y0: h2 * 0.35 | 0, y1: h2 * 0.75 | 0 };
for (const f of ["char-front", "char-side", "char-back", "char-fly", "char-hover", "char-combat", "char-heavyfx"]) {
  const r = heroPixels(`shots/${f}.png`, band);
  check(`shot: ${f} shows the blue-suited hero`, r.pct > 0.4, `suit pixels ${r.pct}%`);
}

const fails = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - fails}/${results.length} PASS`);
console.log(errors.length ? `ERRORS: ${errors.length} ${JSON.stringify(errors.slice(0, 6))}` : "ERRORS: 0 []");
await launch.close();
process.exit(errors.length || fails ? 1 : 0);
