// v10 graphics verification (headless SwiftShader WebGL).
// Run after `scripts/headless-setup.sh` and with the preview server on :4173.
// Verifies: hero shadow flags, r0.186-safe shadow type + soft radius, profile
// application per tier, adaptive probe resolution, pipeline, water, env, flare.
import { chromium } from "playwright-core";

const BASE = "http://localhost:4173/";
const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  [" + detail + "]" : ""}`);
  if (!ok) failures.push(name + (detail ? " — " + detail : ""));
};

const launch = await chromium.launch({
  executablePath: "/tmp/chromium", headless: true,
  env: { ...process.env, LD_LIBRARY_PATH: "/tmp:/tmp/al2023/lib:/tmp/swiftshader" },
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--ignore-gpu-blocklist", "--in-process-gpu",
    "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--use-gl=angle",
    "--autoplay-policy=no-user-gesture-required"],
});
const page = await launch.newPage({ viewport: { width: 392, height: 860 }, hasTouch: true, isMobile: true });
const consoleProblems = [];
page.on("pageerror", (e) => consoleProblems.push("pageerror: " + String(e).slice(0, 200)));
page.on("console", (m) => {
  const t = m.text();
  if (t.includes("PCFSoftShadowMap has been removed")) consoleProblems.push("removed-constant: " + t.slice(0, 120));
  if (m.type() === "error" && !t.includes("ERR_CONNECTION") && !t.includes("AudioContext")) consoleProblems.push("console.error: " + t.slice(0, 200));
});

await page.goto(BASE, { waitUntil: "load", timeout: 60000 });
await page.waitForTimeout(8000);

const boot = await page.evaluate(`(() => {
  const e = window.__engine;
  return { boot: !!e, webgl: e ? e.renderer.capabilities.isWebGL2 : false };
})()`);
check("engine booted", boot.boot);
check("WebGL2 context", boot.webgl);

const state = () => page.evaluate(`(() => {
  const e = window.__engine;
      const rig = [];
      e.rig.group.traverse((o) => { if (o.isMesh) rig.push({ cast: o.castShadow, recv: o.receiveShadow }); });
      return {
        tier: e.gfx.tier, manual: e.gfx.manual, autoResolved: e.gfx.autoResolved,
        changes: e.gfx.stats.changes,
        shadows: e.renderer.shadowMap.enabled, type: e.renderer.shadowMap.type,
        radius: e.sunLight.shadow.radius, mapSize: e.sunLight.shadow.mapSize.x, sunCast: e.sunLight.castShadow,
        heroCast: rig.length > 0 && rig.every((m) => m.cast), heroRecv: rig.length > 0 && rig.every((m) => !m.recv),
    heroMeshes: rig.length,
    env: !!e.scene.environment, envIntensity: +e.scene.environmentIntensity.toFixed(2),
    envRebuilds: e.env ? e.env.rebuilds : -1,
    water: !!e.water, waterT: +e.water.time.toFixed(2),
    flare: e.sunFlare.visible,
    pipeline: !!e.pipeline,
    bloom: e.pipeline ? e.pipeline.bloom.enabled : false,
    bloomStrength: e.pipeline ? +e.pipeline.bloom.strength.toFixed(2) : -1,
    fxaa: e.pipeline ? e.pipeline.fxaa.enabled : false,
    grade: e.pipeline ? e.pipeline.grade.enabled : false,
    speedLines: e.pipeline ? e.pipeline.speedLines.enabled : false,
    dpr: +e.renderer.getPixelRatio().toFixed(2),
  };
})()`);

// --- deterministic tier application (manual force) ---
// high: soft PCF via radius, full shadows, hero casts
await page.evaluate(`window.__engine.gfx.force("high")`);
let s = await state();
check("high: shadows on", s.shadows, `mapSize=${s.mapSize}`);
check("high: shadow type PCF (1)", s.type === 1, `type=${s.type}`);
check("high: soft radius 4", s.radius === 4, `radius=${s.radius}`);
check("high: sun casts", s.sunCast);
check("high: hero meshes cast shadows", s.heroCast, `${s.heroMeshes} meshes`);
check("high: hero does not self-shadow (stable)", s.heroRecv);
check("high: env reflections live", s.env && s.envIntensity > 0, `intensity=${s.envIntensity}`);
check("high: bloom on", s.bloom, `strength=${s.bloomStrength}`);
check("high: grade on", s.grade);
check("high: flare visible", s.flare);
check("high: water present", s.water);

