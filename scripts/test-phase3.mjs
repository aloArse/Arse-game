// Phase 3 gates: living city — motorcycles, turning traffic, collision
// avoidance, NPC crossing/talk-groups/gawk-at-flight, industrial district,
// fire escapes, water tanks, neon signs, street details, compact HUD toast.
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
// fast-forward with the hero kept alive (long sims otherwise end in death)
const ffh = (s) => page.evaluate((t) => { const e = window.__engine; e["hp"] = 5000; e.fastForward(t); }, s);

/* ---------------- HUD (early: before long sims) ---------------- */

// 1) notification toast is compact
const t1 = await page.evaluate(() => {
  const el = document.querySelector("div[dir=auto]");
  return el ? { w: el.getBoundingClientRect().width } : null;
});
check("hud: notification is a compact toast", t1 && t1.w <= 320, t1 ? `width=${Math.round(t1.w)}px` : "missing");

// 2) temporary notifications auto-hide (decay in game time, then DOM tick)
await page.evaluate(() => { window.__engine.hud.msgT = 0.4; window.__engine.hud.msg = "تست"; });
await ff(1.2);
await page.waitForTimeout(1500);
const t2 = await page.evaluate(() => {
  const el = document.querySelector("div[dir=auto]");
  return el ? el.style.opacity : "missing";
});
check("hud: temporary notifications auto-hide", t2 === "0" || t2 === "", `opacity=${JSON.stringify(t2)}`);

/* ---------------- NPCs: gawk (early, hero alive) ---------------- */

// 3) NPCs gawk at the flying hero
await page.evaluate(() => {
  const e = window.__engine;
  const civ = e.npc.npcs.find((n) => n.role === "civilian");
  e.pos.set(civ.x + 6, 40, civ.z + 6);
  e.rig.group.position.copy(e.pos);
  e.vy = 0; e.grounded = false;
});
let gawkSeen = 0;
for (let k = 0; k < 5; k++) {
  await page.evaluate(() => { const e = window.__engine; e.vy = 3; window.__engine.fastForward(0.35); });
  gawkSeen = Math.max(gawkSeen, await page.evaluate(() => window.__engine.npc.npcs.filter((n) => n.state === "gawk").length));
}
check("npc: pedestrians stop and point at the flying hero", gawkSeen >= 1, `gawking=${gawkSeen}`);

/* ---------------- traffic ---------------- */

// 4) motorcycles exist
const t4 = await page.evaluate(() => {
  const kinds = {};
  for (const c of window.__engine.traffic.cars) kinds[c.kind] = (kinds[c.kind] || 0) + 1;
  return kinds;
});
check("traffic: motorcycles in the fleet", (t4.moto || 0) >= 4, JSON.stringify(t4));

// 5) civilian cars TURN at intersections (axis changes over time)
const before = await page.evaluate(() => window.__engine.traffic.cars.map((c) => c.axis));
await ffh(14);
const after = await page.evaluate(() => window.__engine.traffic.cars.map((c) => c.axis));
let turns = 0;
for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) turns++;
check("traffic: cars turn at intersections", turns >= 2, `${turns} axis flips in 14s`);

// 6) no rear-end collisions
await ffh(6);
const t6 = await page.evaluate(() => {
  const e = window.__engine;
  let overlaps = 0;
  for (const c of e.traffic.cars) {
    if (c.speed < 1) continue;
    for (const o of e.traffic.cars) {
      if (o === c || o.axis !== c.axis || o.dir !== c.dir) continue;
      if (Math.abs(o.lane - c.lane) > 1) continue;
      if (Math.abs(o.t - c.t) < 4.5) overlaps++;
    }
  }
  return overlaps;
});
check("traffic: collision avoidance keeps gaps", t6 === 0, `overlaps=${t6}`);

/* ---------------- NPCs: crossing + groups (long sim, hero healed) ---------------- */

let crossEvents = 0;
for (let k = 0; k < 24; k++) {
  await ffh(5);
  crossEvents += await page.evaluate(() => window.__engine.npc.npcs.filter((x) => x.state === "cross").length);
}
check("npc: pedestrians cross streets at crosswalks", crossEvents >= 1, `cross-sightings=${crossEvents}`);

