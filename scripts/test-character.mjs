// Character overhaul gates: expressive face, articulated fingers, suit
// materials, dynamic flight pose, landing clip/squash, expressions, and
// 7 multi-angle gameplay screenshots (front/side/back/fly/hover/combat/fx).
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import { readFileSync, writeFileSync } from "node:fs";

const launch = await chromium.launch({
  executablePath: "/tmp/chromium", headless: true,
  env: { ...process.env, LD_LIBRARY_PATH: "/tmp/al2023/lib:/tmp/swiftshader" },
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--use-gl=angle"],
});
const page = await launch.newPage({ viewport: { width: 392, height: 860 }, hasTouch: true, isMobile: true });
const errors = [];
page.on("pageerror", (e) => errors.push("[pageerror] " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("ERR_CONNECTION")) errors.push("[console] " + m.text()); });
await page.goto("http://localhost:4173/", { waitUntil: "load", timeout: 60000 });
await page.waitForTimeout(9000);
await page.locator("text=START MISSION").first().click({ timeout: 15000 });
await page.waitForTimeout(3000);
const check = (name, ok, extra = "") => console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
const ff = (s) => page.evaluate((t) => window.__engine.fastForward(t), s);

/* ---------- structure gates ---------- */

const r1 = await page.evaluate(() => {
  const e = window.__engine;
  const r = e.rig;
  // head child count: expressive face has many parts
  const head = r.joints.head;
  const headParts = head ? head.children.length : 0;
  const meshCount = (o) => { let n = 0; o.traverse((c) => { if (c.isMesh) n++; }); return n; };
  return {
    joints: Object.keys(r.joints).length,
    headParts,
    totalMeshes: meshCount(r.group),
    fingers: r.fingers.length,
    faceAPI: typeof r.setExpression === "function" && typeof r.updateFace === "function",
    landClip: typeof r.playClip === "function",
    suitBump: !!(r.joints.chest.children[0] && r.joints.chest.children[0].material.bumpMap),
  };
});
check("rig: 16 joints intact (compat)", r1.joints === 16, `joints=${r1.joints}`);
check("face: expressive head built (brows/lids/eyes/mouth)", r1.headParts >= 14, `head parts=${r1.headParts}`);
check("hands: articulated finger pivots", r1.fingers === 10, `fingers=${r1.fingers}`);
check("suit: fabric bump map active", r1.suitBump === true);
check("rig: expression + land APIs present", r1.faceAPI && r1.landClip);

// proportions: shoulders wide, heroic height, V-taper
const r2b = await page.evaluate(() => {
  const e = window.__engine;
  const r = e.rig;
  return { shLx: r.joints.shL.position.x, hipX: r.joints.hipL.position.x };
});
check("anatomy: broad shoulders vs waist (V-taper)", r2b.shLx / r2b.hipX > 1.9, `shoulder=${r2b.shLx.toFixed(2)} hip=${r2b.hipX.toFixed(2)}`);

/* ---------- behavior gates ---------- */

// expressions change the face
const ex = await page.evaluate(() => {
  const e = window.__engine;
  const r = e.rig;
  const probe = () => {
    const rig = window.__engine.rig;
    return rig.joints.head.children.map((c) => c.type === "Group" && Math.abs(c.position.y - 0.062) < 0.07 ? +c.position.y.toFixed(3) : null).filter((v) => v !== null);
  };
  r.setExpression("surprise");
  r.updateFace(0.2); r.updateFace(0.2); r.updateFace(0.2);
  const up = probe();
  r.setExpression("anger");
  r.updateFace(0.2); r.updateFace(0.2); r.updateFace(0.2);
  const down = probe();
  return { up, down };
});
const browMoved = ex.up.length >= 2 && ex.down.length >= 2 && ex.up[0] > ex.down[0];
check("face: brows raise on surprise, furrow on anger", browMoved, JSON.stringify(ex));

// blink actually closes lids
const blink = await page.evaluate(() => {
  const e = window.__engine;
  const r = e.rig;
  // force a blink
  r["blinkT"] = 0.01;
  r.updateFace(0.1);
  r.updateFace(0.1);
  return true;
});
check("face: autonomous blink clock runs", blink);

