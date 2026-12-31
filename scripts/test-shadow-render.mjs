// Hero ground-shadow visual proof: freezes the scene (engine paused), toggles
// the rig's castShadow, and pixel-diffs the renders. The control diff (no
// toggle) must be zero; the toggle diff must be a compact, darker-only patch.
// Run after scripts/headless-setup.sh with vite preview on :4173.
import { chromium } from "playwright-core";
const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  [" + detail + "]" : ""}`);
  if (!ok) failures.push(name);
};
const launch = await chromium.launch({
  executablePath: "/tmp/chromium", headless: true,
  env: { ...process.env, LD_LIBRARY_PATH: "/tmp:/tmp/al2023/lib:/tmp/swiftshader" },
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--ignore-gpu-blocklist", "--in-process-gpu",
    "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--use-gl=angle",
    "--autoplay-policy=no-user-gesture-required"],
});
const page = await launch.newPage({ viewport: { width: 392, height: 860 }, hasTouch: true, isMobile: true });
await page.goto("http://localhost:4173/", { waitUntil: "load", timeout: 60000 });
await page.waitForTimeout(7000);
await page.evaluate(`window.__engine.gfx.force("high")`);
await page.locator("text=START MISSION").first().click({ timeout: 20000 });
await page.waitForTimeout(2500);
await page.evaluate(`
  (() => {
    const e = window.__engine;
    e.pos.set(30, 7, 40);
    e.vel.set(0, 0, 0);
  })()
`);
// let updatePlaying fly the rig to the new position BEFORE pausing
await page.waitForFunction(() => {
  const e = window.__engine;
  return e.rig.group.position.distanceTo(e.pos) < 0.6;
}, null, { timeout: 90000, polling: 200 });
await page.evaluate(`window.__engine.paused = true`);
await page.waitForTimeout(800);
// frame the camera on the rig: hero mid-frame, street below, horizon high
await page.evaluate(`
  (() => {
    const e = window.__engine;
    const p = e.rig.group.position;
    e.camera.position.set(p.x + 1, p.y + 18, p.z + 34);
    e.camera.lookAt(p.x, 0, p.z);
    e.camera.updateProjectionMatrix();
  })()
`);
// hide the DOM HUD (fps counter etc. repaints and pollutes pixel diffs)
await page.addStyleTag({ content: "* { visibility: hidden !important; } canvas { visibility: visible !important; }" });
// frame counter: at ~1 fps under SwiftShader, wall-clock waits race the
// compositor — wait for actual rendered frames instead
await page.evaluate(`window.__frames = 0; (function tick() { window.__frames++; requestAnimationFrame(tick); })();`);
// pin all converging state to its target: at ~1 fps the exponential settles
// (bloom decay, exposure lerp) would otherwise drift between shots
await page.evaluate(`
  (() => {
    const e = window.__engine;
    e.speedFx = 0; e.dashT = 0; e.odT = 0; e.slowT = 0; e.stopT = 0;
    const w = e.weather.out;
    const wantEx = 1.06 - w.sunI * 0.16 + w.night * 0.1;
    e.pipeline.grade.uniforms.uExposure.value = wantEx;
    e.pipeline.bloom.strength = e.bloomBase;
  })()
`);
await page.waitForFunction(() => window.__frames >= 4, null, { timeout: 60000, polling: 100 });
// verify the pin held: exposure lerp target must equal the pinned value
const pinned = await page.evaluate(`
  (() => {
    const e = window.__engine;
    const w = e.weather.out;
    const wantEx = 1.06 - w.sunI * 0.16 + w.night * 0.1;
    return { ex: +e.pipeline.grade.uniforms.uExposure.value.toFixed(4), want: +wantEx.toFixed(4) };
  })()
`);
console.log("pin:", JSON.stringify(pinned));
const shot = async (castOn) => {
  const f0 = await page.evaluate(`window.__frames`);
  await page.evaluate(`
    window.__engine.rig.group.traverse((o) => { if (o.isMesh) o.castShadow = ${castOn}; });
  `);
  await page.waitForFunction((n) => window.__frames >= n + 3, f0, { timeout: 30000, polling: 100 });
  return await page.screenshot();
};
const control = async () => {
  const f0 = await page.evaluate(`window.__frames`);
  await page.waitForFunction((n) => window.__frames >= n + 3, f0, { timeout: 30000, polling: 100 });
  return await page.screenshot();
};
const a = await shot(true);   // hero shadow ON
const b = await shot(false);  // hero shadow OFF
const c = await control();    // no toggle between b and c
await page.setContent("<canvas id=c width=392 height=860></canvas>");
await page.evaluate(`
  window.__A = "data:image/png;base64," + ${JSON.stringify(a.toString("base64"))};
  window.__B = "data:image/png;base64," + ${JSON.stringify(b.toString("base64"))};
  window.__C = "data:image/png;base64," + ${JSON.stringify(c.toString("base64"))};
`);
const diff = await page.evaluate(`
  (async () => {
    const load = (u) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = u; });
    const [ia, ib] = await Promise.all([load(window.__A), load(window.__B)]);
    const ic = await load(window.__C);
    const c = document.getElementById("c").getContext("2d");
    const w = 392, h = 860;
    const grab = (img) => { c.drawImage(img, 0, 0); return c.getImageData(0, 0, w, h).data; };
    const da = grab(ia), db = grab(ib), dc = grab(ic);
    const stats = (d1, d2) => {
      let n = 0, sum = 0, minY = 1e9, maxY = -1, darker = 0, lighter = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const la = d1[i] + d1[i+1] + d1[i+2], lb = d2[i] + d2[i+1] + d2[i+2];
        const d = Math.abs(la - lb);
        if (d > 18) {
          n++; sum += d;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (la < lb) darker++; else lighter++;
        }
      }
      return { changedPx: n, avgDelta: n ? Math.round(sum / n) : 0, yRange: [minY === 1e9 ? -1 : minY, maxY], darker, lighter };
    };
    // true shadow footprint: changed by the toggle AND stable without it
    let sn = 0, sSum = 0, sMinY = 1e9, sMaxY = -1, sDarker = 0, sLighter = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const lum = (d) => d[i] + d[i+1] + d[i+2];
      const la = lum(da), lb = lum(db), lc = lum(dc);
      const t = Math.abs(la - lb), c2 = Math.abs(lb - lc);
      if (t > 18 && c2 <= 18) {
        sn++; sSum += t;
        if (y < sMinY) sMinY = y; if (y > sMaxY) sMaxY = y;
        if (la < lb) sDarker++; else sLighter++;
      }
    }
    return {
      toggle: stats(da, db), control: stats(db, dc),
      shadowOnly: { changedPx: sn, avgDelta: sn ? Math.round(sSum / sn) : 0, yRange: [sMinY === 1e9 ? -1 : sMinY, sMaxY], darker: sDarker, lighter: sLighter },
    };
  })()
`);
console.log("hero-shadow pixel diff:", JSON.stringify(diff));
check("control: scene static without toggle", diff.control.changedPx === 0, JSON.stringify(diff.control));
check("toggle: shadow renders on the ground", diff.shadowOnly.changedPx > 0, `${diff.shadowOnly.changedPx} px`);
check("toggle: shadow is strictly darker", diff.shadowOnly.darker > 0 && diff.shadowOnly.lighter === 0,
  `darker=${diff.shadowOnly.darker} lighter=${diff.shadowOnly.lighter}`);
await launch.close();
console.log(failures.length ? `\n${failures.length} FAILURE(S)` : "\nHERO SHADOW VISUALLY VERIFIED");
process.exit(failures.length ? 1 : 0);
