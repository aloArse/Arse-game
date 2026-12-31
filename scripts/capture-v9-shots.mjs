// v9 release screenshots: 5 canonical views + action shots
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync } from "node:fs";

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
await page.waitForTimeout(3000);
mkdirSync("docs", { recursive: true });

const shot = async (file, p) => {
  const dataUrl = await page.evaluate((p) => {
    const e = window.__engine;
    e.paused = true;
    e["hp"] = 5000; e["iT"] = 3600;
    if (p.pose !== "none") e.rig.setPoseImmediate(p.pose);
    if (p.pose === "fly") { e.rig.group.rotation.set(0, 0.4, 0); e.rig.body.rotation.x = 1.05; e.rig.body.rotation.z = 0.18; }
    else { e.rig.group.rotation.set(0, p.yaw ?? 0, 0); e.rig.body.rotation.set(0, 0, 0); }
    e.rig.group.position.copy(e["pos"]);
    e.camera.position.set(p.cx, p.cy, p.cz);
    e.camera.lookAt(p.tx ?? e["pos"].x, p.ty ?? 1.4, p.tz ?? e["pos"].z);
    e.camera.updateMatrixWorld(true);
    if (p.sparks) {
      e.fx.spark(0, 1.4, 112.4, 0xffd27a, 2, 14, 0.15, 0.35, 3, 0.7);
      e.fx.ring(0, 1.2, 112.2, 0xffd0a0, 3, 0.35, true, 1.2);
    }
    e.renderer.render(e.scene, e.camera);
    return e.renderer.domElement.toDataURL("image/png");
  }, p);
  writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
  console.log("saved", file);
};

// park the hero on a clean street stretch
await page.evaluate(() => {
  const e = window.__engine;
  e["pos"].set(0, 1.15, 110);
  e["vel"].set(0, 0, 0);
  e["grounded"] = true;
});
await page.evaluate((t) => window.__engine.fastForward(t), 2);

// 5 canonical views (close-in, hero fills ~1/3 of frame)
const H = { tx: 0, ty: 1.5, tz: 110 };
await shot("docs/screenshot-front-v9.png", { cx: 0.4, cy: 1.7, cz: 114.6, ...H, pose: "stand" });
await shot("docs/screenshot-back-v9.png", { cx: -0.4, cy: 1.9, cz: 105.4, ...H, pose: "stand" });
await shot("docs/screenshot-left-v9.png", { cx: 4.6, cy: 1.7, cz: 111.2, ...H, pose: "stand", yaw: Math.PI / 2 });
await shot("docs/screenshot-right-v9.png", { cx: -4.6, cy: 1.7, cz: 111.2, ...H, pose: "stand", yaw: -Math.PI / 2 });
await shot("docs/screenshot-threequarter-v9.png", { cx: 3.4, cy: 1.85, cz: 113.6, ...H, pose: "stand", yaw: -0.6 });
// action shots
await page.evaluate(() => { const e = window.__engine; e["pos"].set(0, 26, 110); e["grounded"] = false; });
await shot("docs/screenshot-fly-v9.png", { cx: 3.5, cy: 26.4, cz: 105.5, tx: 0, ty: 26.0, tz: 110, pose: "fly" });
await page.evaluate(() => { const e = window.__engine; e["pos"].set(0, 1.15, 110); });
await shot("docs/screenshot-combat-v9.png", { cx: 2.8, cy: 1.8, cz: 113.6, ...H, pose: "punch", sparks: true });
await page.evaluate(() => { const e = window.__engine; e.paused = false; });

console.log("pageerrors:", errs);
await launch.close();
process.exit(errs.length ? 1 : 0);