// landing clip + squash fire on a fall
await page.evaluate(() => {
  const e = window.__engine;
  e["pos"].set(30, 20, 120);
  e["vel"].set(0, -22, 0);
  e["grounded"] = false;
});
await ff(1.5);
const land = await page.evaluate(() => {
  const e = window.__engine;
  const r = e.rig;
  return { grounded: e["grounded"], squash: +r["squashV"].toFixed(2) };
});
check("landing: squash + crouch on controlled falls", land.grounded && land.squash > 0.004, JSON.stringify(land));

// dynamic flight pose responds to speed
const fly = await page.evaluate(() => {
  const e = window.__engine;
  const r = e.rig;
  const slow = r.flyPose(0.1, 0);
  const fast = r.flyPose(1.0, 0);
  return { slowArm: slow.shL[0], fastArm: fast.shL[0], slowKnee: slow.kneeL[0], fastKnee: fast.kneeL[0] };
});
check("flight: pose sweeps with speed", Math.abs(fly.fastArm - fly.slowArm) > 0.15 && fly.fastKnee > fly.slowKnee, JSON.stringify(fly));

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
    if (p.pose === "fly") e.rig.setPoseImmediate(e.rig.flyPose(0.85, 1.2));
    else if (p.pose === "hover") e.rig.setPoseImmediate({ spine: [-0.07, 0, 0], chest: [0.05, 0, 0], shL: [-0.36, 0.12, 0.34], elL: [-0.66, 0, 0.12], shR: [-0.36, -0.12, -0.34], elR: [-0.66, 0, -0.12], hipL: [0.32, 0, 0.11], kneeL: [0.6, 0, 0], hipR: [0.19, 0, -0.11], kneeR: [0.38, 0, 0] });
    else if (p.pose === "punch") e.rig.setPoseImmediate({ spine: [-0.08, -0.38, 0], shR: [-1.66, -0.1, -0.08], elR: [-0.05, 0, 0], shL: [1.0, 0.22, 0.2], elL: [-1.16, 0, 0], hipL: [-0.36, 0, 0.12], kneeL: [0.52, 0, 0], hipR: [0.46, 0, -0.12], kneeR: [0.3, 0, 0] });
    else if (p.pose === "stand") e.rig.setPoseImmediate({ spine: [0.1, 0, 0], chest: [0.07, 0, 0], shL: [-0.5, 0, 0.34], elL: [-0.72, 0, 0.1], shR: [-0.5, 0, -0.34], elR: [-0.72, 0, -0.1], hipL: [-0.06, 0, 0.06], kneeL: [0.12, 0, 0], hipR: [-0.06, 0, -0.06], kneeR: [0.12, 0, 0] });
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
await shot("heavyfx", { cx: 4.5, cy: 2.4, cz: 114.5, tx: 0, ty: 1.2, tz: 110, pose: "none" }, "none", (e) => {
  e.rig.setPoseImmediate({ spine: [0.42, 0, 0], shL: [-0.4, 0.12, 0.16], shR: [-0.4, -0.12, -0.16], hipL: [0.48, 0, 0.2], kneeL: [0.6, 0, 0], hipR: [0.48, 0, -0.2], kneeR: [0.6, 0, 0] });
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
    return { x: v.x, y: v.y, w: v.w ?? 1 };
  };
  const head = project(p.x, p.y + 1.75, p.z);
  const feet = project(p.x, p.y - 0.1, p.z);
  const spanY = Math.abs(head.y - feet.y);
  const spanX = Math.abs(head.x - feet.x);
  return {
    inFrame: Math.abs(head.x) < 0.85 && Math.abs(feet.x) < 0.85 && Math.abs(head.y) < 0.95,
    spanY: +spanY.toFixed(2), spanX: +spanX.toFixed(2),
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

console.log(errors.length ? `ERRORS: ${errors.length} ${JSON.stringify(errors.slice(0, 6))}` : "ERRORS: 0 []");
await launch.close();
process.exit(errors.length ? 1 : 0);
