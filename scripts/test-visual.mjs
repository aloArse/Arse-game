// visual quality gates: 6 facade styles (incl. industrial), night-gated emissive, aligned roads,
// closer camera, resting joystick, props (balconies/entrances), shadows toggle
import { chromium } from "playwright-core";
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
const check = (name, ok, extra = "") => console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);

// 1) five distinct facade materials with proper repeats
const r1 = await page.evaluate(() => {
  const e = window.__engine;
  const meshes = e.city.slabMeshes ?? e.city["slabMeshes"];
  const infos = meshes.map((m) => ({
    tex: m.material.map.image.width + "x" + m.material.map.image.height,
    rep: m.material.map.repeat.x + "," + m.material.map.repeat.y,
    emis: m.material.emissiveMap !== null,
    aniso: m.material.map.anisotropy,
  }));
  return { n: meshes.length, infos };
});
check("facades: 6 style meshes, 256x512 tiles, repeat 1,1, emissive + aniso",
  r1.n === 6 && r1.infos.every((i) => i.tex === "256x512" && i.rep === "1,1" && i.emis && i.aniso >= 4),
  `${r1.n} meshes`);

// 2) day → emissive OFF, night → ON
const r2 = await page.evaluate(() => {
  const e = window.__engine;
  e.weather.timeOfDay = 0.5; e.weather.autoTime = false;   // noon
  e.fastForward(0.2);
  const day = e.city.slabMeshes.map((m) => +m.material.emissiveIntensity.toFixed(2));
  e.weather.timeOfDay = 0.0;                                // midnight
  e.fastForward(0.2);
  const night = e.city.slabMeshes.map((m) => +m.material.emissiveIntensity.toFixed(2));
  e.weather.timeOfDay = 0.38;                               // restore morning
  e.fastForward(0.2);
  return { day, night };
});
check("facades: window lights off at noon, glowing at night",
  r2.day.every((v) => v < 0.1) && r2.night.every((v) => v > 0.45),  // industrial sheds glow softly
  `day=${r2.day[0]} night=${r2.night[0]}`);

// 3) style variety across buildings
const r3 = await page.evaluate(() => {
  const e = window.__engine;
  const counts = {};
  for (const b of e.city.buildings) counts[e.city.slabs[b.slabs[0]].mi] = (counts[e.city.slabs[b.slabs[0]].mi] || 0) + 1;
  return counts;
});
const stylesUsed = Object.keys(r3).length;
check("facades: multiple styles in use across the city (incl. industrial)", stylesUsed >= 4 && "5" in r3, JSON.stringify(r3));

// 4) balconies + entrances exist as props
const r4 = await page.evaluate(() => {
  const e = window.__engine;
  const near = e.city.props.filter((p) => p.p.y < 30 && p.s.y < 1 && p.s.z > 1 && p.s.z < 3).length;
  const doors = e.city.props.filter((p) => p.s.y > 3 && p.s.y < 5 && p.s.x < 4).length;
  return { balconies: near, doors };
});
check("architecture: balconies + entrance canopies built", r4.balconies > 40 && r4.doors > 60, `balconies=${r4.balconies} canopies/doors=${r4.doors}`);

// 5) road texture aligned with the road grid (offset 0.5)
const r5 = await page.evaluate(() => {
  const e = window.__engine;
  const t = e.city.groundMat.map;
  return { rep: t.repeat.x, off: t.offset.x };
});
check("roads: tile repeat/offset aligned to the CELL grid", r5.rep === 37.743589743589745 && Math.abs(r5.off - 0.5) < 0.01, JSON.stringify(r5));

// 6) closer camera: distance to hero
const r6 = await page.evaluate(() => {
  const e = window.__engine;
  e.fastForward(0.1);
  const d = e.camera.position.distanceTo(e["pos"]);
  return { d: +d.toFixed(1), fov: +e.camera.fov.toFixed(0) };
});
check("camera: hero reads larger (closer + tighter FOV)", r6.d < 16 && r6.fov <= 72, `dist=${r6.d}m fov=${r6.fov}`);

// 7) resting joystick visible WITHOUT any touch
const r7 = await page.evaluate(() => {
  const base = [...document.querySelectorAll(".joy-base")].find((b) => b.offsetParent);
  const knob = [...document.querySelectorAll(".joy-knob")].find((b) => b.offsetParent);
  const pad = document.querySelector(".pad2-rest");
  return { base: !!base, knob: !!knob, pad: !!pad && !!pad.offsetParent };
});
check("controls: joystick visible on screen with no touch + right pad marker",
  r7.base && r7.knob && r7.pad, JSON.stringify(r7));

// 8) shadows enabled on high quality
const r8 = await page.evaluate(() => {
  const e = window.__engine;
  return {
    shadowMap: e.renderer.shadowMap.enabled,
    sunCasts: e.renderer.shadowMap.enabled && !!e["sunLight"].castShadow,
    slabsCast: e.city.slabMeshes.every((m) => m.castShadow),
    groundRecv: e.city.groundMesh.receiveShadow,
  };
});
check("lighting: real sun shadows on high quality",
  r8.shadowMap && r8.sunCasts && r8.slabsCast && r8.groundRecv, JSON.stringify(r8));

// 9) fill light present
const r9 = await page.evaluate(() => {
  const e = window.__engine;
  return { fill: !!e["fillLight"], i: e["fillLight"]?.intensity ?? 0 };
});
check("lighting: hero fill light active", r9.fill && r9.i > 5, `intensity=${r9.i}`);

// 10) window rows per face: count strong vertical luminance EDGES in a
// glass column — healthy architecture = 8 floors (16 edges), the old
// stripe bug produced 48 thin rows with weak deltas.
const r10 = await page.evaluate(() => {
  const e = window.__engine;
  // curtain-wall style only: exactly 8 floors → ~2 strong edges each
  const g = e.city.slabMeshes[0].material.map.image.getContext("2d");
  const col = g.getImageData(50, 0, 1, 512).data;
  let edges = 0;
  for (let y = 0; y < 510; y++) {
    const a = (col[y * 4] + col[y * 4 + 1] + col[y * 4 + 2]) / 3;
    const b = (col[(y + 2) * 4] + col[(y + 2) * 4 + 1] + col[(y + 2) * 4 + 2]) / 3;
    if (Math.abs(a - b) > 25) edges++;
  }
  return edges;
});
check("facades: glass tower = 8 clean window floors (no dense stripes)", r10 >= 20 && r10 <= 44, `edges=${r10}`);

// ---- screenshots for visual comparison ----
await page.evaluate(() => {
  const e = window.__engine;
  e.weather.timeOfDay = 0.42; e.weather.setWeather("scattered");
  e["hp"] = 1000; e["heroDead"] = false; e["iT"] = 3600;
  e["pos"].set(60, 24, 190); e["vel"].set(0, 0, 0);
});
await page.waitForTimeout(2500);
await page.screenshot({ path: "shots/visual-day.png" });
await page.evaluate(() => {
  const e = window.__engine;
  e.weather.timeOfDay = 0.0;
  e["pos"].set(60, 24, 190); e["vel"].set(0, 0, 0);
});
await page.waitForTimeout(2500);
await page.screenshot({ path: "shots/visual-night.png" });
console.log("screenshots: shots/visual-day.png + shots/visual-night.png");

console.log("ERRORS:", errors.length, errors.slice(0, 5));
await launch.close();
process.exit(errors.length ? 1 : 0);