// medium: PCF radius 1, smaller map, shadows still on
await page.evaluate(`window.__engine.gfx.force("medium")`);
s = await state();
check("medium: shadows on", s.shadows);
check("medium: shadow type PCF (1)", s.type === 1, `type=${s.type}`);
check("medium: radius 1", s.radius === 1, `radius=${s.radius}`);
check("medium: mapSize 1024", s.mapSize === 1024, `mapSize=${s.mapSize}`);
check("medium: hero still casts", s.heroCast);

// low: shadows off entirely
await page.evaluate(`window.__engine.gfx.force("low")`);
s = await state();
check("low: shadows off", !s.shadows && !s.sunCast);
check("low: hero cast flags cleared", !s.heroCast);

// --- adaptive probe resolution (synthetic 16 ms desktop frames) ---
const injected = await page.evaluate(`(() => {
  const g = window.__engine.gfx;
  g.manual = false;
  g.beginProbe();
  g.debugInjectFrame(16, 3, false, false); // 16 ms avg, desktop, healthy
  return { tier: g.tier, autoResolved: g.autoResolved, probing: !!g.probing };
})()`);
check("probe: resolved", injected.autoResolved && !injected.probing, JSON.stringify(injected));
check("probe: 60fps desktop → high", injected.tier === "high", `tier=${injected.tier}`);
s = await state();
check("probe: high profile applied", s.shadows && s.mapSize === 1536 && s.radius === 4 && s.heroCast,
  `mapSize=${s.mapSize} radius=${s.radius}`);

// probe threshold sanity: slow device must not resolve above medium
const slow = await page.evaluate(`(() => {
  const g = window.__engine.gfx;
  g.tier = "high"; g.manual = false; g.autoResolved = false; g.scaleStep = 0;
  g.beginProbe();
  g.debugInjectFrame(30, 3, false, false); // 30 fps desktop
  return g.tier;
})()`);
check("probe: 30fps desktop → low", slow === "low", `tier=${slow}`);
const phone = await page.evaluate(`(() => {
  const g = window.__engine.gfx;
  g.tier = "high"; g.manual = false; g.autoResolved = false; g.scaleStep = 0;
  g.beginProbe();
  g.debugInjectFrame(17, 3, true, false); // ~58 fps phone
  return g.tier;
})()`);
check("probe: 58fps phone → medium", phone === "medium", `tier=${phone}`);
const fast = await page.evaluate(`(() => {
  const g = window.__engine.gfx;
  g.tier = "high"; g.manual = false; g.autoResolved = false; g.scaleStep = 0;
  g.beginProbe();
  g.debugInjectFrame(8, 4.6, false, false); // 125 fps (needs more loop steps at low frame time)
  return g.tier;
})()`);
check("probe: 125fps desktop → ultra", fast === "ultra", `tier=${fast}`);

// back to a stable tier for the gameplay leg
await page.evaluate(`window.__engine.gfx.force("high")`);

// --- gameplay leg: START MISSION, water animates, no console problems ---
const w0 = (await state()).waterT;
await page.locator("text=START MISSION").first().click({ timeout: 20000 });
await page.waitForTimeout(4000);
s = await state();
check("mission: hero still casting after start", s.heroCast);
check("mission: water animating", s.waterT > w0, `${w0} → ${s.waterT}`);
check("mission: shadows stable", s.shadows && s.type === 1 && s.radius === 4);
check("console clean (no removed-constant / errors)", consoleProblems.length === 0,
  consoleProblems.slice(0, 3).join(" | "));

await launch.close();
console.log(failures.length ? `\n${failures.length} FAILURE(S)` : "\nALL GRAPHICS CHECKS PASSED");
process.exit(failures.length ? 1 : 0);
