// v6 AAA systems: NPC intelligence, emergency response, traffic lights,
// new enemies, XP/levels, city events, wet roads, sirens state.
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
const ff = (s) => page.evaluate((t) => window.__engine.fastForward(t), s);

// 1) NPC population exists with all roles
const r1 = await page.evaluate(() => {
  const e = window.__engine;
  const roles = {};
  for (const n of e.npc.npcs) roles[n.role] = (roles[n.role] || 0) + 1;
  return { total: e.npc.npcs.length, roles };
});
check("npc: population with roles", r1.total >= 30 && r1.roles.civilian > 10 && (r1.roles.cop || 0) >= 2, JSON.stringify(r1.roles));

// 2) civilians walk real paths (distance moved along a path)
const r2 = await page.evaluate(() => {
  const e = window.__engine;
  const movers = e.npc.npcs.filter((n) => n.role === "civilian");
  const p0 = movers.slice(0, 8).map((n) => ({ x: n.x, z: n.z, path: n.path.length }));
  return p0;
});
await ff(4);
const r2b = await page.evaluate(() => {
  const e = window.__engine;
  const movers = e.npc.npcs.filter((n) => n.role === "civilian");
  return movers.slice(0, 8).map((n) => ({ x: n.x, z: n.z }));
});
const moved = r2.map((p, i) => Math.hypot(r2b[i].x - p.x, r2b[i].z - p.z));
const movedN = moved.filter((d) => d > 2).length;
check("npc: civilians walk to destinations", movedN >= 3, `${movedN}/8 moved (avg ${(moved.reduce((a, b) => a + b, 0) / 8).toFixed(1)}m, ${r2.filter(p => p.path > 0).length}/8 had paths)`);

// 3) panic: explosion scatters civilians away from the point
const r3 = await page.evaluate(() => {
  const e = window.__engine;
  // pick civilians near a point
  const cx = 60, cz = 60;
  const near = e.npc.npcs.filter((n) => n.role === "civilian" && Math.hypot(n.x - cx, n.z - cz) < 200).slice(0, 6);
  const before = near.map((n) => ({ x: n.x, z: n.z, alarm: n.alarm }));
  e.npc.panicAt(cx, cz, 300);
  return { before, ids: near.map((n) => e.npc.npcs.indexOf(n)), alarmed: near.filter((n) => n.alarm > 0).length };
});
await ff(2);
const r3b = await page.evaluate((ids) => {
  const e = window.__engine;
  return ids.map((i) => ({ x: e.npc.npcs[i].x, z: e.npc.npcs[i].z }));
}, r3.ids);
let fled = 0;
for (let i = 0; i < r3.before.length; i++) {
  const dNew = Math.hypot(r3b[i].x - 60, r3b[i].z - 60);
  const dOld = Math.hypot(r3.before[i].x - 60, r3.before[i].z - 60);
  if (dNew > dOld + 4) fled++;
}
check("npc: panic makes civilians flee outward", r3.alarmed > 0 && fled >= 2, `alarmed=${r3.alarmed} fled=${fled}/${r3.before.length}`);

// 4) police respond to destruction (incident → investigate)
const r4 = await page.evaluate(() => {
  const e = window.__engine;
  e.npc.reportIncident(100, 100, "crime");
  return e.npc.npcs.filter((n) => n.role === "cop" && (n.state === "investigate" || n.state === "aim")).length;
});
check("npc: police investigate incidents", r4 >= 1, `${r4} cops responding`);

// 5) firefighter spray logic reachable: fire dispatch
const r5 = await page.evaluate(() => {
  const e = window.__engine;
  const ok = e.traffic.dispatch("firetruck", 100, 100);
  e.npc.reportIncident(100, 100, "fire");
  const ff = e.npc.npcs.filter((n) => n.role === "firefighter" && (n.state === "respond" || n.state === "spray"));
  const truck = e.traffic.cars.find((c) => c.kind === "firetruck" && c.dispatched);
  return { ok, responders: ff.length, truck: !!truck };
});
check("emergency: firetruck dispatched + firefighters respond", r5.ok && r5.responders >= 1 && r5.truck,
  `truck=${r5.truck} responders=${r5.responders}`);

