// Phase-3 gameplay screenshot capture: picks the richest camera spot
// (most NPCs/vehicles in the frustum), shoots day + night, prints render
// stats (draw calls / triangles) and pixel statistics for objective QA.
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import { readFileSync, writeFileSync } from "node:fs";

const launch = await chromium.launch({
  executablePath: "/tmp/chromium", headless: true,
  env: { ...process.env, LD_LIBRARY_PATH: "/tmp:/tmp/al2023/lib:/tmp/swiftshader" },
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--ignore-gpu-blocklist", "--in-process-gpu", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--use-gl=angle"],
});
const page = await launch.newPage({ viewport: { width: 392, height: 860 }, hasTouch: true, isMobile: true });
await page.goto("http://localhost:4173/", { waitUntil: "load", timeout: 60000 });
await page.waitForTimeout(9000);
await page.locator("text=START MISSION").first().click({ timeout: 15000 });
await page.waitForTimeout(2000);

// let street life accumulate near the plazas
await page.evaluate(() => { window.__engine["hp"] = 5000; window.__engine.fastForward(45); });

// try candidate spots (plaza corners, mid streets); keep the richest view
const spots = [
  { x: 0, y: 2, z: 156 }, { x: 78, y: 2, z: 78 }, { x: -78, y: 2, z: 0 },
  { x: 39, y: 2, z: 117 }, { x: 60, y: 2, z: 190 }, { x: 0, y: 2, z: 78 },
];
let best = null;
for (const s of spots) {
  await page.evaluate((p) => {
    const e = window.__engine;
    e["hp"] = 5000;
    e["pos"].set(p.x, p.y, p.z);
    e["vel"].set(0, 0, 0);
    e["vy"] = 0; e["grounded"] = true;
    e.fastForward(3); // let the chase camera + weather settle onto the new spot
  }, s);
  await page.waitForTimeout(1200);
  const vis = await page.evaluate(() => {
    const e = window.__engine;
    e.renderer.render(e.scene, e.camera); // refresh matrices for a reliable frustum test
    const cam = e.camera;
    // Gribb–Hartmann frustum planes from P*V (no external libs)
    const P = cam.projectionMatrix.elements, V = cam.matrixWorldInverse.elements;
    const M = new Array(16).fill(0);
    // (P·V)[r][c] = Σ_k P[r][k]·V[k][c]  — column-major: M[c*4+r] = Σ_k P[k*4+r]·V[c*4+k]
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++)
        M[c * 4 + r] = P[0 * 4 + r] * V[c * 4 + 0] + P[1 * 4 + r] * V[c * 4 + 1] + P[2 * 4 + r] * V[c * 4 + 2] + P[3 * 4 + r] * V[c * 4 + 3];
    const inView = (x, y, z) => {
      // world → clip space, then NDC bounds check (w > 0 in front of the camera)
      const cx = M[0] * x + M[4] * y + M[8] * z + M[12];
      const cy = M[1] * x + M[5] * y + M[9] * z + M[13];
      const cz = M[2] * x + M[6] * y + M[10] * z + M[14];
      const cw = M[3] * x + M[7] * y + M[11] * z + M[15];
      return cw > 0 && Math.abs(cx) <= cw && Math.abs(cy) <= cw && Math.abs(cz) <= cw;
    };
    let npcs = 0;
    for (const n of e.npc.npcs) if (n.mesh.visible && inView(n.x, 1, n.z)) npcs++;
    let cars = 0;
    for (const c of e.traffic.cars) if (inView(c.mesh.position.x, 1, c.mesh.position.z)) cars++;
    let buildings = 0;
    for (const b of e.city.buildings) if (b.alive && inView(b.x, b.h * 0.5, b.z)) buildings++;
    const info = { calls: e.renderer.info.render.calls, tris: e.renderer.info.render.triangles };
    return { npcs, cars, buildings, info };
  });
  console.log(`spot ${s.x},${s.z}: npcs=${vis.npcs} cars=${vis.cars} buildings=${vis.buildings} calls=${vis.info.calls} tris=${vis.info.tris}`);
  if (!best || vis.npcs + vis.cars > best.vis.npcs + best.vis.cars) best = { s, vis };
}
console.log(`CHOSEN: ${best.s.x},${best.s.y},${best.s.z} — npcs=${best.vis.npcs} cars=${best.vis.cars} tris=${best.vis.info.tris}`);

const stats = (file) => {
  const png = PNG.sync.read(readFileSync(file));
  let lum = 0, sat = 0, warm = 0, n = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    const r = png.data[i], g = png.data[i + 1], b = png.data[i + 2];
    lum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    sat += mx === 0 ? 0 : (mx - mn) / mx;
    if (r > 150 && r > b * 1.35 && g > b) warm++;
    n++;
  }
  return { meanLum: +(lum / n).toFixed(1), meanSat: +(sat / n).toFixed(3), warmPx: warm, n };
};

// day shot
await page.evaluate((p) => {
  const e = window.__engine;
  e.weather.timeOfDay = 0.42;
  e.weather.autoTime = false;
  e.weather.setWeather("scattered");
  e["pos"].set(p.x, p.y, p.z);
  e["vel"].set(0, 0, 0);
  e["vy"] = 0; e["grounded"] = true;
  e.fastForward(3); // camera + sky + crowd settle
}, best.s);
await page.waitForTimeout(1500);
const dayCam = await page.evaluate(() => {
  const e = window.__engine;
  const me = e.camera.matrixWorld.elements;
  return {
    cam: [e.camera.position.x, e.camera.position.y, e.camera.position.z].map((v) => +v.toFixed(0)),
    dirY: +(-me[9]).toFixed(2),
    hero: [e["pos"].x, e["pos"].y, e["pos"].z].map((v) => +v.toFixed(0)),
    night: +e.weather.out.night.toFixed(2),
  };
});
console.log("day cam:", JSON.stringify(dayCam));
await page.screenshot({ path: "shots/phase3-day.png" });
const day = stats("shots/phase3-day.png");
console.log("DAY pixels:", JSON.stringify(day));

// night shot (same spot — neon signs + lamp pools + window lights)
await page.evaluate(() => {
  const e = window.__engine;
  e.weather.timeOfDay = 0.02; e.weather.autoTime = false;
  e.fastForward(3); // night settles: neon signs, lamp pools, window lights
});
await page.waitForTimeout(1500);
await page.screenshot({ path: "shots/phase3-night.png" });
const night = stats("shots/phase3-night.png");
console.log("NIGHT pixels:", JSON.stringify(night));

console.log(`VERDICT: night is ${((1 - night.meanLum / day.meanLum) * 100).toFixed(0)}% darker, warm neon pixels day=${day.warmPx} night=${night.warmPx}`);
await launch.close();