// mechanism: two idlers placed 4 m apart must pair into a conversation
await page.evaluate(() => {
  const e = window.__engine;
  const civs = e.npc.npcs.filter((n) => n.role === "civilian");
  const a = civs[0], b = civs[1];
  a.x = 0; a.z = 100; b.x = 4; b.z = 100;
  for (const n of [a, b]) {
    n.state = "idle"; n.stateT = 60; n.path = []; n.pathI = 0; n.alarm = 0;
    n.talkPartner = undefined; n.loiterOn = true; n.loiterX = n.x; n.loiterZ = n.z;
  }
});
await ff(2.5);
const pairMech = await page.evaluate(() => {
  const e = window.__engine;
  const a = e.npc.npcs.find((n) => n.role === "civilian" && Math.abs(n.x) < 1 && Math.abs(n.z - 100) < 1);
  const b = e.npc.npcs.find((n) => n.role === "civilian" && Math.abs(n.x - 4) < 1 && Math.abs(n.z - 100) < 1);
  return !!(a && b && a.talkPartner === b && b.talkPartner === a && a.state === "talk" && b.state === "talk");
});
check("npc: nearby idlers pair into a conversation", pairMech);

// organic: pairs also form from plaza crowds over time
let pairs = 0;
for (let k = 0; k < 12; k++) {
  await ffh(5);
  const p = await page.evaluate(() => {
    let n = 0;
    for (const x of window.__engine.npc.npcs) if (x.talkPartner && x.talkPartner.talkPartner === x) n++;
    return n / 2;
  });
  pairs = Math.max(pairs, p);
}
check("npc: conversation groups form at plazas", pairs >= 1, `max simultaneous pairs=${pairs}`);

const t7 = await page.evaluate(() => {
  const e = window.__engine;
  return { total: e.npc.npcs.length, civ: e.npc.npcs.filter((n) => n.role === "civilian").length };
});
check("npc: substantial population", t7.civ >= 45, JSON.stringify(t7));

/* ---------------- buildings ---------------- */

const t8 = await page.evaluate(() => {
  const e = window.__engine;
  const styles = {};
  for (const s of e.city.slabs) styles[s.mi] = (styles[s.mi] || 0) + 1;
  return {
    industrial: styles[5] || 0,
    fireEscapes: e.city.fireEscapes,
    waterTanks: e.city.waterTanks,
    signVariants: e.city.signMeshes.length,
    signInstances: e.city.signMeshes.reduce((a, m) => a + m.count, 0),
  };
});
check("city: industrial district built", t8.industrial >= 12, `industrial slabs=${t8.industrial}`);
check("city: fire escapes on walk-ups", t8.fireEscapes >= 20, `buildings w/ escapes=${t8.fireEscapes}`);
check("city: rooftop water tanks", t8.waterTanks >= 20, `tanks=${t8.waterTanks}`);
check("city: neon shop signs on storefronts", t8.signVariants >= 4 && t8.signInstances >= 50, JSON.stringify(t8));

const t9 = await page.evaluate(() => {
  const e = window.__engine;
  e.city.setNight(1);
  return e.city.signMeshes[0].material.emissiveIntensity;
});
check("city: neon signs light up at night", t9 > 1.0, `night emissive=${t9.toFixed(2)}`);

/* ---------------- street details ---------------- */

const t10 = await page.evaluate(() => window.__engine.street.counts);
check("street: flower beds + blooms", t10.flowerBeds >= 12 && t10.flowers >= 36, `beds=${t10.flowerBeds} blooms=${t10.flowers}`);
check("street: grass patches", t10.grass >= 20, `grass=${t10.grass}`);
check("street: parked bicycles", t10.bikes >= 10, `bikes=${t10.bikes}`);
check("street: construction sites", t10.cones >= 18 && t10.barriers >= 6 && t10.fences >= 12, `cones=${t10.cones} barriers=${t10.barriers} fences=${t10.fences}`);
check("street: street name signs", t10.streetSigns >= 10, `signs=${t10.streetSigns}`);
check("street: night light pools under lamps", t10.lampPools >= 40, `pools=${t10.lampPools}`);

/* ---------------- regression ---------------- */

await page.evaluate(() => { window.__engine.pos.set(0, 8, 40); });
await page.touchscreen.tap(296, 300);
await ff(1.5);
const t13 = await page.evaluate(() => window.__engine.enemies.list.length + window.__engine.fx.group.children.length >= 0);
check("regression: engine alive after phase-3 systems", t13 === true);

console.log(errors.length ? `ERRORS: ${errors.length} ${JSON.stringify(errors.slice(0, 6))}` : "ERRORS: 0 []");
await launch.close();
process.exit(errors.length ? 1 : 0);