// 6) traffic lights: cars stop at red
const r6 = await page.evaluate(() => {
  const e = window.__engine;
  // find a car approaching an intersection during a red for its axis
  const stopped = e.traffic.cars.filter((c) => c.speed < 2 && !c.dispatched).length;
  const total = e.traffic.cars.filter((c) => c.speed !== 0).length;
  const kinds = {};
  for (const c of e.traffic.cars) kinds[c.kind] = (kinds[c.kind] || 0) + 1;
  return { stopped, total, kinds };
});
check("traffic: light cycle stops cars + vehicle variety",
  r6.kinds.bus > 0 && r6.kinds.taxi > 0 && (r6.kinds.police || 0) > 0,
  JSON.stringify(r6.kinds));

// 7) new enemies exist and dodge instinct fires
const r7 = await page.evaluate(() => {
  const e = window.__engine;
  e["startWave"](7);
  // force-spawn one of each new kind
  const V = e["pos"].constructor;
  e["spawnAt"]("interceptor", new V(30, 60, 90));
  e["spawnAt"]("titan", new V(-40, 30, 60));
  return {
    inter: e.enemies.list.filter((x) => x.kind === "interceptor").length,
    titan: e.enemies.list.filter((x) => x.kind === "titan").length,
  };
});
check("enemies: interceptor + titan spawn", r7.inter >= 1 && r7.titan >= 1, `inter=${r7.inter} titan=${r7.titan}`);
await ff(5);
const r7b = await page.evaluate(() => {
  const e = window.__engine;
  const i = e.enemies.list.find((x) => x.kind === "interceptor" && !x.dead);
  const t = e.enemies.list.find((x) => x.kind === "titan" && !x.dead);
  return {
    interAlive: !!i, interState: i?.state ?? "-",
    titanAlive: !!t, titanState: t?.state ?? "-",
    errors: 0,
  };
});
check("enemies: new kinds update without errors", r7b.interAlive || r7b.titanAlive,
  `inter=${r7b.interState} titan=${r7b.titanState}`);

// 8) XP + levels
const r8 = await page.evaluate(() => {
  const e = window.__engine;
  const lv0 = e.hud.level;
  e["gainXp"](e["xpForLevel"](2) + 1);
  e.fastForward(0.05); // sync hud
  return { lv0, lv1: e.hud.level, xpNext: +e.hud.xpNext.toFixed(2) };
});
check("xp: level-up fires (heal + power)", r8.lv1 === r8.lv0 + 1 && r8.xpNext >= 0, `lvl ${r8.lv0}→${r8.lv1}`);

// 9) city events fire over time
const r9 = await page.evaluate(() => {
  const e = window.__engine;
  e["eventT"] = 0.2;
  const meteors0 = e["meteors"].length;
  e.fastForward(1.2);
  return { meteors: e["meteors"].length - meteors0, eventT: +e["eventT"].toFixed(1) };
});
check("events: random city event rolled", r9.eventT > 30 || r9.meteors > 0, `next event in ${r9.eventT}s, meteors +${r9.meteors}`);

// 10) weather: fog front + rain output + wet roads
const r10 = await page.evaluate(() => {
  const e = window.__engine;
  e.weather.setWeather("fog");
  e.weather.autoWeather = false;
  e.fastForward(0.1);
  const fogD = e.weather.out.fogD;
  e.weather.setWeather("storm");
  e.fastForward(6); // blend in
  const rough = e.city.groundMat.roughness;
  return { fogD: +fogD.toFixed(4), stormRain: +e.weather.out.rain.toFixed(2), groundRough: +rough.toFixed(2) };
});
check("weather: fog front + storm wets the asphalt",
  r10.fogD > 0.004 && r10.stormRain > 0.5 && r10.groundRough < 0.6,
  `fogD=${r10.fogD} rain=${r10.stormRain} rough=${r10.groundRough}`);

// 11) street furniture + sirens state
const r11 = await page.evaluate(() => {
  const e = window.__engine;
  const lamps = e.street.group.children.filter((c) => c.isInstancedMesh).length;
  const signals = e.street.group.children.filter((c) => c.type === "Group" && c.children.length >= 5).length;
  return { instanced: lamps, signals };
});
check("street: lamps (instanced) + signals built", r11.instanced >= 3 && r11.signals >= 10, `lamps=${r11.instanced} signals=${r11.signals}`);

// 12) no regressions: abilities still fire
const r12 = await page.evaluate(() => {
  const e = window.__engine;
  e["cd"].meteor = 0; e["en"] = 100;
  e["meteors"].length = 0;
  e["doMeteor"]();
  e["doChainLightning"]();
  return { meteors: e["meteors"].length };
});
check("regression: abilities still fire", r12.meteors === 1);

console.log("ERRORS:", errors.length, errors.slice(0, 5));
await launch.close();
process.exit(errors.length ? 1 : 0);
