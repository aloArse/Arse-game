// v10 release screenshots (headless SwiftShader, forced high tier).
// Run after headless-setup.sh with vite preview on :4173.
import { chromium } from "playwright-core";
const launch = await chromium.launch({
  executablePath: "/tmp/chromium", headless: true,
  env: { ...process.env, LD_LIBRARY_PATH: "/tmp:/tmp/al2023/lib:/tmp/swiftshader" },
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--ignore-gpu-blocklist", "--in-process-gpu",
    "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--use-gl=angle", "--autoplay-policy=no-user-gesture-required"],
});
const page = await launch.newPage({ viewport: { width: 392, height: 860 }, hasTouch: true, isMobile: true });
await page.goto("http://localhost:4173/", { waitUntil: "load", timeout: 60000 });
await page.waitForTimeout(7000);
await page.evaluate(`window.__engine.gfx.force("high")`);
await page.evaluate(`window.__frames = 0; (function tick() { window.__frames++; requestAnimationFrame(tick); })();`);
const frames = async (n) => {
  const f0 = await page.evaluate(`window.__frames`);
  await page.waitForFunction((target) => window.__frames >= target, f0 + n, { timeout: 120000, polling: 100 });
};
await frames(4);
await page.screenshot({ path: "docs/shots-v10/01-menu.png" });

await page.locator("text=START MISSION").first().click({ timeout: 20000 });
await frames(4);

// 02 — hero low over the street with its soft ground shadow (verified framing)
await page.evaluate(`
  (() => {
    const e = window.__engine;
    e.pos.set(30, 7, 40);
    e.vel.set(0, 0, 0);
  })()
`);
await page.waitForFunction(() => window.__engine.rig.group.position.distanceTo(window.__engine.pos) < 0.6,
  null, { timeout: 90000, polling: 200 });
await page.evaluate(`window.__engine.paused = true`);
await frames(3);
await page.evaluate(`
  (() => {
    const e = window.__engine;
    const p = e.rig.group.position;
    e.camera.position.set(p.x + 1, p.y + 18, p.z + 34);
    e.camera.lookAt(p.x, 0, p.z);
  })()
`);
await frames(3);
await page.screenshot({ path: "docs/shots-v10/02-hero-shadow.png" });
await page.evaluate(`
  (() => {
    const e = window.__engine;
    e.paused = false;
    e.pos.set(120, 130, 220);
    e.vel.set(26, 0, 8);
  })()
`);

// 03 — high over the city with the waterfront bay (engine camera resumes)
await page.waitForFunction(() => window.__engine.pos.y < 125 && window.__engine.pos.y > 90,
  null, { timeout: 120000, polling: 200 });
await frames(6);
await page.screenshot({ path: "docs/shots-v10/03-city-bay.png" });

// 04 — dusk over the bay (low sun, warm palette)
await page.evaluate(`window.__engine.weather.timeOfDay = 0.63`);
await frames(6);
await page.screenshot({ path: "docs/shots-v10/04-dusk-bay.png" });

// 05 — night city (neon + window lights)
await page.evaluate(`window.__engine.weather.timeOfDay = 0.78`);
await frames(6);
await page.screenshot({ path: "docs/shots-v10/05-night-city.png" });

// 06 — high-speed flight FX (speed lines + bloom surge)
await page.evaluate(`
  (() => {
    const e = window.__engine;
    e.weather.timeOfDay = 0.38;
    e.pos.set(-40, 60, 300);
    e.vel.set(34, 2, -22);
    e.dashT = 2.5;
  })()
`);
await frames(8);
await page.screenshot({ path: "docs/shots-v10/06-speed-fx.png" });

const t = await page.evaluate(`
  (() => {
    const e = window.__engine;
    return { speed: Math.round(e.vel.length()), speedFx: +e.speedFx.toFixed(2), tier: e.gfx.tier,
             day: +e.weather.timeOfDay.toFixed(2), waterT: +e.water.time.toFixed(1) };
  })()
`);
console.log(JSON.stringify(t));
await launch.close();
